// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { botModelAddress } from "../shared/model-address";
import {
  envoyerTour,
  lancerLangGraph,
  REPONSES,
  tourLangGraph,
} from "./support/langgraph";
import { reservePort } from "./support/reserved-port";

/*
 * Escouade (#438, suite de #175) : aucun harnais ne joint un fournisseur de modèle sans adresse
 * écrite par l'exploitant. Sans adresse, chaque bibliothèque prenait l'adresse publique de son
 * fournisseur (Google : `generativelanguage.googleapis.com`). Le vrai point d'entrée tourne ici :
 * clé seule, il refuse de démarrer en nommant la variable ; clé et adresse, il démarre et son tour
 * part vers cette adresse, sur la boucle locale.
 */

const RACINE = join(import.meta.dir, "..");

/** Le code de sortie et l'erreur d'un harnais qui doit refuser avant d'écouter. */
async function refus(proc: ReturnType<typeof Bun.spawn>) {
  // S'il écoute quand même, on le tue : le test échoue sur le refus manquant, pas sur un délai.
  const tueur = setTimeout(() => proc.kill(), 5_000);
  const code = await proc.exited;
  clearTimeout(tueur);
  return {
    code,
    erreur: await new Response(proc.stderr as ReadableStream).text(),
  };
}

const FOURNISSEURS = [
  {
    provider: "google",
    cle: "GOOGLE_API_KEY",
    adresse: "GOOGLE_GENERATIVE_AI_BASE_URL",
  },
  {
    provider: "anthropic",
    cle: "ANTHROPIC_API_KEY",
    adresse: "ANTHROPIC_BASE_URL",
  },
  { provider: "openai", cle: "OPENAI_API_KEY", adresse: "OPENAI_BASE_URL" },
] as const;

for (const { provider, cle, adresse } of FOURNISSEURS) {
  test(`agent-langgraph refuse de démarrer sur ${provider} avec une clé sans ${adresse}`, async () => {
    for (const vide of ["", "   "]) {
      const { code, erreur } = await refus(
        lancerLangGraph({
          BOT_PROVIDER: provider,
          [cle]: "cle-de-test",
          [adresse]: vide,
        }),
      );
      expect(code).toBe(1);
      expect(erreur).toContain(
        `${adresse} n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${adresse}`,
      );
    }
  }, 30_000);
}

test("agent-langgraph refuse aussi sans clé ni adresse : rien ne part vers une adresse devinée", async () => {
  const { code, erreur } = await refus(
    lancerLangGraph({ BOT_PROVIDER: "google" }),
  );
  expect(code).toBe(1);
  expect(erreur).toContain("GOOGLE_GENERATIVE_AI_BASE_URL n'est pas écrite");
});

/*
 * Clé et adresse écrites : le harnais démarre et son tour part vers cette adresse, sur la boucle
 * locale. Chaque adresse est écrite dans la forme du guide, avec sa version : depuis #486, elle est
 * la même que pour le serveur (les autres formes : `server/tests/adresses-modeles-harnais.test.ts`).
 */
for (const { provider, modele, cle, adresse, suffixe, chemin } of [
  {
    provider: "google",
    modele: "gemini-2.5-flash",
    cle: "GOOGLE_API_KEY",
    adresse: "GOOGLE_GENERATIVE_AI_BASE_URL",
    suffixe: "/v1beta",
    chemin: "/v1beta/models/gemini-2.5-flash:streamGenerateContent",
  },
  {
    provider: "anthropic",
    modele: "claude-sonnet-5-5",
    cle: "ANTHROPIC_API_KEY",
    adresse: "ANTHROPIC_BASE_URL",
    suffixe: "/v1",
    chemin: "/v1/messages",
  },
  {
    provider: "openai",
    modele: "gpt-5.5",
    cle: "OPENAI_API_KEY",
    adresse: "OPENAI_BASE_URL",
    suffixe: "/v1",
    chemin: "/v1/chat/completions",
  },
] as const) {
  test(`agent-langgraph sur ${provider}, clé et adresse écrites : le tour part vers cette adresse`, async () => {
    const chemins: string[] = [];
    const fournisseur = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        chemins.push(new URL(request.url).pathname);
        return REPONSES[provider]();
      },
    });
    const port = await reservePort();
    const harnais = lancerLangGraph({
      PORT: String(port),
      BOT_PROVIDER: provider,
      BOT_MODEL: modele,
      [cle]: "cle-de-test",
      [adresse]: `http://127.0.0.1:${fournisseur.port}${suffixe}`,
    });
    try {
      const flux = await tourLangGraph(port, harnais);
      expect(chemins).toEqual([chemin]);
      expect(flux).toContain("Bonjour.");
      expect(flux).toContain("RUN_FINISHED");
    } finally {
      harnais.kill();
      await harnais.exited;
      fournisseur.stop(true);
    }
  }, 30_000);
}

