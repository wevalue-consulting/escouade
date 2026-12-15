// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import {
  type BaseEvent,
  EventType,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import { personMessageText } from "@openbot/shared/person-messages";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import {
  REPONSE_COUPEE,
  signaleLaReponseCoupee,
} from "@openbot/toolkit/copilotkit/reponse-coupee";
import { from, lastValueFrom, of, toArray } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { withoutChatCompletionsNormalizer } from "../src/chat-completions-content";
import { loadConfig } from "../src/config";
import {
  mountCopilotRuntime,
  normalizeModelBaseUrls,
  type RegisteredAgent,
  type RuntimeModel,
} from "../src/copilot";
import { testEnvironment } from "./support/environment";
import { runnerSansBase } from "./support/runner-local";

/**
 * Escouade (#1575) : une réponse que le fournisseur arrête à sa longueur maximale (`finish_reason`
 * « length ») le dit à la personne. Avant, le tour finissait par un RUN_FINISHED ordinaire, et un
 * brouillon de compte rendu arrêté au milieu d'une phrase s'affichait comme complet.
 *
 * Par le chemin réel : un faux fournisseur compatible OpenAI (Chat Completions, comme Albert sous
 * `OPENAI_BASE_URL`), le runtime monté, et les événements SSE que lit le navigateur.
 */

const MODELE = "albert-large";
const PHRASE = personMessageText(REPONSE_COUPEE, {}, "fr");

type SseEvent = BaseEvent & {
  delta?: string;
  code?: string;
  message?: string;
  usage?: unknown;
};

/** La raison de fin que le faux fournisseur envoie au prochain tour. */
let raison = "length";

