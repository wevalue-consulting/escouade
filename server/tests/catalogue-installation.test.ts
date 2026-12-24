// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { CATALOGUE_LIVRE, chargerCatalogue } from "../src/catalogue/fiches";
import type { MembreDeFiche } from "../src/catalogue/fiches";
import {
  CatalogueRefus,
  type CatalogueService,
  collegueLivre,
  FICHES_EN_ATTENTE,
  ficheProposee,
  raisonDEcarter,
  reglesQuiResserrent,
} from "../src/catalogue/installation";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/*
 * Escouade (#97, spec 02 §2) : ce que l'installation d'une fiche décide sans base. Les fiches que
 * l'écran tait, la règle qui n'écrit jamais d'élargissement, le collègue livré gardé pour la mise à
 * jour, et les routes, réservées aux administrateurs. L'installation elle-même, contre de vraies
 * tables : `catalogue-installation.integration.test.ts`.
 */

function membre(over: Partial<MembreDeFiche> = {}): MembreDeFiche {
  return {
    key: "redaction",
    name: "Rédaction",
    title: "Rédaction",
    roleDescription: "Rédige.",
    systemPrompt: "Tu rédiges.",
    skills: [],
    canAsk: [],
    applications: [],
    actionRules: [],
    starterSuggestions: [],
    ...over,
  };
}

describe("les fiches que l'écran montre", () => {
  test("les deux fiches de Grist attendent leurs cas d'évaluation (#93) ; Veille est proposée", async () => {
    expect(FICHES_EN_ATTENTE).toEqual({
      "equipe-subventions": "#93",
      "suivi-subventions": "#93",
    });
    const livre = await chargerCatalogue(CATALOGUE_LIVRE, () => {});
    expect(
      livre.fiches.filter(({ id }) => ficheProposee(id)).map(({ id }) => id),
    ).toEqual(["veille"]);
  });
});

describe("l'installation ne fait que resserrer", () => {
  test("une règle ask ou hand_off est écrite telle quelle", () => {
    const regles = [
      {
        toolRef: "messagerie/create_draft",
        effect: "*",
        scope: "*",
        behaviour: "ask" as const,
      },
      {
        toolRef: "messagerie/move_mail",
        effect: "write",
        scope: "messagerie",
        behaviour: "hand_off" as const,
      },
    ];
    expect(reglesQuiResserrent(membre({ actionRules: regles }))).toEqual(
      regles,
    );
  });

  test.each(["allow", "pre_approved", "ASK"])(
    "une règle « %s » arrête l'installation au lieu d'être écrite",
    (behaviour) => {
      expect(() =>
        reglesQuiResserrent(
          membre({
            actionRules: [
              {
                toolRef: "messagerie/create_draft",
                effect: "*",
                scope: "*",
                behaviour: behaviour as "ask",
              },
            ],
          }),
        ),
      ).toThrow("would widen what people approved");
    },
  );

  test("une fiche dont une règle élargirait reçoit la raison du chargement, qui nomme la règle", () => {
    const regle = (behaviour: string) => ({
      toolRef: "messagerie/create_draft",
      effect: "*",
      scope: "*",
      behaviour: behaviour as "ask",
    });
    const fiche = (agents: MembreDeFiche[]) =>
      ({ agents }) as unknown as Parameters<typeof raisonDEcarter>[0];
    expect(
      raisonDEcarter(fiche([membre({ actionRules: [regle("ask")] })])),
    ).toBeNull();
    expect(
      raisonDEcarter(
        fiche([membre({ actionRules: [regle("ask"), regle("pre_approved")] })]),
      ),
    ).toBe(
      "Fiche écartée : la règle 2 autorise messagerie/create_draft sans validation quand la personne l'a demandé dans la conversation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.",
    );
    // Dans une équipe, la raison nomme le collègue.
    expect(
      raisonDEcarter(
        fiche([
          membre({ key: "a", name: "Accueil" }),
          membre({ actionRules: [regle("allow")] }),
        ]),
      ),
    ).toStartWith("Fiche écartée : la règle 1 de « Rédaction » autorise");
  });
});

