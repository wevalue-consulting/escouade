// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import {
  type BaseEvent,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import {
  type BuiltInAgentClassicConfig,
  resolveModel,
} from "@copilotkit/runtime/v2";
import { from, lastValueFrom, toArray } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import {
  endsTheWait,
  reasoningFromRawChunks,
  reasoningHeardAhead,
  withChatReasoning,
} from "../src/agents/chat-reasoning";
import { createAgentFetch } from "../src/agents/endpoint";
import {
  installChatCompletionsNormalizer,
  listeningToChunks,
  withChatCompletionsNormalized,
  withoutChatCompletionsNormalizer,
} from "../src/chat-completions-content";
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
 * Escouade (#109) : le raisonnement s'affiche PENDANT qu'il arrive, pas avec la réponse.
 *
 * Essai réel du 2026-12-06, Mistral en direct : l'écran ne montrait que « Réflexion… » pendant toute
 * l'attente, et le raisonnement n'apparaissait qu'avec la réponse, déjà replié. Mesuré ici, avec un
 * Mistral factice qui espace ses chunks : le serveur ne rendait le premier `REASONING_MESSAGE_CONTENT`
 * qu'après le chunk qui porte le premier texte. Le client de l'AI SDK (`@ai-sdk/openai` 3.0.99) lit le
 * flux en avance jusqu'au premier chunk de sortie avant de rendre le sien, et un chunk de raisonnement
 * seul n'en est pas un (`withChatReasoning`, `agents/chat-reasoning.ts`, le raconte).
 *
 * Ce fichier tient la correction par un verrou, pas par un chronomètre : le faux fournisseur envoie le
 * raisonnement, puis attend `release()` avant d'envoyer la réponse ou l'appel d'outil. Le premier
 * raisonnement doit sortir avant que le verrou ne s'ouvre ; le reste du tour, ensuite, ne change pas.
 */

type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type Part =
  Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<
    infer P
  >
    ? P
    : never;
type SseEvent = BaseEvent & {
  delta?: string;
  messageId?: string;
  toolCallName?: string;
};

const LARGE = "mistral-large-4-0";
const GLM = "zai-glm-5-4";
const ANSWER = "Bonjour, je réponds en français, à votre service.";
/** Le raisonnement entier de `large-raisonnement-texte.sse`, ses trois blocs `thinking` bout à bout. */
const LARGE_REASONING =
  "The user is testing whether I answer in French. Je réponds.";
/** Le raisonnement entier de `glm-raisonnement-outil.sse`. */
const GLM_REASONING =
  "La personne veut l'offre la moins chère. Je compare les trois devis, donc j'ouvre d'abord le tableau.";
/** Combien de temps attendre le premier raisonnement, verrou fermé. Large : la CI est lente, le serveur non. */
const PATIENCE_MS = 3_000;

/** Les événements SSE d'un fichier de `fixtures/mistral-wire/`, un par élément, fin de bloc comprise. */
const blocksOf = (name: string) =>
  readFileSync(
    new URL(`./fixtures/mistral-wire/${name}`, import.meta.url),
    "utf8",
  )
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => `${block}\n\n`);

/** Ce que le faux fournisseur répond à la prochaine requête. */
type Scenario = {
  blocks: string[];
  /** L'événement devant lequel il s'arrête jusqu'à `release()`. */
  gate: number;
  /** L'événement devant lequel il s'arrête pour de bon : seul l'abandon du client le libère. */
  stall?: number;
  released: boolean;
  release(): void;
  opened: Promise<void>;
  /** Résolue quand le client abandonne la réponse avant sa fin : le tour arrêté a bien coupé l'appel. */
  dropped: Promise<void>;
  drop(): void;
  /** Une erreur HTTP à la place du flux. */
  refusal?: { status: number; body: unknown };
};

let scenario: Scenario | undefined;
/** Le corps de chaque requête reçue par le faux fournisseur, dans l'ordre : ce qu'Escouade renvoie au modèle. */
const requests: string[] = [];

function gated(blocks: string[], gate: number): Scenario {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let drop = () => {};
  const dropped = new Promise<void>((resolve) => {
    drop = resolve;
  });
  const next: Scenario = {
    blocks,
    gate,
    released: false,
    opened,
    release() {
      next.released = true;
      open();
    },
    dropped,
    drop,
  };
  scenario = next;
  return next;
}

