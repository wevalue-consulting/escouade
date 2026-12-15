// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { TokenUsage } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import { middlewareConsommation } from "../src/consommation/enregistrement";
import type { LigneConsommation } from "../src/consommation/store";

/**
 * Les jetons tels qu'un fournisseur compatible OpenAI les rend, de bout en bout (#69, pour #91).
 *
 * Le chemin réel, sans rien simuler entre le fil et la base : le client Chat Completions de l'AI SDK
 * que `resolveModel` du runtime construit quand `OPENAI_BASE_URL` n'est pas un hôte d'OpenAI (Mistral
 * en direct, Albert), le compteur du toolkit, le runtime, le middleware qui écrit les lignes. Seul le
 * fournisseur est faux : un serveur sur 127.0.0.1 qui rejoue un flux de Mistral
 * (`fixtures/mistral-wire/small-texte.sse`, reconstitué : voir le README de ce dossier).
 *
 * Deux faits que #91 suppose, tenus ici :
 * - le client demande l'usage en flux (`stream_options.include_usage`). L'AI SDK le demande à chaque
 *   appel ; une montée de version qui cesserait de le faire ferait échouer ce test ;
 * - un fournisseur qui ne le rend pas donne une exécution « inconnue », sans jetons, et non zéro.
 *
 * Le collègue IA est cloné avant de tourner, comme le runtime le fait pour chaque exécution et chaque
 * suggestion (`agents[agentId].clone()`) : le clone garde le middleware.
 */

const AVEC_USAGE = readFileSync(
  new URL("./fixtures/mistral-wire/small-texte.sse", import.meta.url),
  "utf8",
);

/** Seul l'usage du dernier morceau change, jusqu'à son absence complète. */
function avecUsage(usage?: Record<string, unknown>): string {
  return AVEC_USAGE.split("\n")
    .map((ligne) => {
      if (!ligne.startsWith("data: {")) return ligne;
      const morceau = JSON.parse(ligne.slice("data: ".length)) as Record<
        string,
        unknown
      >;
      if ("usage" in morceau) morceau.usage = usage;
      return `data: ${JSON.stringify(morceau)}`;
    })
    .join("\n");
}

const VARIABLES = [
  "OPENAI_BASE_URL",
  "OPENAI_API_KEY",
  "COPILOTKIT_OPENAI_API",
] as const;
const avant = Object.fromEntries(
  VARIABLES.map((nom) => [nom, process.env[nom]]),
);