function morceau(delta: Record<string, unknown>, finish: string | null) {
  return `data: ${JSON.stringify({
    id: "cmpl-coupe",
    object: "chat.completion.chunk",
    created: 1,
    model: MODELE,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

const fournisseur = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch() {
    const corps = [
      morceau({ role: "assistant", content: "" }, null),
      morceau({ content: "Décisions : le départ du samedi " }, null),
      morceau({ content: "est avancé à" }, null),
      morceau({}, raison),
      `data: ${JSON.stringify({
        id: "cmpl-coupe",
        object: "chat.completion.chunk",
        created: 1,
        model: MODELE,
        choices: [],
        usage: { prompt_tokens: 30_000, completion_tokens: 2_000 },
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    return new Response(corps, {
      headers: { "content-type": "text/event-stream" },
    });
  },
});

const runner = runnerSansBase();
const VARIABLES = [
  "OPENAI_BASE_URL",
  "BOT_MODEL",
  "BOT_PROVIDER",
  "COPILOTKIT_OPENAI_API",
] as const;
const sauves = Object.fromEntries(
  VARIABLES.map((name) => [name, process.env[name]]),
);
const fetchTrouve = globalThis.fetch;
const fetchBrut = withoutChatCompletionsNormalizer(fetchTrouve);

beforeEach(() => {
  raison = "length";
  globalThis.fetch = fetchBrut;
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${fournisseur.port}/v1`;
  normalizeModelBaseUrls();
});

afterEach(() => {
  globalThis.fetch = fetchBrut;
  for (const name of VARIABLES) {
    const valeur = sauves[name];
    if (valeur === undefined) delete process.env[name];
    else process.env[name] = valeur;
  }
});

afterAll(() => {
  globalThis.fetch = fetchTrouve;
  runner.dispose();
  fournisseur.stop(true);
});

function monte() {
  const model: RuntimeModel = {
    provider: "openai",
    defaultModel: MODELE,
    pinned: true,
  };
  const bot: RegisteredAgent = {
    id: "general-assistant",
    name: "Assistant général",
    type: "built_in",
    systemPrompt: "Sois utile.",
  };
  const personne = { id: "personne", name: "Camille" };
  return mountCopilotRuntime(
    loadConfig(testEnvironment()),
    createActorAgentResolver({
      model,
      loadAgents: async () => [bot],
      resolveModelApiKey: async () => "cle-d-essai",
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => personne,
    async () => ({ id: personne.id, role: "user" }),
    { runner },
  );
}

/** Un tour lancé comme l'app le lance, lu jusqu'au bout et passé par la vérification du client AG-UI. */
async function tour(): Promise<SseEvent[]> {
  const threadId = `fil-${crypto.randomUUID()}`;
  const reponse = await monte().handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/general-assistant/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId: `run-${crypto.randomUUID()}`,
        state: {},
        messages: [
          {
            id: `q-${threadId}`,
            role: "user",
            content: "Prépare ici un brouillon de compte rendu.",
          },
        ],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(reponse.status).toBe(200);
  const texte = await reponse.text();
  const evenements = texte
    .split(/\r?\n\r?\n/)
    .map((bloc) =>
      bloc
        .split(/\r?\n/)
        .filter((ligne) => ligne.startsWith("data:"))
        .map((ligne) => ligne.slice(5).trimStart())
        .join("\n"),
    )
    .filter((data) => data && data !== "[DONE]")
    .map((data) => JSON.parse(data) as SseEvent);
  return (await lastValueFrom(
    from(evenements).pipe(verifyEvents(false), toArray()),
  )) as SseEvent[];
}

const texteDe = (evenements: SseEvent[]) =>
  evenements
    .filter((e) => e.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((e) => e.delta)
    .join("");

const fins = (evenements: SseEvent[]) =>
  evenements.filter(
    (e) => e.type === EventType.RUN_FINISHED || e.type === EventType.RUN_ERROR,
  );

test("une réponse coupée à sa longueur maximale : le texte reste, le tour finit en le disant, une fois, l'usage gardé", async () => {
  const evenements = await tour();
  expect(texteDe(evenements)).toBe(
    "Décisions : le départ du samedi est avancé à",
  );
  expect(fins(evenements)).toEqual([
    expect.objectContaining({
      type: EventType.RUN_ERROR,
      code: REPONSE_COUPEE,
      message: PHRASE,
      usage: [
        expect.objectContaining({ inputTokens: 30_000, outputTokens: 2_000 }),
      ],
    }),
  ]);
  expect(evenements.at(-1)?.type).toBe(EventType.RUN_ERROR);
});

test("une réponse finie normalement ne change pas", async () => {
  raison = "stop";
  const evenements = await tour();
  expect(texteDe(evenements)).toBe(
    "Décisions : le départ du samedi est avancé à",
  );
  expect(fins(evenements)).toEqual([
    expect.objectContaining({ type: EventType.RUN_FINISHED }),
  ]);
});

test("la phrase dit que la réponse est incomplète et quoi faire, dans les deux langues", () => {
  expect(PHRASE).toContain("incomplet");
  expect(PHRASE).toContain("Demandez la suite");
  expect(personMessageText(REPONSE_COUPEE, {}, "en")).toContain(
    "Ask for the rest",
  );
});

test("l'agent intégré seul, sur un modèle fictif : la coupure est dite", async () => {
  const evenements: BaseEvent[] = [];
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: {
        specificationVersion: "v3",
        provider: "fictif",
        modelId: "coupe",
        supportedUrls: {},
        doGenerate: () => {
          throw new Error("Hors flux");
        },
        async doStream() {
          return {
            stream: new ReadableStream({
              start(sortie) {
                sortie.enqueue({ type: "stream-start", warnings: [] });
                sortie.enqueue({ type: "text-start", id: "t" });
                sortie.enqueue({ type: "text-delta", id: "t", delta: "Voilà" });
                sortie.enqueue({ type: "text-end", id: "t" });
                sortie.enqueue({
                  type: "finish",
                  finishReason: { unified: "length", raw: "length" },
                  usage: {
                    inputTokens: { total: 15 },
                    outputTokens: { total: 3 },
                  },
                });
                sortie.close();
              },
            }),
          };
        },
      } as never,
      prompt: "Réponds.",
    },
    { observe: (source) => source },
  ).clone();
  await new Promise<void>((resolve, reject) =>
    agent
      .run({
        threadId: "sujet",
        runId: "tour",
        state: {},
        tools: [],
        context: [],
        forwardedProps: {},
        messages: [{ role: "user", id: "q", content: "Compte rendu" }],
      })
      .subscribe({
        next: (event) => evenements.push(event),
        complete: resolve,
        error: reject,
      }),
  );
  expect(
    evenements.filter(
      (e) =>
        e.type === EventType.RUN_FINISHED || e.type === EventType.RUN_ERROR,
    ),
  ).toEqual([expect.objectContaining({ code: REPONSE_COUPEE })]);
});

test("un tour arrêté pour une question ou une validation n'est pas une réponse coupée", async () => {
  const arret = {
    type: EventType.RUN_FINISHED,
    threadId: "sujet",
    runId: "tour",
    metadata: { finishReason: "length" },
    outcome: { type: "interrupt", interrupts: [] },
  } as BaseEvent;
  const sortie = await lastValueFrom(
    signaleLaReponseCoupee(of(arret)).pipe(toArray()),
  );
  expect(sortie).toEqual([arret]);
});