const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    requests.push(await request.text());
    const current = scenario;
    if (!current) return new Response("aucun scénario", { status: 500 });
    if (current.refusal)
      return Response.json(current.refusal.body, {
        status: current.refusal.status,
      });
    const encoder = new TextEncoder();
    let at = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (at === current.gate) await current.opened;
          if (at === current.stall) await current.dropped;
          const block = current.blocks[at];
          at += 1;
          if (block === undefined) controller.close();
          else controller.enqueue(encoder.encode(block));
        },
        cancel() {
          current.drop();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const runner = runnerSansBase();

/** Ce que lit le runtime dans l'environnement du processus, remis en place après chaque test. */
const VARIABLES = [
  "OPENAI_BASE_URL",
  "BOT_MODEL",
  "BOT_PROVIDER",
  "COPILOTKIT_OPENAI_API",
] as const;
const saved = Object.fromEntries(
  VARIABLES.map((name) => [name, process.env[name]]),
);
/** Le `fetch` trouvé, et le `fetch` brut sur lequel chaque test part : voir `mistral-thinking.test.ts`. */
const foundFetch = globalThis.fetch;
const originalFetch = withoutChatCompletionsNormalizer(foundFetch);
let uninstall: (() => void) | undefined;

beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = originalFetch;
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${provider.port}/v1`;
  normalizeModelBaseUrls();
});

afterEach(() => {
  // Un verrou resté fermé bloquerait la requête suivante, et l'arrêt du serveur.
  scenario?.release();
  scenario = undefined;
  uninstall?.();
  uninstall = undefined;
  globalThis.fetch = originalFetch;
  for (const name of VARIABLES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

afterAll(() => {
  globalThis.fetch = foundFetch;
  runner.dispose();
  provider.stop(true);
});

/** `promise`, ou un échec qui dit ce qui n'est pas venu au bout de `ms`. */
async function within<T>(promise: Promise<T>, ms: number, what: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} : rien au bout de ${ms} ms`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Le client de l'AI SDK tel que le runtime le construit pour Mistral en direct, normalisation posée. */
function mistralModel(modelId = LARGE): Model {
  uninstall = installChatCompletionsNormalizer();
  const model = resolveModel(`openai/${modelId}`, "cle-d-essai");
  if (typeof model === "string") throw new Error("resolveModel a rendu un nom");
  return model as Model;
}

const prompt = [
  { role: "user" as const, content: [{ type: "text" as const, text: "?" }] },
];

/** Lit `reader` jusqu'à la première partie qui satisfait `found`, et rend tout ce qui a été lu. */
async function readUntil<T>(
  read: () => Promise<T | undefined>,
  found: (item: T) => boolean,
) {
  const seen: T[] = [];
  for (;;) {
    const item = await read();
    if (item === undefined) return seen;
    seen.push(item);
    if (found(item)) return seen;
  }
}

function partsOf(stream: ReadableStream<Part>) {
  const reader = stream.getReader();
  return async () => {
    const { done, value } = await reader.read();
    return done ? undefined : value;
  };
}

const reasoningOf = (parts: Part[]) =>
  parts
    .flatMap((part) => (part.type === "reasoning-delta" ? [part.delta] : []))
    .join("");
const textOf = (parts: Part[]) =>
  parts
    .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
    .join("");

describe("le client de l'AI SDK, enveloppé : le raisonnement avant la réponse (#109)", () => {
  test("Large : le premier raisonnement sort avant que le fournisseur envoie la réponse, puis tout le tour, une fois", async () => {
    // Le rôle, puis deux chunks de raisonnement seul ; la transition (raisonnement et premier texte) attend.
    const gate = gated(blocksOf("large-raisonnement-texte.sse"), 3);
    const { stream } = await within(
      Promise.resolve(withChatReasoning(mistralModel()).doStream({ prompt })),
      PATIENCE_MS,
      "le flux du modèle",
    );
    const read = partsOf(stream);
    const before = await within(
      readUntil(read, (part) => part.type === "reasoning-delta"),
      PATIENCE_MS,
      "le premier raisonnement, verrou fermé",
    );
    expect(gate.released).toBe(false);
    expect(before).toMatchObject([
      { type: "reasoning-start" },
      { type: "reasoning-delta", delta: "The user is testing" },
    ]);

    gate.release();
    const after = await readUntil(read, () => false);
    const parts = [...before, ...after];
    expect(parts.some((part) => part.type === "error")).toBe(false);
    // Une fois : entendu en avance, il n'est pas répété par le flux du client.
    expect(reasoningOf(parts)).toBe(LARGE_REASONING);
    expect(
      parts.filter((part) => part.type === "reasoning-start"),
    ).toHaveLength(1);
    expect(parts.filter((part) => part.type === "reasoning-end")).toHaveLength(
      1,
    );
    // Fermé avant le premier texte, et la réponse inchangée.
    const end = parts.findIndex((part) => part.type === "reasoning-end");
    const firstWords = parts.findIndex(
      (part) => part.type === "text-delta" && part.delta,
    );
    expect(end).toBeLessThan(firstWords);
    expect(textOf(parts)).toBe(ANSWER);
    expect(parts.at(-1)).toMatchObject({
      type: "finish",
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 1203 }, outputTokens: { total: 87 } },
    });
  });

  test("une erreur du fournisseur après un raisonnement déjà montré : le raisonnement se ferme, l'erreur suit", async () => {
    const blocks = blocksOf("large-raisonnement-texte.sse").slice(0, 2);
    const gate = gated(
      [
        ...blocks,
        'data: {"error":{"message":"Service surchargé.","type":"server_error","param":null,"code":"503"}}\n\n',
      ],
      2,
    );
    const { stream } = await within(
      Promise.resolve(withChatReasoning(mistralModel()).doStream({ prompt })),
      PATIENCE_MS,
      "le flux du modèle",
    );
    const read = partsOf(stream);
    const before = await within(
      readUntil(read, (part) => part.type === "reasoning-delta"),
      PATIENCE_MS,
      "le premier raisonnement, verrou fermé",
    );
    expect(gate.released).toBe(false);
    gate.release();
    const parts = [...before, ...(await readUntil(read, () => false))];
    expect(parts.map((part) => part.type)).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "error",
    ]);
    const failure = parts.at(-1) as { error: Error };
    expect(failure.error.message).toContain("Service surchargé.");
  });

  test("une erreur avant tout raisonnement est levée comme avant : le SDK peut réessayer", async () => {
    gated(
      [
        'data: {"error":{"message":"Service surchargé.","type":"server_error","param":null,"code":"503"}}\n\n',
      ],
      99,
    );
    const model = withChatReasoning(mistralModel());
    await expect(model.doStream({ prompt })).rejects.toThrow(
      "Service surchargé.",
    );
    const refused = gated([], 0);
    refused.refusal = {
      status: 429,
      body: {
        object: "error",
        message: "Requests rate limit exceeded",
        type: "rate_limited",
        param: null,
        code: "1300",
      },
    };
    await expect(model.doStream({ prompt })).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  test("sans raisonnement (Mistral Small), le flux est celui du client, enveloppe ou non", async () => {
    gated(blocksOf("small-texte.sse"), 99);
    const bare = await readUntil(
      partsOf(
        (await mistralModel("mistral-small-2603").doStream({ prompt })).stream,
      ),
      () => false,
    );
    uninstall?.();
    gated(blocksOf("small-texte.sse"), 99);
    const wrapped = await readUntil(
      partsOf(
        (
          await withChatReasoning(mistralModel("mistral-small-2603")).doStream({
            prompt,
          })
        ).stream,
      ),
      () => false,
    );
    // Partie par partie, `response-metadata` et `finish` compris : l'usage et la fin du tour aussi
    // sont ceux du client (#322).
    expect(wrapped).toEqual(bare);
    expect(wrapped.at(-1)).toMatchObject({
      type: "finish",
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 40 }, outputTokens: { total: 5 } },
    });
  });

  test("le tour arrêté pendant le raisonnement : le flux finit sur l'erreur d'arrêt, et l'appel au fournisseur est coupé", async () => {
    const gate = gated(blocksOf("large-raisonnement-texte.sse"), 3);
    const stop = new AbortController();
    const { stream } = await within(
      Promise.resolve(
        withChatReasoning(mistralModel()).doStream({
          prompt,
          abortSignal: stop.signal,
        }),
      ),
      PATIENCE_MS,
      "le flux du modèle",
    );
    const read = partsOf(stream);
    await within(
      readUntil(read, (part) => part.type === "reasoning-delta"),
      PATIENCE_MS,
      "le premier raisonnement, verrou fermé",
    );
    stop.abort();
    // `streamText` voit son propre signal levé et rend un arrêt : il faut seulement que le flux finisse.
    const rest = await within(
      readUntil(read, () => false),
      PATIENCE_MS,
      "la fin du flux après l'arrêt",
    );
    expect(gate.released).toBe(false);
    expect(rest.slice(-2).map((part) => part.type)).toEqual([
      "reasoning-end",
      "error",
    ]);
    expect(rest.some((part) => part.type.startsWith("text"))).toBe(false);
    await within(gate.dropped, PATIENCE_MS, "l'appel au fournisseur coupé");
  });

  test("le flux annulé avant que le client ait rendu le sien : le client est annulé dès qu'il arrive", async () => {
    /*
     * Un seul chunk de raisonnement avant le verrou : une fois lu, la file est vide, et le flux attend le
     * client, comme quand `streamText` lit sans relâche. Au déverrouillage, la suite du raisonnement et
     * la transition passent, puis le fournisseur ne dit plus rien : seul l'abandon le libère.
     */
    const gate = gated(blocksOf("large-raisonnement-texte.sse"), 2);
    gate.stall = 4;
    const { stream } = await within(
      Promise.resolve(withChatReasoning(mistralModel()).doStream({ prompt })),
      PATIENCE_MS,
      "le flux du modèle",
    );
    const reader = stream.getReader();
    await within(
      readUntil(
        async () => {
          const { done, value } = await reader.read();
          return done ? undefined : value;
        },
        (part) => part.type === "reasoning-delta",
      ),
      PATIENCE_MS,
      "le premier raisonnement, verrou fermé",
    );
    await reader.cancel("tour arrêté");
    gate.release();
    await within(gate.dropped, PATIENCE_MS, "le flux du client annulé");
  });
});