let reponse = AVEC_USAGE;
const demandes: Record<string, unknown>[] = [];
let fournisseur: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  fournisseur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (
        request.method !== "POST" ||
        new URL(request.url).pathname !== "/v1/chat/completions"
      )
        return new Response(null, { status: 404 });
      demandes.push((await request.json()) as Record<string, unknown>);
      return new Response(reponse, {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    },
  });
  for (const nom of VARIABLES) delete process.env[nom];
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${fournisseur.port}/v1`;
});

afterAll(async () => {
  await fournisseur.stop(true);
  for (const nom of VARIABLES) {
    const valeur = avant[nom];
    if (valeur === undefined) delete process.env[nom];
    else process.env[nom] = valeur;
  }
});

/** Une exécution du collègue IA, telle que le runtime la lance, et les lignes qu'elle écrit. */
async function executer(flux: string) {
  reponse = flux;
  demandes.length = 0;
  const ecrites: LigneConsommation[][] = [];
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: "openai/mistral-small-2603",
      apiKey: "cle-essai",
      prompt: "Réponds.",
    } as BuiltInAgentConfiguration,
    { observe: (run) => run },
  );
  agent.use(
    middlewareConsommation(
      async (lignes) => {
        ecrites.push(lignes);
      },
      "personne-1",
      "collegue-1",
    ),
  );
  const clone = agent.clone();
  clone.threadId = "conversation-1";
  clone.setMessages([{ id: "q", role: "user", content: "Fais-le." }]);
  const fins: TokenUsage[][] = [];
  await clone.runAgent(
    { runId: "execution-1" },
    {
      onRunFinishedEvent: ({ event }) => {
        fins.push(event.usage ?? []);
      },
    },
  );
  expect(fins).toHaveLength(1);
  return { ecrites, usage: fins[0]! };
}

const base = {
  userId: "personne-1",
  agentId: "collegue-1",
  threadId: "conversation-1",
  runId: "execution-1",
};

describe("ce qu'un fournisseur compatible OpenAI rend, jusqu'à la base", () => {
  test("le client demande l'usage en flux, et les jetons rendus sont enregistrés", async () => {
    const { ecrites, usage } = await executer(AVEC_USAGE);
    expect(usage[0]!.totalTokens).toBe(45);
    expect(demandes).toHaveLength(1);
    expect(demandes[0]?.stream).toBe(true);
    expect(demandes[0]?.stream_options).toEqual({ include_usage: true });
    expect(ecrites).toEqual([
      [
        {
          ...base,
          mesure: "mesure",
          fournisseur: "openai.chat",
          modele: "mistral-small-2603",
          mesurePartielle: false,
          jetonsEntree: 40,
          jetonsSortie: 5,
        },
      ],
    ]);
  });

  test("un détail seul ne complète jamais une entrée ou sortie absente", async () => {
    const { ecrites, usage } = await executer(
      avecUsage({
        prompt_tokens_details: { cached_tokens: 15, cache_write_tokens: 2 },
        completion_tokens_details: { reasoning_tokens: 8 },
      }),
    );
    expect(usage[0]).toMatchObject({
      cachedInputTokens: 15,
      cacheWriteInputTokens: 2,
      reasoningTokens: 8,
    });
    expect(ecrites.flat()).toEqual([
      {
        ...base,
        mesure: "inconnu",
        fournisseur: null,
        modele: null,
        jetonsEntree: null,
        jetonsSortie: null,
        jetonsCacheLu: 15,
        jetonsCacheEcrit: 2,
        jetonsRaisonnement: 8,
      },
    ]);
  });

  test("les détails explicites restent inclus dans le total, même à zéro", async () => {
    const { ecrites, usage } = await executer(
      avecUsage({
        prompt_tokens: 40,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 3 },
        completion_tokens_details: { reasoning_tokens: 2 },
      }),
    );
    expect(usage[0]).toMatchObject({
      totalTokens: 45,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 3,
      reasoningTokens: 2,
    });
    expect(ecrites.flat()).toEqual([
      {
        ...base,
        mesure: "mesure",
        mesurePartielle: false,
        fournisseur: "openai.chat",
        modele: "mistral-small-2603",
        jetonsEntree: 40,
        jetonsSortie: 5,
        jetonsCacheLu: 0,
        jetonsCacheEcrit: 3,
        jetonsRaisonnement: 2,
      },
    ]);
  });

  // #1045 : le SDK peut combler par zéro le côté absent, puis additionner
  // les deux côtés. Vérifier la fin du flux en plus de la ligne enregistrée.
  test.each([
    ["entrée seule", { prompt_tokens: 40 }, 40, null],
    ["sortie seule", { completion_tokens: 5 }, null, 5],
    ["entrée seule à zéro", { prompt_tokens: 0 }, 0, null],
    [
      "sortie explicitement nulle",
      { prompt_tokens: 40, completion_tokens: 0 },
      40,
      0,
    ],
    [
      "entrée explicitement nulle",
      { prompt_tokens: 0, completion_tokens: 5 },
      0,
      5,
    ],
  ] as const)(
    "%s : préserver la mesure et ne totaliser que les deux côtés connus",
    async (_cas, rendu, jetonsEntree, jetonsSortie) => {
      const { ecrites, usage } = await executer(avecUsage(rendu));
      expect(demandes).toHaveLength(1);
      expect(usage).toHaveLength(1);
      expect(ecrites).toEqual([
        [
          {
            ...base,
            mesure: "mesure",
            fournisseur: "openai.chat",
            modele: "mistral-small-2603",
            mesurePartielle: jetonsEntree === null || jetonsSortie === null,
            jetonsEntree,
            jetonsSortie,
          },
        ],
      ]);
      if (jetonsEntree === null || jetonsSortie === null)
        expect(usage[0]!.totalTokens).toBeUndefined();
      else expect(usage[0]!.totalTokens).toBe(jetonsEntree + jetonsSortie);
    },
  );

  test("un fournisseur qui ne rend pas l'usage donne une exécution inconnue, pas zéro jeton", async () => {
    const { ecrites } = await executer(avecUsage());
    expect(demandes).toHaveLength(1);
    expect(demandes[0]?.stream_options).toEqual({ include_usage: true });
    expect(ecrites).toEqual([
      [
        {
          ...base,
          mesure: "inconnu",
          fournisseur: null,
          modele: null,
          jetonsEntree: null,
          jetonsSortie: null,
        },
      ],
    ]);
  });
});