/**
 * Un mandataire HTTP local, donné au harnais par `HTTPS_PROXY` et `HTTP_PROXY` : il note la première
 * ligne de chaque demande (`CONNECT generativelanguage.googleapis.com:443 …`) et ferme. Rien ne
 * sort par lui ; il dit seulement où le harnais voulait aller.
 */
function mandataireLocal() {
  const vus: string[] = [];
  let premiere: () => void = () => {};
  const premiereDemande = new Promise<void>((resolve) => {
    premiere = resolve;
  });
  const ecoute = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        vus.push(new TextDecoder().decode(data).split("\r\n")[0] ?? "");
        premiere();
        socket.end();
      },
    },
  });
  return {
    adresse: `http://127.0.0.1:${ecoute.port}`,
    vus,
    premiereDemande,
    arreter: () => ecoute.stop(true),
  };
}

/*
 * Escouade (#486, revue de la PR 1023) : une adresse d'Anthropic ou de Google sans hôte refuse le
 * démarrage, et rien ne part. `${PASSERELLE}/v1beta` avec `PASSERELLE` vide se réduit à `/v1beta` :
 * sa racine vide menait `@google/generative-ai` à `generativelanguage.googleapis.com`. Le harnais
 * tourne derrière un mandataire local ; s'il écoute quand même, un tour lui est envoyé, et le
 * mandataire dit s'il a voulu sortir.
 */
for (const { provider, modele, cle, adresse, valeurs } of [
  {
    provider: "google",
    modele: "gemini-2.5-flash",
    cle: "GOOGLE_API_KEY",
    adresse: "GOOGLE_GENERATIVE_AI_BASE_URL",
    valeurs: [
      "/v1beta",
      "/",
      "//",
      "/v1",
      "/v1alpha/",
      "generativelanguage.googleapis.com/v1beta",
      "ftp://modele.test/v1beta",
      "https://modele.test/v1beta?cle=1",
    ],
  },
  {
    provider: "anthropic",
    modele: "claude-sonnet-5-5",
    cle: "ANTHROPIC_API_KEY",
    adresse: "ANTHROPIC_BASE_URL",
    valeurs: ["/v1", "/", "api.anthropic.com/v1", "https://modele.test/v1#x"],
  },
] as const) {
  test(`agent-langgraph sur ${provider} refuse une adresse sans hôte, et rien ne part vers l'extérieur`, async () => {
    for (const valeur of valeurs) {
      const mandataire = mandataireLocal();
      const port = await reservePort();
      const harnais = lancerLangGraph({
        PORT: String(port),
        BOT_PROVIDER: provider,
        BOT_MODEL: modele,
        [cle]: "cle-de-test",
        [adresse]: valeur,
        HTTPS_PROXY: mandataire.adresse,
        HTTP_PROXY: mandataire.adresse,
      });
      try {
        // Refuse, il sort ; écoute, il reçoit un tour, jusqu'à sa fin ou sa première demande au dehors.
        for (let essai = 0; essai < 200 && harnais.exitCode === null; essai++) {
          const pret = await fetch(`http://127.0.0.1:${port}/health`).catch(
            () => null,
          );
          if (pret?.ok) {
            await Promise.race([
              envoyerTour(port).catch(() => ""),
              mandataire.premiereDemande,
              Bun.sleep(8_000),
            ]);
            break;
          }
          await Bun.sleep(50);
        }
      } finally {
        if (harnais.exitCode === null) harnais.kill();
        await harnais.exited;
        mandataire.arreter();
      }
      const erreur = await new Response(harnais.stderr).text();
      expect({
        valeur,
        code: harnais.exitCode,
        sorties: mandataire.vus,
      }).toEqual({ valeur, code: 1, sorties: [] });
      expect(erreur).toContain(`${adresse} ne peut pas servir : `);
      expect(erreur).toContain(
        "Ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite.",
      );
    }
  }, 60_000);
}