describe("ce qui est entendu en avance (#109)", () => {
  const chunk = (delta: Record<string, unknown>) => ({
    choices: [{ index: 0, delta }],
  });

  test("le raisonnement jusqu'au premier chunk de sortie, celui-là compris, et rien après", async () => {
    const heard = reasoningHeardAhead();
    heard.hear(chunk({ role: "assistant", content: "" }));
    heard.hear(chunk({ reasoning_content: "A" }));
    await heard.started;
    const delivered: string[] = [];
    heard.deliverTo((delta) => delivered.push(delta));
    heard.hear(chunk({ reasoning_content: "B", content: "Bonjour" }));
    // Après le premier texte, le flux du client a la main : un raisonnement venu après passe par lui.
    heard.hear(chunk({ reasoning_content: "C" }));
    expect(delivered).toEqual(["A", "B"]);
    expect(heard.stop()).toBe(2);
    heard.hear(chunk({ reasoning_content: "D" }));
    expect(delivered).toEqual(["A", "B"]);
  });

  test("ce qui rend la main au client : du texte, un appel d'outil, une annotation, une erreur", () => {
    expect(endsTheWait(chunk({ content: "" }))).toBe(false);
    expect(endsTheWait(chunk({ reasoning_content: "…" }))).toBe(false);
    expect(endsTheWait(chunk({ tool_calls: [] }))).toBe(false);
    expect(endsTheWait(chunk({ content: "x" }))).toBe(true);
    expect(
      endsTheWait(chunk({ tool_calls: [{ index: 0, id: "a", function: {} }] })),
    ).toBe(true);
    expect(endsTheWait(chunk({ annotations: [{}] }))).toBe(true);
    expect(endsTheWait({ error: { message: "non" } })).toBe(true);
  });

  test("le flux du client reprend le raisonnement ouvert, sans répéter les chunks déjà rendus", async () => {
    const raw = (delta: Record<string, unknown>): Part => ({
      type: "raw",
      rawValue: chunk(delta),
    });
    let made = 0;
    const out: Part[] = [];
    const stream = new ReadableStream<Part>({
      start(controller) {
        for (const part of [
          { type: "stream-start", warnings: [] },
          raw({ role: "assistant", content: "" }),
          raw({ reasoning_content: "A" }),
          raw({ reasoning_content: "B", content: "Bonjour" }),
          { type: "text-start", id: "0" },
          { type: "text-delta", id: "0", delta: "Bonjour" },
          raw({ reasoning_content: "C" }),
          { type: "text-delta", id: "0", delta: "!" },
        ] as Part[])
          controller.enqueue(part);
        controller.close();
      },
    }).pipeThrough(
      reasoningFromRawChunks(false, () => `suite-${++made}`, {
        open: "en-avance",
        skip: 2,
      }),
    );
    for await (const part of stream) out.push(part);
    expect(out).toEqual([
      { type: "stream-start", warnings: [] },
      { type: "reasoning-end", id: "en-avance" },
      { type: "text-start", id: "0" },
      { type: "text-delta", id: "0", delta: "Bonjour" },
      { type: "reasoning-start", id: "suite-1" },
      { type: "reasoning-delta", id: "suite-1", delta: "C" },
      { type: "reasoning-end", id: "suite-1" },
      { type: "text-delta", id: "0", delta: "!" },
    ] as Part[]);
  });

  test("la normalisation fait entendre chaque chunk du flux, normalisé, à l'appel qui écoute, et à lui seul", async () => {
    const body = blocksOf("large-raisonnement-texte.sse").join("");
    const fetchImpl = (async () =>
      new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const normalized = withChatCompletionsNormalized(fetchImpl, {
      OPENAI_BASE_URL: "https://mistral.test/v1",
    });
    const call = () =>
      normalized("https://mistral.test/v1/chat/completions", {
        method: "POST",
        body: '{"stream":true}',
      }).then((response) => response.text());
    const heard: unknown[] = [];
    const text = await listeningToChunks((chunk) => heard.push(chunk), call);
    const sent = text
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice("data: ".length)));
    // Les mêmes chunks que ceux que reçoit le client, dans le même ordre : `content` déjà sans tableau.
    expect(heard).toEqual(sent);
    expect(heard).toHaveLength(8);
    // Hors de l'écoute, rien n'est entendu ; et un écouteur qui échoue ne coupe pas le flux.
    await call();
    expect(heard).toHaveLength(8);
    const again = await listeningToChunks(() => {
      throw new Error("écouteur en panne");
    }, call);
    expect(again).toBe(text);
  });

  test("#322 un écouteur qui modifie le chunk reçu ne change pas un octet du flux", async () => {
    // Le flux de Large : ses chunks de raisonnement sont réécrits, donc sérialisés par la normalisation.
    const body = blocksOf("large-raisonnement-texte.sse").join("");
    const fetchImpl = (async () =>
      new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const normalized = withChatCompletionsNormalized(fetchImpl, {
      OPENAI_BASE_URL: "https://mistral.test/v1",
    });
    const call = () =>
      normalized("https://mistral.test/v1/chat/completions", {
        method: "POST",
        body: '{"stream":true}',
      }).then((response) => response.text());
    const untouched = await call();
    let heard = 0;
    const meddled = await listeningToChunks((chunk) => {
      heard += 1;
      const delta = (
        chunk as { choices?: { delta?: Record<string, unknown> }[] }
      ).choices?.[0]?.delta;
      if (delta) {
        delta.reasoning_content = "réécrit par l'écouteur";
        delta.content = "réécrit par l'écouteur";
      }
    }, call);
    expect(heard).toBe(8);
    expect(meddled).toBe(untouched);
    expect(meddled).not.toContain("réécrit par l'écouteur");
  });
});