describe("le collègue tel que la fiche le livre", () => {
  test("ses parties, pour la mise à jour (#98) : consignes, compétences, outils, règles, sollicitations", () => {
    const fiche = {
      id: "essai",
      version: 3,
      file: "essai.yaml",
      description: {
        name: "Essai",
        avatarSeed: "tete-04",
        summary: ["Un essai."],
        reads: [],
        afterApproval: [],
      },
      applications: ["searxng"],
      agents: [],
      skills: [
        {
          slug: "synthese",
          title: "Synthèse",
          summary: "Résume.",
          instructions: "Écris court.",
          tools: ["searxng/web_search"],
        },
        {
          slug: "autre",
          title: "Autre",
          summary: "Pour un autre collègue.",
          instructions: "Écris long.",
          tools: [],
        },
      ],
      propositionsEcartees: [],
    };
    expect(
      collegueLivre(
        fiche,
        membre({
          skills: ["synthese"],
          canAsk: ["coordination"],
          applications: [{ type: "searxng", tools: ["web_search"] }],
          actionRules: [
            {
              toolRef: "messagerie/create_draft",
              effect: "*",
              scope: "*",
              behaviour: "ask",
            },
          ],
        }),
      ),
    ).toEqual({
      name: "Rédaction",
      title: "Rédaction",
      roleDescription: "Rédige.",
      // Sans graine à lui, celle de la fiche.
      avatarSeed: "tete-04",
      systemPrompt: "Tu rédiges.",
      skills: ["synthese"],
      // Escouade (#901) : le contenu de ses compétences seulement, à comparer à la version suivante.
      skillContents: {
        synthese: {
          title: "Synthèse",
          summary: "Résume.",
          instructions: "Écris court.",
          tools: ["searxng/web_search"],
        },
      },
      tools: ["searxng/web_search"],
      actionRules: [
        {
          toolRef: "messagerie/create_draft",
          effect: "*",
          scope: "*",
          behaviour: "ask",
        },
      ],
      canAsk: ["coordination"],
    });
  });
});

describe("les routes de l'écran Catalogue", () => {
  const appels: string[] = [];
  const faux = {
    async ecran() {
      appels.push("ecran");
      return { fiches: [], ecartees: [], installations: [] };
    },
    async installations() {
      return [];
    },
    async installer(id: string) {
      appels.push(`installer ${id}`);
      if (id === "inconnue")
        throw new CatalogueRefus("catalogue.entry_unknown", 404);
      if (id === "changee")
        throw new CatalogueRefus("catalogue.grants_changed", 409);
      return { installId: "i", entryId: id, version: 1, collegues: [] };
    },
  } as unknown as CatalogueService;

  function app(role: "admin" | "user") {
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = loadConfig(testEnvironment());
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: {
            id: `${role}-1`,
            email: `${role}@example.test`,
            name: role,
            image: null,
          },
        }),
      },
    } as unknown as Parameters<typeof createApp>[1];
    args[2] = {
      rolesForUser: async () => [role],
    } as unknown as Parameters<typeof createApp>[2];
    args[33] = { catalogue: faux } as unknown as Parameters<
      typeof createApp
    >[33];
    return createApp(...args);
  }

  const poster = (role: "admin" | "user", id: string, body: unknown) =>
    app(role).request(
      `http://localhost:3001/api/admin/catalogue/${id}/install`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3001",
        },
        body: JSON.stringify(body),
      },
    );

  test("une personne qui n'administre pas ne lit ni n'installe, et rien n'est appelé", async () => {
    appels.length = 0;
    const lecture = await app("user").request(
      "http://localhost:3001/api/admin/catalogue",
    );
    expect(lecture.status).toBe(403);
    const installation = await poster("user", "veille", {
      version: 1,
      droits: [],
    });
    expect(installation.status).toBe(403);
    expect(await installation.json()).toMatchObject({
      code: "auth.admin_only",
    });
    expect(appels).toEqual([]);
  });

  test("un administrateur lit l'écran et installe ; un refus porte son code", async () => {
    appels.length = 0;
    expect(
      (await app("admin").request("http://localhost:3001/api/admin/catalogue"))
        .status,
    ).toBe(200);
    expect(
      (await poster("admin", "veille", { version: 1, droits: [] })).status,
    ).toBe(201);
    const inconnue = await poster("admin", "inconnue", {
      version: 1,
      droits: [],
    });
    expect(inconnue.status).toBe(404);
    expect(await inconnue.json()).toMatchObject({
      code: "catalogue.entry_unknown",
    });
    const changee = await poster("admin", "changee", {
      version: 1,
      droits: [],
    });
    expect(changee.status).toBe(409);
    expect(await changee.json()).toMatchObject({
      code: "catalogue.grants_changed",
    });
    expect(appels).toEqual([
      "ecran",
      "installer veille",
      "installer inconnue",
      "installer changee",
    ]);
  });

  test("une confirmation sans version ni droits est refusée avant l'installation", async () => {
    appels.length = 0;
    for (const body of [
      {},
      { version: 1 },
      { version: 0, droits: [] },
      { version: 1, droits: [], plus: true },
    ]) {
      const reponse = await poster("admin", "veille", body);
      expect(reponse.status).toBe(400);
      expect(await reponse.json()).toMatchObject({ code: "request.invalid" });
    }
    expect(appels).toEqual([]);
  });
});
