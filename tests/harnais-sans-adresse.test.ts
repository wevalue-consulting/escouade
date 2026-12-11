// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { botModelAddress } from "../shared/model-address";
import { lancerLangGraph, REPONSES, tourLangGraph } from "./support/langgraph";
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
