// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentProfile } from "../src/agents/profile-types";
import { createApp } from "../src/app";
import { messagesDeLaCle } from "../src/apprentissage/analyse";
import { BALAYAGE_MS, demarrerBalayage } from "../src/apprentissage/cablage";
import { DEFAUTS } from "../src/apprentissage/config";
import type { CompetenceDuMenu } from "../src/apprentissage/livraison";
import type { ApprentissageStore } from "../src/apprentissage/store";
import { loadConfig } from "../src/config";
import type { Edition } from "../src/edition";
import { attendre } from "./support/attendre";
import { testEnvironment } from "./support/environment";

/**
 * Le câblage de l'apprentissage (#61), sans base : où `createApp` monte ses routes et avec quel
 * partage, et le rythme de la boucle. La passe elle-même est dans
 * `apprentissage-cablage.integration.test.ts`.
 */

/** Un magasin qui ne répond qu'aux lectures de la personne. */
const magasin = {
  reglage: async () => ({ actif: false, actifDepuis: null }),
  mesDemandes: async () => [],
} as unknown as ApprentissageStore;

type Menu = (
  personneId: string,
  agentId: string,
) => Promise<CompetenceDuMenu[]>;

/** Un collègue IA public de l'annuaire, pour le routage de l'accueil. */
function collegue(id: string): AgentProfile {
  return {
    avatarSeed: id,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    isolated: false,
    id,
    name: id,
    ownerUserId: "quelqu-un",
    roleDescription: `le travail de ${id}`,
    systemOwned: false,
    title: id,
    visibility: "public",
  };
}

/**
 * Un magasin dont chaque méthode répond vide, sauf celles données : ce que `createApp` construit
 * avec lui ne sert pas ici. Pas de `then`, pour ne pas passer pour une promesse.
 */
function bouchon<T>(methodes: Record<string, unknown>): T {
  return new Proxy(methodes, {
    get: (cible, cle) =>
      cle in cible
        ? cible[cle as string]
        : cle === "then"
          ? undefined
          : async () => [],
  }) as T;
}

/** L'app d'une édition, avec ou sans l'apprentissage (`coworker.apprentissage`). */
function appDe(
  edition: Edition,
  avecApprentissage = true,
  routage?: { menu: Menu },
) {
  const config = loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      BETTER_AUTH_SECRET: undefined,
      BETTER_AUTH_URL: undefined,
      INITIAL_ADMIN_EMAILS: undefined,
      OPENBOT_EDITION: edition,
      OPENBOT_SINGLE_USER: "true",
      AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
    }),
  );
  // createApp est positionnel : `coworker` est le 34e paramètre (voir recorder-scope).
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = config;
  if (routage) {
    // L'annuaire (9e), les plugins (15e) et le routeur (20e), pour monter `/api/route`.
    args[9] = bouchon({
      list: async () => ["ada", "grace", "externe"].map(collegue),
    });
    args[14] = bouchon({
      // Le fournisseur que les routes des plugins exigent à leur construction.
      brokerProvider: "composio",
      // Aucun collègue IA ne tient de compétence : seule l'apprise peut répondre.
      listForAgent: async () => ({ tools: [], skills: [] }),
    });
    args[19] = {
      route: async (
        _texte: string,
        candidats: readonly { id: string; name: string }[],
      ) => ({
        agentId: candidats[0]?.id ?? "",
        name: candidats[0]?.name ?? "",
        reason: "le premier candidat",
        fallback: false,
        undecided: null,
      }),
    } as unknown as Parameters<typeof createApp>[19];
  }
  if (avecApprentissage)
    args[33] = {
      apprentissage: {
        magasin,
        config: DEFAUTS,
        menu: routage?.menu ?? (async () => []),
      },
    };
  return createApp(...args);
}

describe("createApp monte l'apprentissage", () => {
  test("dans l'édition équipe, avec le partage", async () => {
    const app = appDe("team");
    const reponse = await app.request("/api/apprentissage/reglage");
    expect(reponse.status).toBe(200);
    const { instance } = (await reponse.json()) as {
      instance: { actif: boolean; partage: boolean };
    };
    expect(instance).toMatchObject({ actif: true, partage: true });
    expect((await app.request("/api/apprentissage/partages")).status).toBe(200);
  });

  test("dans l'édition personnelle, sans partage", async () => {
    const app = appDe("personal");
    const reponse = await app.request("/api/apprentissage/reglage");
    expect(reponse.status).toBe(200);
    const { instance } = (await reponse.json()) as {
      instance: { partage: boolean };
    };
    expect(instance.partage).toBe(false);
    expect((await app.request("/api/apprentissage/partages")).status).toBe(404);
  });

  test("sans câblage, rien n'est monté : les sections des pages restent masquées", async () => {
    expect(
      (await appDe("team", false).request("/api/apprentissage/reglage")).status,
    ).toBe(404);
  });
});