describe("un collègue IA intégré, par le runtime : le raisonnement en SSE avant la réponse (#109)", () => {
  const person = { id: "personne", name: "Camille" };

  function mounted(modelId: string) {
    const model: RuntimeModel = {
      provider: "openai",
      defaultModel: modelId,
      pinned: true,
    };
    const bot: RegisteredAgent = {
      id: "general-assistant",
      name: "Assistant général",
      type: "built_in",
      systemPrompt: "Sois utile.",
    };
    return mountCopilotRuntime(
      loadConfig(testEnvironment()),
      createActorAgentResolver({
        model,
        loadAgents: async () => [bot],
        resolveModelApiKey: async () => "cle-d-essai",
        agentFetch: createAgentFetch({ allowPrivateHosts: true }),
      }),
      async () => person,
      async () => ({ id: person.id, role: "user" }),
      { runner },
    );
  }

  /**
   * Un appel du runtime comme l'app le fait : `run` lance un tour, `connect` rouvre une conversation
   * (`join-thread.ts`) et reprend son flux.
   */
  function call(
    runtime: ReturnType<typeof mounted>,
    route: "run" | "connect",
    threadId: string,
    messages: RunAgentInput["messages"],
  ) {
    const runId = `run-${crypto.randomUUID()}`;
    return runtime.handler.fetch(
      new Request(
        `http://127.0.0.1/api/copilotkit/agent/general-assistant/${route}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          body: JSON.stringify({
            threadId,
            runId,
            state: {},
            messages,
            tools: [
              {
                name: "computer_navigate",
                description: "Ouvrir une adresse dans le navigateur.",
                parameters: {
                  type: "object",
                  properties: { url: { type: "string" } },
                  required: ["url"],
                },
              },
            ],
            context: [],
            forwardedProps: {},
          } satisfies RunAgentInput),
        },
      ),
    );
  }

  /** Un tour lancé comme l'app le lance, et un lecteur de ses événements SSE, un par un. */
  async function turn(modelId: string) {
    const runtime = mounted(modelId);
    const threadId = `fil-${crypto.randomUUID()}`;
    const response = await call(runtime, "run", threadId, [
      { id: `q-${threadId}`, role: "user", content: "Quel devis ?" },
    ]);
    return { runtime, threadId, next: eventsOf(response) };
  }

  /** Les événements SSE d'une réponse du runtime, un par un, à mesure qu'ils arrivent. */
  function eventsOf(response: Response) {
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("aucun corps");
    const decoder = new TextDecoder();
    const queue: SseEvent[] = [];
    let pending = "";
    return async (): Promise<SseEvent | undefined> => {
      for (;;) {
        const next = queue.shift();
        if (next) return next;
        const { done, value } = await reader.read();
        if (done) return undefined;
        pending += decoder.decode(value, { stream: true });
        const blocks = pending.split(/\r?\n\r?\n/);
        pending = blocks.pop() ?? "";
        for (const block of blocks) {
          const data = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data && data !== "[DONE]") queue.push(JSON.parse(data));
        }
      }
    };
  }

  /** Les événements d'un tour entier, passés par la vérification du client AG-UI du navigateur. */
  async function verified(events: SseEvent[]) {
    return (await lastValueFrom(
      from(events).pipe(verifyEvents(false), toArray()),
    )) as SseEvent[];
  }

  const reasoningIn = (events: SseEvent[]) =>
    events
      .filter((event) => event.type === "REASONING_MESSAGE_CONTENT")
      .map((event) => event.delta)
      .join("");

  test("Large : le premier REASONING_MESSAGE_CONTENT sort avant la réponse, puis la réponse inchangée", async () => {
    const gate = gated(blocksOf("large-raisonnement-texte.sse"), 3);
    const { next } = await turn(LARGE);
    const before = await within(
      readUntil(next, (event) => event.type === "REASONING_MESSAGE_CONTENT"),
      PATIENCE_MS,
      "le premier raisonnement en SSE, verrou fermé",
    );
    expect(gate.released).toBe(false);
    expect(before.at(-1)).toMatchObject({
      type: "REASONING_MESSAGE_CONTENT",
      delta: "The user is testing",
    });
    expect(before.some((event) => event.type.startsWith("TEXT_"))).toBe(false);

    gate.release();
    const events = await verified([
      ...before,
      ...(await readUntil(next, () => false)),
    ]);
    expect(events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
    expect(reasoningIn(events)).toBe(LARGE_REASONING);
    expect(
      events.filter((event) => event.type === "REASONING_START"),
    ).toHaveLength(1);
    expect(
      events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
    ).toBe(ANSWER);
    const end = events.findIndex((event) => event.type === "REASONING_END");
    const text = events.findIndex((event) => event.type.startsWith("TEXT_"));
    expect(end).toBeLessThan(text);
  });

  test("GLM 5.4 : le raisonnement sort avant l'appel d'outil, puis l'appel entier, inchangé", async () => {
    // Le rôle, puis trois chunks de raisonnement seul ; l'appel d'outil attend.
    const gate = gated(blocksOf("glm-raisonnement-outil.sse"), 4);
    const { next } = await turn(GLM);
    const before = await within(
      readUntil(next, (event) => event.type === "REASONING_MESSAGE_CONTENT"),
      PATIENCE_MS,
      "le premier raisonnement en SSE, verrou fermé",
    );
    expect(gate.released).toBe(false);
    expect(before.some((event) => event.type.startsWith("TOOL_"))).toBe(false);

    gate.release();
    const events = await verified([
      ...before,
      ...(await readUntil(next, () => false)),
    ]);
    expect(events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
    expect(reasoningIn(events)).toBe(GLM_REASONING);
    expect(
      events.filter((event) => event.type === "REASONING_START"),
    ).toHaveLength(1);
    const calls = events.filter((event) => event.type === "TOOL_CALL_START");
    expect(calls).toEqual([
      expect.objectContaining({
        toolCallId: "call_7f3a1c9e",
        toolCallName: "computer_navigate",
      }),
    ]);
    expect(
      events
        .filter((event) => event.type === "TOOL_CALL_ARGS")
        .map((event) => event.delta)
        .join(""),
    ).toBe('{"url":"https://devis.exemple.fr/tableau"}');
    const end = events.findIndex((event) => event.type === "REASONING_END");
    expect(end).toBeLessThan(events.indexOf(calls[0] as SseEvent));
  });

  test("la conversation rouverte pendant le raisonnement : la reprise le rend, une fois, et passe la vérification du client", async () => {
    const gate = gated(blocksOf("large-raisonnement-texte.sse"), 3);
    const { runtime, threadId, next } = await turn(LARGE);
    const before = await within(
      readUntil(next, (event) => event.type === "REASONING_MESSAGE_CONTENT"),
      PATIENCE_MS,
      "le premier raisonnement en SSE, verrou fermé",
    );
    // La personne quitte la conversation et y revient : l'app rouvre le flux du tour en cours.
    const again = eventsOf(await call(runtime, "connect", threadId, []));
    const resumed = await within(
      readUntil(again, (event) => event.type === "REASONING_MESSAGE_CONTENT"),
      PATIENCE_MS,
      "le raisonnement dans la reprise, verrou fermé",
    );
    expect(gate.released).toBe(false);
    expect(resumed.some((event) => event.type.startsWith("TEXT_"))).toBe(false);

    gate.release();
    const [run, reconnected] = await Promise.all([
      readUntil(next, () => false),
      readUntil(again, () => false),
    ]);
    expect(reasoningIn(await verified([...before, ...run]))).toBe(
      LARGE_REASONING,
    );
    const replay = await verified([...resumed, ...reconnected]);
    expect(reasoningIn(replay)).toBe(LARGE_REASONING);
    expect(
      replay.filter((event) => event.type === "REASONING_START"),
    ).toHaveLength(1);
    expect(
      replay
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
    ).toBe(ANSWER);
  });

  /** Un morceau de Chat Completions de Mistral, sans fin de tour. */
  const morceau = (model: string, delta: Record<string, unknown>) =>
    `data: ${JSON.stringify({
      id: "322",
      object: "chat.completion.chunk",
      created: 1796383800,
      model,
      choices: [{ index: 0, delta, finish_reason: null }],
    })}\n\n`;
  const pense = (text: string) => ({
    content: [{ type: "thinking", thinking: [{ type: "text", text }] }],
  });
  /** L'erreur que le fournisseur envoie dans le flux, d'un bloc avec les derniers morceaux. */
  const SURCHARGE =
    'data: {"error":{"message":"Service surchargé.","type":"server_error","param":null,"code":"503"}}\n\n';
  /** Le faux fournisseur se tient là où serait une passerelle : la phrase ne peut pas le nommer. */
  const EN_DIFFICULTE =
    "Your model provider is having problems right now. Wait a few minutes, then try again.";

  /** Un tour lancé comme l'app le lance, lu jusqu'au bout, passé par la vérification du client AG-UI. */
  async function wholeTurn(modelId: string) {
    const { next } = await turn(modelId);
    return verified(await readUntil(next, () => false));
  }

  test("#322 Large : deux morceaux de raisonnement puis l'erreur, sans attente : les deux s'affichent, puis la phrase claire, une fois", async () => {
    // Pas de verrou : les morceaux et l'erreur se suivent sans attente, comme dans un même paquet.
    gated(
      [
        morceau(LARGE, { role: "assistant", content: "" }),
        morceau(LARGE, pense("Premier morceau, ")),
        morceau(LARGE, pense("dernier morceau.")),
        SURCHARGE,
      ],
      99,
    );
    const events = await wholeTurn(LARGE);
    expect(reasoningIn(events)).toBe("Premier morceau, dernier morceau.");
    const failures = events.filter((event) => event.type === "RUN_ERROR");
    expect(failures).toEqual([
      expect.objectContaining({ message: EN_DIFFICULTE }),
    ]);
    expect(events.at(-1)).toBe(failures[0] as SseEvent);
  });

  test("#322 Small : deux morceaux de texte puis l'erreur, sans attente : le texte reste, puis la phrase claire, une fois", async () => {
    const SMALL = "mistral-small-2603";
    gated(
      [
        morceau(SMALL, { role: "assistant", content: "" }),
        morceau(SMALL, { content: "Premier morceau, " }),
        morceau(SMALL, { content: "dernier morceau." }),
        SURCHARGE,
      ],
      99,
    );
    const events = await wholeTurn(SMALL);
    expect(
      events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
    ).toBe("Premier morceau, dernier morceau.");
    // Après du texte, le client de l'AI SDK rend l'erreur du fournisseur telle quelle, en objet, et le
    // runtime l'écrit « AI SDK stream error: {…} » : la personne lit la phrase claire, pas ce JSON.
    const failures = events.filter((event) => event.type === "RUN_ERROR");
    expect(failures).toEqual([
      expect.objectContaining({ message: EN_DIFFICULTE }),
    ]);
    expect(events.at(-1)).toBe(failures[0] as SseEvent);
  });

  /**
   * #344, point 3 : un tour en erreur n'écrit plus rien au journal en passant par la vérification
   * d'AG-UI, et son SSE ne change pas.
   *
   * Le RUN_ERROR du runtime porte `threadId` et `runId`, que le protocole ne décrit pas. Depuis que
   * #322 le garde, `enforceEvents` (le `runAgent` du client AG-UI, côté runner) les retirait à chaque
   * tour en erreur, avec deux avertissements `[ag-ui][enforce] Removed unrecognised material …`.
   * `sayingProviderRefusals` ne les y met plus.
   *
   * Le SSE attendu est celui relevé avant la correction, événement par événement et champ par champ,
   * les identifiants du tour remplacés partout où ils paraissent et les horodatages retirés. Sans la
   * correction, la comparaison du SSE passe et seul le journal échoue.
   */
  async function releve(scenario: () => void, modelId: string) {
    scenario();
    const avertissements: string[] = [];
    const supprime = process.env.SUPPRESS_TRANSFORMATION_WARNINGS;
    delete process.env.SUPPRESS_TRANSFORMATION_WARNINGS;
    const warn = spyOn(console, "warn").mockImplementation((...line) => {
      avertissements.push(line.map(String).join(" "));
    });
    // Le refus écrit au journal ce que le fournisseur a dit (`model-provider-refused`) : sans objet ici.
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      // Lu pendant l'espion : le tour se déroule pendant la lecture, et ce qu'il écrit au journal avec.
      const events = await wholeTurn(modelId);
      let texte = JSON.stringify(
        events.map((event) => {
          const { timestamp: _, ...reste } = event as SseEvent & {
            timestamp?: unknown;
          };
          return reste;
        }),
      );
      const ids = events.flatMap((event) =>
        (["threadId", "runId", "messageId"] as const).flatMap((champ) => {
          const valeur = (event as Record<string, unknown>)[champ];
          return typeof valeur === "string" ? [valeur] : [];
        }),
      );
      for (const [rang, id] of [...new Set(ids)].entries())
        texte = texte.replaceAll(id, `id-${rang + 1}`);
      return {
        sse: JSON.parse(texte) as unknown[],
        enforce: avertissements.filter((ligne) =>
          ligne.includes("[ag-ui][enforce]"),
        ),
      };
    } finally {
      warn.mockRestore();
      error.mockRestore();
      if (supprime !== undefined)
        process.env.SUPPRESS_TRANSFORMATION_WARNINGS = supprime;
    }
  }

  /** Le RUN_STARTED du tour, tel que le runtime le rend, identifiants remplacés. */
  const DEMARRE = {
    type: "RUN_STARTED",
    threadId: "id-1",
    runId: "id-2",
    protocolVersion: "1.0",
    input: {
      threadId: "id-1",
      runId: "id-2",
      state: {},
      messages: [{ id: "q-id-1", role: "user", content: "Quel devis ?" }],
      tools: [
        {
          name: "computer_navigate",
          description: "Ouvrir une adresse dans le navigateur.",
          parameters: {
            type: "object",
            properties: { url: { type: "string" } },
            required: ["url"],
          },
        },
      ],
      context: [],
      forwardedProps: { openbotAskedRun: true },
    },
  };

  test("#344 une erreur dans le flux après du texte : le SSE est celui d'avant, et le journal reste muet", async () => {
    const SMALL = "mistral-small-2603";
    const { sse, enforce } = await releve(
      () =>
        gated(
          [
            morceau(SMALL, { role: "assistant", content: "" }),
            morceau(SMALL, { content: "Premier morceau, " }),
            morceau(SMALL, { content: "dernier morceau." }),
            SURCHARGE,
          ],
          99,
        ),
      SMALL,
    );
    expect(sse).toEqual([
      DEMARRE,
      { type: "TEXT_MESSAGE_START", messageId: "id-3", role: "assistant" },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "id-3",
        delta: "Premier morceau, ",
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "id-3",
        delta: "dernier morceau.",
      },
      { type: "TEXT_MESSAGE_END", messageId: "id-3" },
      { type: "RUN_ERROR", message: EN_DIFFICULTE },
    ]);
    expect(enforce).toEqual([]);
  });

  test("#344 un refus du fournisseur avant tout texte : le SSE est celui d'avant, et le journal reste muet", async () => {
    const { sse, enforce } = await releve(() => {
      gated([], 99).refusal = {
        status: 400,
        body: {
          error: {
            message: "Invalid 'tools': array too long.",
            type: "invalid_request_error",
            param: "tools",
            code: "array_above_max_length",
          },
        },
      };
    }, LARGE);
    expect(sse).toEqual([
      DEMARRE,
      {
        type: "RUN_ERROR",
        message:
          "Your model provider turned down the request because this Bot has more tools than the model accepts. Remove some of this Bot's apps, then try again.",
        // L'usage compté par le toolkit : un appel refusé n'a rien consommé (`run-usage.ts`).
        usage: [
          {
            provider: "openai.chat",
            model: LARGE,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
          },
        ],
      },
    ]);
    expect(enforce).toEqual([]);
  });

  /**
   * #322, point 5 : ce qu'Escouade renvoie au modèle après un appel d'outil de GLM 5.4, qui raisonne
   * avant chaque appel. La décision de la PR 276 (le raisonnement n'est pas renvoyé) est mesurée ici,
   * contre le faux fournisseur : la requête suivante porte l'appel et son résultat, bien formés, et
   * rien du raisonnement, ni son texte, ni bloc `thinking`, ni `reasoning_content`.
   */
  test("#322 GLM 5.4, la suite d'un appel d'outil : le modèle reçoit son appel et le résultat, sans le raisonnement", async () => {
    gated(blocksOf("glm-raisonnement-outil.sse"), 99);
    const { runtime, threadId, next } = await turn(GLM);
    const first = await verified(await readUntil(next, () => false));
    expect(reasoningIn(first)).toBe(GLM_REASONING);
    // L'app renvoie la conversation telle qu'elle la tient : la question, le raisonnement, l'appel,
    // puis son résultat, que le navigateur a obtenu.
    const toolCall = {
      id: "call_7f3a1c9e",
      type: "function" as const,
      function: {
        name: "computer_navigate",
        arguments: '{"url":"https://devis.exemple.fr/tableau"}',
      },
    };
    gated(blocksOf("small-texte.sse"), 99);
    const followUp = eventsOf(
      await call(runtime, "run", threadId, [
        { id: `q-${threadId}`, role: "user", content: "Quel devis ?" },
        { id: `r-${threadId}`, role: "reasoning", content: GLM_REASONING },
        {
          id: `a-${threadId}`,
          role: "assistant",
          content: "",
          toolCalls: [toolCall],
        },
        {
          id: `t-${threadId}`,
          role: "tool",
          toolCallId: toolCall.id,
          content: "Le tableau des devis est ouvert.",
        },
      ]),
    );
    const second = await verified(await readUntil(followUp, () => false));
    expect(second.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
    expect(requests).toHaveLength(2);
    const sent = JSON.parse(requests[1] ?? "{}") as {
      messages: Record<string, unknown>[];
    };
    expect(sent.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
    expect(sent.messages[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [toolCall],
    });
    expect(sent.messages[3]).toMatchObject({
      role: "tool",
      tool_call_id: toolCall.id,
      content: "Le tableau des devis est ouvert.",
    });
    for (const absent of [
      "La personne veut l'offre la moins chère",
      '"type":"thinking"',
      "reasoning_content",
    ])
      expect(requests[1]).not.toContain(absent);
  });
});