test("la règle partagée des harnais : adresse écrite ou refus qui nomme la variable", () => {
  expect(
    botModelAddress("google", {
      GOOGLE_GENERATIVE_AI_BASE_URL: " https://modele.test ",
    }),
  ).toEqual({ address: "https://modele.test" });
  expect(botModelAddress("google", { GOOGLE_API_KEY: "cle" })).toEqual({
    refusal:
      "GOOGLE_GENERATIVE_AI_BASE_URL n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans GOOGLE_GENERATIVE_AI_BASE_URL, puis redémarrez ce Bot.",
  });
  // Escouade (#486) : une adresse d'Anthropic ou de Google sans hôte est refusée, et le refus dit
  // quoi écrire ; une adresse entière passe telle qu'écrite.
  expect(
    botModelAddress("google", { GOOGLE_GENERATIVE_AI_BASE_URL: " /v1beta " }),
  ).toEqual({
    refusal:
      "GOOGLE_GENERATIVE_AI_BASE_URL ne peut pas servir : ce n'est pas une adresse entière, avec http:// ou https:// et un hôte. Ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez dans GOOGLE_GENERATIVE_AI_BASE_URL l'adresse entière du fournisseur (Google : https://generativelanguage.googleapis.com/v1beta), puis redémarrez ce Bot.",
  });
  expect(
    botModelAddress("anthropic", {
      ANTHROPIC_BASE_URL: "https://modele.test/v1?x=1",
    }),
  ).toEqual({
    refusal:
      "ANTHROPIC_BASE_URL ne peut pas servir : elle porte une requête ou un fragment (? ou #). Ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez dans ANTHROPIC_BASE_URL l'adresse entière du fournisseur (Anthropic : https://api.anthropic.com/v1), puis redémarrez ce Bot.",
  });
  expect(
    botModelAddress("anthropic", { ANTHROPIC_BASE_URL: "http://modele.test" }),
  ).toEqual({ address: "http://modele.test" });
  // Un fournisseur vide est OpenAI, comme pour tout lecteur de BOT_PROVIDER ; l'exemple d'Albert suit.
  expect(botModelAddress("", { OPENAI_BASE_URL: "  " })).toEqual({
    refusal:
      "OPENAI_BASE_URL n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans OPENAI_BASE_URL (Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1), puis redémarrez ce Bot.",
  });
});

/*
 * Les exemples (`examples/*-bot`) ne sont pas installés par la CI : leurs dépendances manquent, et
 * l'import échouerait avant le refus. Leur source est lue : chacun passe par la règle partagée et
 * donne l'adresse à son client. L'exemple Python, qui lit l'adresse avant ses imports, tourne.
 */
test("les exemples TypeScript passent par la règle partagée et donnent l'adresse à leur client", () => {
  for (const [dossier, client] of [
    ["langgraph-bot", "configuration: { baseURL: BASE_URL }"],
    ["mastra-bot", "createOpenAI({ baseURL: BASE_URL })"],
  ] as const) {
    const source = readFileSync(
      join(RACINE, "examples", dossier, "src", "index.ts"),
      "utf8",
    );
    expect(source).toContain('botModelAddress("openai", process.env)');
    expect(source).toContain(client);
    expect(source).not.toMatch(/import \{ openai \} from "@ai-sdk\/openai"/);
  }
});

test("l'exemple Python refuse de démarrer sans OPENAI_BASE_URL", async () => {
  for (const vide of ["", "   "]) {
    const { code, erreur } = await refus(
      Bun.spawn(
        [
          "python3",
          "-I",
          join(RACINE, "examples", "pydantic-ai-bot", "src", "app.py"),
        ],
        {
          env: {
            PATH: process.env.PATH ?? "",
            OPENAI_API_KEY: "cle-de-test",
            OPENAI_BASE_URL: vide,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      ),
    );
    expect(code).toBe(1);
    expect(erreur).toContain(
      "OPENAI_BASE_URL n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite.",
    );
  }
});