describe("le routage de l'accueil (`/api/route`)", () => {
  const apprise = {
    slug: "cadrage-atelier",
    title: "Cadrage d'atelier",
    summary: "Prépare un atelier",
  };
  const demander = (app: ReturnType<typeof createApp>) =>
    app.request("/api/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Prépare l'atelier de jeudi",
        skillSlugs: ["cadrage-atelier"],
      }),
    });

  test("une compétence apprise choisie avec `/` va à un collègue IA qui la reçoit, pour la personne qui écrit", async () => {
    const demandes: [string, string][] = [];
    const app = appDe("team", true, {
      // Le menu de la personne : sa compétence sur grace seulement (ada et l'externe n'en ont pas).
      menu: async (personneId, agentId) => {
        demandes.push([personneId, agentId]);
        return agentId === "grace" ? [apprise] : [];
      },
    });
    const reponse = await demander(app);
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({ agentId: "grace" });
    // Lue pour la personne de la session (mono-utilisateur : dev-local-user), sur chaque collègue.
    expect(demandes.map(([personne]) => personne)).toEqual([
      "dev-local-user",
      "dev-local-user",
      "dev-local-user",
    ]);
  });

  test("sans câblage, une commande qu'aucun collègue IA ne tient ne trouve personne : 409", async () => {
    const app = appDe("team", false, { menu: async () => [apprise] });
    expect((await demander(app)).status).toBe(409);
  });
});

/**
 * `index.ts` ne s'importe pas : il démarre le serveur. Ce qu'il donne aux runs et au menu `/` se lit
 * donc dans son texte (#143). Les deux viennent du câblage, qui passe par la livraison et relit les
 * interrupteurs (`apprentissage-cablage.integration.test.ts` le tient) ; un appel direct au magasin,
 * ici, livrerait les compétences d'une personne qui a coupé son apprentissage.
 */
describe("index.ts branche la livraison du câblage", () => {
  const index = readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8");

  test("les runs : `loadPersonalSkillsForActor` reçoit `apprentissage.pourLesRuns`", () => {
    const branchements = index.match(/loadPersonalSkillsForActor\s*:[^,]*,/g);
    expect(branchements).toEqual([
      "loadPersonalSkillsForActor: apprentissage.pourLesRuns,",
    ]);
  });

  test("le menu `/` : `createApp` reçoit `apprentissage.menu`", () => {
    const bloc = index.match(/apprentissage: \{\n([^}]*)\}/)?.[1] ?? "";
    expect(bloc).toContain("menu: apprentissage.menu,");
    expect(bloc.match(/menu\s*:/g)).toHaveLength(1);
  });

  test("aucune lecture des compétences apprises sans les interrupteurs", () => {
    expect(index).not.toContain("competencesApprisesDe");
    expect(index).not.toContain("menuDesCompetencesApprises");
  });
});

/**
 * Les mutants de l'apprentissage tournent à la main, sur une base (`scripts/mutants-apprentissage.ts`).
 * Leurs ancres, elles, se vérifient sans base : une ancre que le code a perdue ou qu'il répète ferait
 * échouer le script au moment où quelqu'un le lance, des semaines plus tard. Ce test les vérifie à
 * chaque passage de la CI (#143).
 */
describe("les ancres des mutants de l'apprentissage", () => {
  test("`--ancres` : chaque ancre se trouve une fois, sans base", () => {
    const run = spawnSync(
      process.execPath,
      ["scripts/mutants-apprentissage.ts", "--ancres"],
      {
        cwd: join(import.meta.dir, ".."),
        encoding: "utf8",
        env: { ...process.env, TEST_DATABASE_URL: "" },
        timeout: 60_000,
      },
    );
    expect({ status: run.status, erreurs: run.stderr }).toEqual({
      status: 0,
      erreurs: "",
    });
    expect(run.stdout).toMatch(
      /^\d+ mutants, chaque ancre trouvée une fois\.\n$/,
    );
  });
});

describe("la boucle", () => {
  test("une première passe peu après le démarrage, puis toutes les cinq minutes après la fin de la précédente", async () => {
    expect(BALAYAGE_MS).toBe(5 * 60_000);
    let passes = 0;
    const boucle = demarrerBalayage(
      async () => {
        passes++;
        return {
          offertes: 0,
          analysees: 0,
          proposees: 0,
          oubliees: 0,
          echecs: [],
        };
      },
      { premierMs: 5, toutesLesMs: 60_000 },
    );
    try {
      await attendre(() => passes > 0, "la première passe");
      await Bun.sleep(100);
      // La première est partie ; la suivante attend sa minute.
      expect(passes).toBe(1);
    } finally {
      boucle.stop();
    }
  });
});

describe("messagesDeLaCle", () => {
  test.each([
    ["thread-1:3", 3],
    ["thread:avec:deux-points:12", 12],
    ["thread-1:", null],
    ["thread-1", null],
    ["thread-1:3:forgee", null],
    ["thread-1:-2", null],
  ] as const)("%p → %p", (cle, attendu) => {
    expect(messagesDeLaCle(cle)).toBe(attendu);
  });
});
