// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mistral en direct derrière `OPENAI_BASE_URL` : les blocs de raisonnement ne font plus échouer les tours (issue #52).
 *
 * `mistral-large-4-0` raisonne toujours et renvoie `content` en tableau de blocs (`thinking`, `text`), là où le client
 * compatible OpenAI de l'AI SDK n'accepte qu'une chaîne. Les réponses rejouées sont dans `fixtures/mistral-wire/` (une
 * ligne enregistrée en production, le reste reconstitué : voir son README).
 *
 * Quatre étages, du plus près du fil au plus près de la personne :
 * - la normalisation seule (`chat-completions-content.ts`), octet pour octet sur les flux d'OpenAI ;
 * - le client de l'AI SDK tel que le runtime CopilotKit le construit (`resolveModel`), sans puis avec la normalisation :
 *   sans, il échoue comme en production, ce qui prouve que les fichiers rejouent la panne ;
 * - un collègue IA intégré, construit et lancé comme le fait le serveur ;
 * - les appels directs (titre, résumé vocal, routeur), qui lisent la réponse eux-mêmes.
 *
 * Issue #109 : le raisonnement n'est plus jeté. La normalisation le met dans `reasoning_content`, l'enveloppe
 * `withChatReasoning` (`agents/chat-reasoning.ts`) en fait des parties `reasoning-*`, et le collègue IA intégré rend un
 * message `reasoning` avant sa réponse. Les blocs de la fin de ce fichier le tiennent, à chaque étage.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import type { AbstractAgent } from "@ag-ui/client";
import {
  type BuiltInAgentClassicConfig,
  resolveModel,
} from "@copilotkit/runtime/v2";
import {
  chunkReasoning,
  reasoningFromRawChunks,
  withChatReasoning,
} from "../src/agents/chat-reasoning";
import { searchesTools } from "../src/agents/tool-search";
import { createChannelTitler } from "../src/channels/titler";
import {
  chatCompletionNormalizer,
  chatContentText,
  installChatCompletionsNormalizer,
  isChatCompletionsCall,
  normalizeChatCompletionsStream,
  withChatCompletionsNormalized,
  withoutChatCompletionsNormalizer,
} from "../src/chat-completions-content";
import {
  builtInAgentConfiguration,
  chooseOpenAIApi,
  normalizeModelBaseUrls,
  type RuntimeModel,
  resolveRuntimeAgents,
} from "../src/copilot";
import { createModelCompleter } from "../src/routing/model";
import { createVoiceSummarizer } from "../src/voice/summary";
import {
  type OpenAICompatibleEndpoint,
  startOpenAICompatibleEndpoint,
} from "./support/openai-compatible-endpoint";

/** Le modèle d'un collègue IA intégré, typé comme le fait le toolkit (`copilotkit/step-messages.ts`). */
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

const MISTRAL = "mistral-large-4-0";
const ANSWER = "Bonjour, je réponds en français, à votre service.";
/** Le raisonnement entier de `large-raisonnement-texte.sse`, ses trois blocs `thinking` bout à bout. */
const LARGE_REASONING =
  "The user is testing whether I answer in French. Je réponds.";
const TITLE = "Règles des notes de frais";
/** Le chunk du log de production, tel quel. */
const PRODUCTION_CHUNK =
  '{"id":"f8f9…","object":"chat.completion.chunk","created":1796383553,"model":"mistral-large-4-0","choices":[{"index":0,"delta":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"The user is testing"}],"closed":true}]},"finish_reason":null}],"p":"abcde"}';

const fixture = (path: string) =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url));
const mistral = (name: string) => fixture(`mistral-wire/${name}`);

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
/**
 * Le `fetch` de ce fichier tel qu'il l'a trouvé, remis à la fin, et le `fetch` brut, sans normalisation, sur lequel
 * chaque test part : les fichiers de test partagent un processus, et un fichier passé avant celui-ci a pu construire
 * un collègue IA intégré, donc poser la normalisation.
 */
const foundFetch = globalThis.fetch;
const originalFetch = withoutChatCompletionsNormalizer(foundFetch);
let endpoint: OpenAICompatibleEndpoint | undefined;
let uninstall: (() => void) | undefined;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  globalThis.fetch = foundFetch;
});

afterEach(async () => {
  uninstall?.();
  uninstall = undefined;
  globalThis.fetch = originalFetch;
  for (const name of VARIABLES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await endpoint?.stop();
  endpoint = undefined;
});

/** Un point d'accès qui répond comme Mistral, et `OPENAI_BASE_URL` qui le désigne, comme au démarrage. */
function mistralEndpoint(
  options: { chatStream?: string; chatJson?: string },
  normalized: boolean,
) {
  endpoint = startOpenAICompatibleEndpoint(options);
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = endpoint.baseUrl;
  normalizeModelBaseUrls();
  if (normalized) uninstall = installChatCompletionsNormalizer();
  return endpoint;
}

function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size)
        controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
}

async function bytesOf(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Les chunks JSON d'un flux SSE, dans l'ordre. */
function chunksOf(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice("data: ".length)));
}

describe("les blocs de Mistral, ramenés à la forme d'OpenAI", () => {
  test("le texte d'un `content` : la chaîne, ou ses blocs `text` sans le raisonnement", () => {
    expect(chatContentText("Bonjour")).toBe("Bonjour");
    expect(
      chatContentText([
        { type: "thinking", thinking: [{ type: "text", text: "Je pense." }] },
        { type: "text", text: "Bon" },
        { type: "reference", reference_ids: [1] },
        { type: "text", text: "jour" },
      ]),
    ).toBe("Bonjour");
    expect(chatContentText([])).toBe("");
    expect(chatContentText(null)).toBeUndefined();
    expect(chatContentText(undefined)).toBeUndefined();
    expect(chatContentText({ type: "text", text: "x" })).toBeUndefined();
  });

  test("le chunk de production : `content` retiré, le raisonnement dans `reasoning_content`, le reste intact", () => {
    const chunk = JSON.parse(PRODUCTION_CHUNK);
    expect(chatCompletionNormalizer()(chunk)).toBe(true);
    // #109 : le raisonnement n'est plus jeté, il change de champ. Jamais dans `content`.
    expect(chunk).toEqual({
      id: "f8f9…",
      object: "chat.completion.chunk",
      created: 1796383553,
      model: MISTRAL,
      choices: [
        {
          index: 0,
          delta: { reasoning_content: "The user is testing" },
          finish_reason: null,
        },
      ],
      p: "abcde",
    });
  });

  test("le chunk de transition : le raisonnement qui se ferme et le premier texte", () => {
    const chunk = {
      choices: [
        {
          index: 0,
          delta: {
            content: [
              {
                type: "thinking",
                thinking: [{ type: "text", text: " Je réponds." }],
                closed: true,
              },
              { type: "text", text: "Bonjour, " },
            ],
          },
        },
      ],
    };
    expect(chatCompletionNormalizer()(chunk)).toBe(true);
    // Réécrit sur place : `content` n'a plus le type de départ.
    const delta: unknown = chunk.choices[0]?.delta;
    expect(delta).toEqual({
      content: "Bonjour, ",
      reasoning_content: " Je réponds.",
    });
  });

  test("un chunk d'OpenAI n'est pas touché", () => {
    const original = {
      id: "chatcmpl-1",
      choices: [
        {
          index: 0,
          delta: {
            content: "Bonjour",
            tool_calls: [
              {
                index: 0,
                id: "call_a",
                type: "function",
                function: { name: "a", arguments: "" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
      usage: null,
    };
    const chunk = structuredClone(original);
    expect(chatCompletionNormalizer()(chunk)).toBe(false);
    expect(chunk).toEqual(original);
  });

  test("une réponse entière : texte joint, raisonnement seul en null, appel d'outil complété", () => {
    const text = JSON.parse(
      mistral("large-raisonnement-texte.json").toString(),
    );
    expect(chatCompletionNormalizer()(text)).toBe(true);
    expect(text.choices[0].message.content).toBe(TITLE);
    // #109 : hors flux, le raisonnement reste retiré ; seul un flux le garde, dans `reasoning_content`.
    expect(text.choices[0].message).not.toHaveProperty("reasoning_content");

    const tool = JSON.parse(
      mistral("large-raisonnement-outil.json").toString(),
    );
    expect(chatCompletionNormalizer()(tool)).toBe(true);
    expect(tool.choices[0].message.content).toBeNull();
    expect(tool.choices[0].message.tool_calls).toEqual([
      {
        id: "Xk9mPq2Lr",
        type: "function",
        function: { name: "computer_snapshot", arguments: "{}" },
      },
    ]);
  });

  test("un nouvel appel sur le `index` d'un appel complet prend le suivant, et ses suites le suivent", () => {
    const normalize = chatCompletionNormalizer();
    const first = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { id: "a", index: 0, function: { name: "x", arguments: "{}" } },
              { id: "b", index: 0, function: { name: "y", arguments: "{" } },
            ],
          },
        },
      ],
    };
    expect(normalize(first)).toBe(true);
    expect(
      first.choices[0]?.delta.tool_calls.map((call) => call.index),
    ).toEqual([0, 1]);
    // Une suite sans `id`, sous l'index reçu : elle va au dernier appel ouvert à cet index.
    const next = {
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] },
        },
      ],
    };
    expect(normalize(next)).toBe(true);
    expect(next.choices[0]?.delta.tool_calls[0]?.index).toBe(1);
    // Le même `id` revient : même index.
    const again = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ id: "a", index: 0, function: { arguments: "" } }],
          },
        },
      ],
    };
    expect(normalize(again)).toBe(false);
  });

  test("un appel sans `index` en reçoit un, et une suite sans rien va au dernier appel", () => {
    const normalize = chatCompletionNormalizer();
    const opened: {
      choices: {
        index: number;
        delta: { tool_calls: Record<string, unknown>[] };
      }[];
    } = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { id: "a", function: { name: "x", arguments: { q: 1 } } },
              { id: "b", function: { name: "y", arguments: "{}" } },
            ],
          },
        },
      ],
    };
    expect(normalize(opened)).toBe(true);
    expect(opened.choices[0]?.delta.tool_calls).toEqual([
      { id: "a", index: 0, function: { name: "x", arguments: '{"q":1}' } },
      { id: "b", index: 1, function: { name: "y", arguments: "{}" } },
    ]);
    const rest: typeof opened = {
      choices: [{ index: 0, delta: { tool_calls: [{ function: {} }] } }],
    };
    expect(normalize(rest)).toBe(true);
    expect(rest.choices[0]?.delta.tool_calls[0]?.index).toBe(1);
  });

  test("des appels parallèles d'OpenAI, numérotés 0 et 1 avec leurs suites, ne sont pas renumérotés", () => {
    const normalize = chatCompletionNormalizer();
    const chunks = [
      [{ index: 0, id: "call_a", function: { name: "a", arguments: "" } }],
      [{ index: 0, function: { arguments: "{}" } }],
      [{ index: 1, id: "call_b", function: { name: "b", arguments: "" } }],
      [{ index: 1, function: { arguments: "{}" } }],
    ].map((tool_calls) => ({ choices: [{ index: 0, delta: { tool_calls } }] }));
    const before = structuredClone(chunks);
    expect(chunks.map((chunk) => normalize(chunk))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(chunks).toEqual(before);
  });
});

describe("un flux SSE, réécrit au fil de l'eau", () => {
  test.each(["openai-wire/chat-stream.sse", "mistral-wire/small-texte.sse"])(
    "%s passe octet pour octet, même coupé à chaque octet",
    async (path) => {
      const original = new Uint8Array(fixture(path));
      expect(
        await bytesOf(normalizeChatCompletionsStream(chunked(original, 1))),
      ).toEqual(original);
      expect(
        await bytesOf(
          normalizeChatCompletionsStream(chunked(original, original.length)),
        ),
      ).toEqual(original);
    },
  );

  test("le flux de Mistral Large : plus aucun tableau, le texte entier, `[DONE]` et `usage` gardés", async () => {
    const original = new Uint8Array(mistral("large-raisonnement-texte.sse"));
    const whole = new TextDecoder().decode(
      await bytesOf(
        normalizeChatCompletionsStream(chunked(original, original.length)),
      ),
    );
    // Coupé à chaque octet, accents et « … » compris, le résultat est le même.
    const split = new TextDecoder().decode(
      await bytesOf(normalizeChatCompletionsStream(chunked(original, 1))),
    );
    expect(split).toBe(whole);
    const chunks = chunksOf(whole);
    expect(chunks).toHaveLength(8);
    const deltas = chunks.map(
      (chunk) =>
        (chunk.choices as { delta: { content?: unknown } }[])[0]?.delta,
    );
    expect(deltas.every((delta) => !Array.isArray(delta?.content))).toBe(true);
    expect(deltas.map((delta) => delta?.content ?? "").join("")).toBe(ANSWER);
    // #109 : tout le raisonnement, dans `reasoning_content` et nulle part ailleurs.
    expect(
      deltas
        .map(
          (delta) =>
            (delta as { reasoning_content?: string } | undefined)
              ?.reasoning_content ?? "",
        )
        .join(""),
    ).toBe(LARGE_REASONING);
    expect(whole).not.toContain('"type":"thinking"');
    expect(chunks.at(-1)?.usage).toMatchObject({ prompt_tokens: 1203 });
    expect(whole.trimEnd().endsWith("data: [DONE]")).toBe(true);
    // Les lignes qu'il n'y avait pas lieu de réécrire sont restées telles quelles.
    const before = new TextDecoder().decode(original).split("\n");
    const after = whole.split("\n");
    expect(after).toHaveLength(before.length);
    // Le premier chunk (rôle, `content` vide) et une réponse en chaîne (« je réponds »).
    for (const line of [0, 8]) {
      expect(before[line]).toStartWith("data: {");
      expect(after[line]).toBe(before[line]);
    }
  });
});

describe("quelles requêtes sont normalisées", () => {
  const environment = { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" };

  test.each([
    ["https://api.eu.mistral.ai/v1/chat/completions", "POST", true],
    ["https://api.eu.mistral.ai/v1/chat/completions", "post", true],
    ["https://api.eu.mistral.ai/v1/chat/completions", "GET", false],
    ["https://api.eu.mistral.ai/v1/responses", "POST", false],
    ["https://api.eu.mistral.ai/v1/models", "POST", false],
    ["https://api.mistral.ai/v1/chat/completions", "POST", false],
    ["https://api.x.ai/v1/chat/completions", "POST", false],
    ["https://api.eu.mistral.ai/v10/chat/completions", "POST", false],
  ] as const)("%s en %s : %p", (url, method, expected) => {
    expect(isChatCompletionsCall(url, method, environment)).toBe(expected);
  });

  test("sans OPENAI_BASE_URL (OpenAI lui-même), aucune", () => {
    expect(
      isChatCompletionsCall(
        "https://api.openai.com/v1/chat/completions",
        "POST",
        {},
      ),
    ).toBe(false);
  });

  test("une adresse sans `/v1` couvre aussi l'appel où le routeur l'ajoute", () => {
    const gateway = { OPENAI_BASE_URL: "https://gateway.internal/" };
    expect(
      isChatCompletionsCall(
        "https://gateway.internal/chat/completions",
        "POST",
        gateway,
      ),
    ).toBe(true);
    expect(
      isChatCompletionsCall(
        "https://gateway.internal/v1/chat/completions",
        "POST",
        gateway,
      ),
    ).toBe(true);
  });

  test("une erreur HTTP et une autre adresse passent telles quelles", async () => {
    const refused = new Response('{"object":"error"}', {
      status: 422,
      headers: { "content-type": "application/json" },
    });
    const elsewhere = new Response(mistral("large-raisonnement-texte.json"), {
      headers: { "content-type": "application/json" },
    });
    const answers = [refused, elsewhere];
    const wrapped = withChatCompletionsNormalized(
      (async () => answers.shift() as Response) as unknown as typeof fetch,
      { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
    );
    expect(
      await wrapped("https://api.eu.mistral.ai/v1/chat/completions", {
        method: "POST",
      }),
    ).toBe(refused);
    expect(
      await wrapped("https://ailleurs.example/v1/chat/completions", {
        method: "POST",
      }),
    ).toBe(elsewhere);
    // Un faux `fetch` de test qui rend autre chose qu'une `Response` : rendu tel quel.
    const plain = { ok: true, body: "pas une Response" };
    const lenient = withChatCompletionsNormalized(
      (async () => plain) as unknown as typeof fetch,
      { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
    );
    expect(
      await lenient("https://api.eu.mistral.ai/v1/chat/completions", {
        method: "POST",
      }),
    ).toBe(plain as unknown as Response);
  });

  test('hors flux, un schéma d\'outil qui contient `"stream": true` ne fait pas lire le JSON en flux', async () => {
    const wrapped = withChatCompletionsNormalized(
      (async () =>
        new Response(mistral("large-raisonnement-texte.json"), {
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
      { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
    );
    const tools = [
      {
        type: "function",
        function: {
          name: "lire",
          parameters: {
            type: "object",
            properties: {
              options: { type: "object", default: { stream: true } },
            },
          },
        },
      },
    ];
    const response = await wrapped(
      "https://api.eu.mistral.ai/v1/chat/completions",
      {
        method: "POST",
        body: JSON.stringify({ model: MISTRAL, messages: [], tools }),
      },
    );
    const body = (await response.json()) as {
      choices: { message: { content: unknown } }[];
    };
    expect(body.choices[0]?.message.content).toBe(TITLE);
  });

  test("posée deux fois, la normalisation ne s'empile pas, et se retire", () => {
    const before = globalThis.fetch;
    uninstall = installChatCompletionsNormalizer({});
    const once = globalThis.fetch;
    expect(once).not.toBe(before);
    const second = installChatCompletionsNormalizer({});
    expect(globalThis.fetch).toBe(once);
    second();
    expect(globalThis.fetch).toBe(once);
    uninstall();
    uninstall = undefined;
    expect(globalThis.fetch).toBe(before);
  });
});

/** Le modèle comme le runtime CopilotKit le résout pour un collègue IA intégré : Chat Completions, hors d'OpenAI. */
function runtimeModel() {
  const model = resolveModel(`openai/${MISTRAL}`, "cle-d-essai");
  if (typeof model === "string") throw new Error("resolveModel a rendu un nom");
  return model as Model;
}

async function streamed(model: Model) {
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "Bonjour" }] }],
  });
  const parts: Part[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

const textOf = (parts: Part[]) =>
  parts
    .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
    .join("");

describe("le client de l'AI SDK, comme le runtime le construit", () => {
  test("sans la normalisation, le flux de Mistral Large échoue comme en production", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      false,
    );
    const parts = await streamed(runtimeModel());
    const failure = parts.find((part) => part.type === "error");
    expect(String(failure?.type === "error" ? failure.error : "")).toContain(
      "Type validation failed",
    );
    expect(endpoint?.requests).toEqual([
      { api: "chat", model: MISTRAL, tools: [] },
    ]);
  });

  test("raisonnement puis texte : la réponse seule, et l'usage du dernier chunk", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      true,
    );
    const parts = await streamed(runtimeModel());
    expect(parts.some((part) => part.type === "error")).toBe(false);
    expect(parts.some((part) => part.type.startsWith("reasoning"))).toBe(false);
    expect(textOf(parts)).toBe(ANSWER);
    const finish = parts.find((part) => part.type === "finish");
    expect(finish).toMatchObject({
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 1203 }, outputTokens: { total: 87 } },
    });
  });

  test("raisonnement puis appel d'outil", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-outil.sse" },
      true,
    );
    const parts = await streamed(runtimeModel());
    expect(parts.some((part) => part.type === "error")).toBe(false);
    expect(parts.filter((part) => part.type === "tool-call")).toEqual([
      expect.objectContaining({
        toolCallId: "Xk9mPq2Lr",
        toolName: "computer_snapshot",
        input: "{}",
      }),
    ]);
    expect(textOf(parts)).toBe("");
    expect(parts.find((part) => part.type === "finish")).toMatchObject({
      finishReason: { unified: "tool-calls" },
    });
  });

  test("deux appels parallèles sur le même index : les deux arrivent", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-outils-paralleles.sse" },
      true,
    );
    const parts = await streamed(runtimeModel());
    expect(
      parts.flatMap((part) =>
        part.type === "tool-call" ? [[part.toolName, part.input]] : [],
      ),
    ).toEqual([
      ["computer_snapshot", "{}"],
      ["computer_tabs", '{"actives":true}'],
    ]);
  });

  test("texte seul, en blocs", async () => {
    mistralEndpoint({ chatStream: "mistral-wire/texte-seul-blocs.sse" }, true);
    const parts = await streamed(runtimeModel());
    expect(parts.some((part) => part.type === "error")).toBe(false);
    expect(textOf(parts)).toBe("Réponse en blocs, sans raisonnement.");
  });

  test.each([false, true])(
    "`content` en chaîne (Mistral Small) : la même réponse, normalisation posée ou non (%p)",
    async (normalized) => {
      mistralEndpoint(
        { chatStream: "mistral-wire/small-texte.sse" },
        normalized,
      );
      const parts = await streamed(runtimeModel());
      expect(parts.some((part) => part.type === "error")).toBe(false);
      expect(textOf(parts)).toBe("Réponse en chaîne.");
    },
  );

  test("hors flux : raisonnement puis texte, puis raisonnement puis appel d'outil", async () => {
    const prompt = [
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: "Bonjour" }],
      },
    ];
    mistralEndpoint(
      { chatJson: "mistral-wire/large-raisonnement-texte.json" },
      true,
    );
    const text = await runtimeModel().doGenerate({ prompt });
    expect(text.content).toEqual([{ type: "text", text: TITLE }]);
    await endpoint?.stop();
    uninstall?.();

    mistralEndpoint(
      { chatJson: "mistral-wire/large-raisonnement-outil.json" },
      true,
    );
    const tool = await runtimeModel().doGenerate({ prompt });
    expect(tool.content).toEqual([
      expect.objectContaining({
        type: "tool-call",
        toolCallId: "Xk9mPq2Lr",
        toolName: "computer_snapshot",
        input: "{}",
      }),
    ]);
  });
});

/** Un flux SSE écrit ici, chunk par chunk, avec sa fin `[DONE]`. */
const sse = (...chunks: unknown[]) =>
  `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;

/** Un chunk qui ne porte que des appels d'outil. */
const toolChunk = (tool_calls: unknown[], finish: string | null = null) => ({
  id: "chatcmpl-passerelle",
  object: "chat.completion.chunk",
  created: 1796384000,
  model: "modele-passerelle",
  choices: [{ index: 0, delta: { tool_calls }, finish_reason: finish }],
});

/** Le modèle du runtime sur un `fetch` qui répond `body`, avec ou sans la normalisation. */
async function answeredWith(
  body: string,
  normalized: boolean,
  contentType = "text/event-stream",
) {
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = "https://passerelle.test/v1";
  globalThis.fetch = (async () =>
    new Response(body, {
      headers: { "content-type": contentType },
    })) as unknown as typeof fetch;
  if (normalized) uninstall = installChatCompletionsNormalizer();
  const parts = await streamed(runtimeModel());
  return {
    errors: parts.filter((part) => part.type === "error"),
    text: textOf(parts),
    calls: parts.flatMap((part): string[][] =>
      part.type === "tool-call"
        ? [[part.toolCallId, part.toolName, part.input]]
        : [],
    ),
  };
}

describe("des appels d'outil que le SDK lit déjà bien ne changent pas", () => {
  const cases: [string, string, string[][]][] = [
    [
      "OpenAI : deux appels parallèles, 0 puis 1, chacun avec ses suites",
      sse(
        toolChunk([
          {
            index: 0,
            id: "call_a",
            type: "function",
            function: { name: "a", arguments: "" },
          },
        ]),
        toolChunk([{ index: 0, function: { arguments: '{"q":' } }]),
        toolChunk([{ index: 0, function: { arguments: "1}" } }]),
        toolChunk([
          {
            index: 1,
            id: "call_b",
            type: "function",
            function: { name: "b", arguments: "" },
          },
        ]),
        toolChunk([{ index: 1, function: { arguments: "{}" } }], "tool_calls"),
      ),
      [
        ["call_a", "a", '{"q":1}'],
        ["call_b", "b", "{}"],
      ],
    ],
    [
      "une passerelle qui renvoie un `id` neuf à chaque suite",
      sse(
        toolChunk([
          { index: 0, id: "x1", function: { name: "f", arguments: '{"a":' } },
        ]),
        toolChunk(
          [{ index: 0, id: "x2", function: { arguments: "1}" } }],
          "tool_calls",
        ),
      ),
      [["x1", "f", '{"a":1}']],
    ],
    [
      "une passerelle qui répète le nom et un `id` neuf sur une suite",
      sse(
        toolChunk([
          { index: 0, id: "x1", function: { name: "f", arguments: '{"a":' } },
        ]),
        toolChunk(
          [{ index: 0, id: "x2", function: { name: "f", arguments: "1}" } }],
          "tool_calls",
        ),
      ),
      [["x1", "f", '{"a":1}']],
    ],
    [
      "le même `id` sur deux index : deux appels",
      sse(
        toolChunk([
          { index: 0, id: "a", function: { name: "f", arguments: "{}" } },
        ]),
        toolChunk(
          [{ index: 1, id: "a", function: { name: "g", arguments: "{}" } }],
          "tool_calls",
        ),
      ),
      [
        ["a", "f", "{}"],
        ["a", "g", "{}"],
      ],
    ],
    [
      "le même `id` sur deux index, répété à chaque suite : chacun garde ses `arguments`",
      sse(
        toolChunk([
          { index: 0, id: "dup", function: { name: "envoyer", arguments: "" } },
        ]),
        toolChunk([
          {
            index: 1,
            id: "dup",
            function: { name: "supprimer", arguments: "" },
          },
        ]),
        toolChunk([
          { index: 0, id: "dup", function: { arguments: '{"a":"x"}' } },
        ]),
        toolChunk(
          [{ index: 1, id: "dup", function: { arguments: "{}" } }],
          "tool_calls",
        ),
      ),
      [
        ["dup", "envoyer", '{"a":"x"}'],
        ["dup", "supprimer", "{}"],
      ],
    ],
    [
      "une passerelle qui répète le nom avec un `id` neuf, jusqu'à une suite vide",
      sse(
        toolChunk([
          { index: 0, id: "x1", function: { name: "f", arguments: '{"a":' } },
        ]),
        toolChunk([
          { index: 0, id: "x2", function: { name: "f", arguments: "1}" } },
        ]),
        toolChunk(
          [{ index: 0, id: "x3", function: { name: "f", arguments: "" } }],
          "tool_calls",
        ),
      ),
      [["x1", "f", '{"a":1}']],
    ],
    [
      "un appel complet d'un coup, puis une suite blanche qui répète le nom avec un `id` neuf",
      sse(
        toolChunk([
          { index: 0, id: "x1", function: { name: "f", arguments: '{"a":1}' } },
        ]),
        toolChunk(
          [{ index: 0, id: "x2", function: { name: "f", arguments: " " } }],
          "tool_calls",
        ),
      ),
      // Le SDK met l'espace bout à bout, avec ou sans la normalisation : un seul appel.
      [["x1", "f", '{"a":1} ']],
    ],
  ];

  for (const [name, body, calls] of cases)
    test.each([false, true])(
      `${name} (normalisation posée : %p)`,
      async (normalized) => {
        const answer = await answeredWith(body, normalized);
        expect(answer.errors).toEqual([]);
        expect(answer.calls).toEqual(calls);
      },
    );

  test("Mistral : deux appels complets sur le même index, que le SDK seul aurait collés en un", async () => {
    const body = sse(
      toolChunk([
        { index: 0, id: "a", function: { name: "f", arguments: "{}" } },
        { index: 0, id: "b", function: { name: "g", arguments: '{"x":1}' } },
      ]),
    );
    expect((await answeredWith(body, false)).calls).toEqual([
      ["a", "f", '{}{"x":1}'],
    ]);
    globalThis.fetch = originalFetch;
    uninstall?.();
    expect((await answeredWith(body, true)).calls).toEqual([
      ["a", "f", "{}"],
      ["b", "g", '{"x":1}'],
    ]);
  });

  test("après deux appels de Mistral sur le même index, un index neuf ouvre un troisième appel", async () => {
    const body = sse(
      toolChunk([
        { index: 0, id: "a", function: { name: "f", arguments: "{}" } },
        { index: 0, id: "b", function: { name: "g", arguments: '{"x":1}' } },
      ]),
      // L'index 1 n'a encore jamais été reçu, mais la renumérotation l'a donné à « b ».
      toolChunk([
        { index: 1, id: "c", function: { name: "g", arguments: "" } },
      ]),
      toolChunk([{ index: 1, function: { arguments: "{}" } }], "tool_calls"),
    );
    const answer = await answeredWith(body, true);
    expect(answer.errors).toEqual([]);
    expect(answer.calls).toEqual([
      ["a", "f", "{}"],
      ["b", "g", '{"x":1}'],
      ["c", "g", "{}"],
    ]);
  });

  test("Mistral Small : du texte en chaîne, puis un appel d'outil, normalisation posée ou non", async () => {
    const body = mistral("small-texte-puis-outil.sse").toString();
    for (const normalized of [false, true]) {
      globalThis.fetch = originalFetch;
      uninstall?.();
      const answer = await answeredWith(body, normalized);
      expect(answer.errors).toEqual([]);
      expect(answer.text).toBe("Je regarde la page.");
      expect(answer.calls).toEqual([["Pq7rS9tU1", "computer_snapshot", "{}"]]);
    }
  });

  test("un flux demandé mais étiqueté JSON est lu en flux", async () => {
    const answer = await answeredWith(
      mistral("large-raisonnement-texte.sse").toString(),
      true,
      "application/json",
    );
    expect(answer.errors).toEqual([]);
    expect(answer.text).toBe(ANSWER);
  });
});

describe("les fins de ligne du flux", () => {
  const lf = mistral("large-raisonnement-texte.sse").toString();

  test.each([
    ["\r\n", "CRLF"],
    ["\r", "CR seul"],
  ])(
    "%j (%s) : mêmes chunks qu'en LF, fins de ligne gardées",
    async (ending) => {
      const normalizedOf = async (text: string, size: number) =>
        new TextDecoder().decode(
          await bytesOf(
            normalizeChatCompletionsStream(
              chunked(new TextEncoder().encode(text), size),
            ),
          ),
        );
      const expected = await normalizedOf(lf, lf.length);
      const other = lf.replaceAll("\n", ending);
      for (const size of [1, 7, other.length]) {
        const out = await normalizedOf(other, size);
        expect(out).toBe(expected.replaceAll("\n", ending));
      }
    },
  );

  test("une longue ligne reçue en petits paquets ressort comme reçue d'un bloc", async () => {
    const long = sse({
      id: "long",
      object: "chat.completion.chunk",
      created: 1796384000,
      model: MISTRAL,
      choices: [
        {
          index: 0,
          delta: {
            content: [
              {
                type: "thinking",
                thinking: [{ type: "text", text: "réfléchir ".repeat(30_000) }],
              },
              { type: "text", text: "Fin." },
            ],
          },
          finish_reason: null,
        },
      ],
    }).replaceAll("\n", "\r\n");
    const bytes = new TextEncoder().encode(long);
    const whole = new TextDecoder().decode(
      await bytesOf(
        normalizeChatCompletionsStream(chunked(bytes, bytes.length)),
      ),
    );
    const small = new TextDecoder().decode(
      await bytesOf(normalizeChatCompletionsStream(chunked(bytes, 1000))),
    );
    expect(small).toBe(whole);
    // #109 : le raisonnement est gardé, dans son champ, jamais dans le texte.
    expect(chunksOf(whole.replaceAll("\r\n", "\n"))[0]?.choices).toEqual([
      {
        index: 0,
        delta: {
          content: "Fin.",
          reasoning_content: "réfléchir ".repeat(30_000),
        },
        finish_reason: null,
      },
    ]);
    expect(whole.endsWith("data: [DONE]\r\n\r\n")).toBe(true);
  });

  test("une ligne finie par un CR seul sort sans attendre la fin du flux", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const reader = normalizeChatCompletionsStream(
      new ReadableStream<Uint8Array>({
        start(controller) {
          source = controller;
        },
      }),
    ).getReader();
    source.enqueue(new TextEncoder().encode(`data: ${PRODUCTION_CHUNK}\r\r`));
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toStartWith(
      'data: {"id":"f8f9…"',
    );
    expect(new TextDecoder().decode(first.value)).not.toContain("thinking");
    source.close();
    await reader.cancel();
  });
});

/** Un tour d'un collègue IA intégré, construit et lancé comme le fait le serveur, avec un outil offert. */
async function oneTurn(chatStream: string) {
  // Aucune pose explicite : construire un collègue IA intégré la pose (`builtInAgentConfiguration`).
  mistralEndpoint({ chatStream }, false);
  process.env.BOT_MODEL = MISTRAL;
  const model: RuntimeModel = {
    provider: "openai",
    defaultModel: MISTRAL,
    pinned: true,
  };
  chooseOpenAIApi(model);
  const agents = await resolveRuntimeAgents(
    async () => [
      {
        id: "general-assistant",
        name: "Assistant général",
        type: "built_in" as const,
        systemPrompt: "Sois utile.",
      },
    ],
    model,
    async () => "cle-d-essai",
  );
  const agent = agents["general-assistant"]?.clone();
  if (!agent) throw new Error("aucun Assistant général");
  return askAgain(
    agent,
    "tour-mistral",
    "Sur quelle page est ton navigateur ?",
  );
}

/** Un message de la personne de plus, et le tour qu'il lance, sur le même collègue IA. */
async function askAgain(agent: AbstractAgent, id: string, content: string) {
  agent.addMessage({ id, role: "user", content });
  let failure: string | undefined;
  const events: string[] = [];
  await agent
    .runAgent(
      {
        tools: [
          {
            name: "computer_snapshot",
            description: "Lire la page ouverte dans le navigateur.",
            parameters: { type: "object", properties: {} },
          },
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
      },
      {
        onEvent: ({ event }) => {
          events.push(event.type);
        },
      },
    )
    .catch((error: unknown) => {
      failure = error instanceof Error ? error.message : String(error);
    });
  const last = agent.messages.at(-1);
  return {
    agent,
    requests: endpoint?.requests,
    conversations: endpoint?.conversations,
    messages: agent.messages,
    events,
    last,
    answer: last?.role === "assistant" ? last.content : undefined,
    failure,
  };
}

describe("un collègue IA intégré sur Mistral en direct", () => {
  test("le construire pose la normalisation, une fois", async () => {
    expect(globalThis.fetch).toBe(originalFetch);
    await oneTurn("mistral-wire/small-texte.sse");
    const installed = globalThis.fetch;
    expect(installed).not.toBe(originalFetch);
    await oneTurn("mistral-wire/small-texte.sse");
    expect(globalThis.fetch).toBe(installed);
  });

  test("raisonnement puis texte : la personne lit la réponse, pas le raisonnement", async () => {
    const turn = await oneTurn("mistral-wire/large-raisonnement-texte.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.requests).toEqual([
      {
        api: "chat",
        model: MISTRAL,
        tools: expect.arrayContaining(["computer_snapshot"]),
      },
    ]);
    expect(turn.answer).toBe(ANSWER);
  });

  test("raisonnement puis appel d'outil : l'appel arrive à l'application", async () => {
    const turn = await oneTurn("mistral-wire/large-raisonnement-outil.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.last).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          id: "Xk9mPq2Lr",
          function: { name: "computer_snapshot", arguments: "{}" },
        },
      ],
    });
  });

  test("Mistral Small : du texte en chaîne, puis un appel d'outil", async () => {
    const turn = await oneTurn("mistral-wire/small-texte-puis-outil.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.last).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          id: "Pq7rS9tU1",
          function: { name: "computer_snapshot", arguments: "{}" },
        },
      ],
    });
  });
});

describe("les appels directs lisent `content` en blocs", () => {
  /** Un `fetch` injecté qui répond la réponse hors flux de Mistral, sans la normalisation globale. */
  const answering = (name: string) =>
    (async () =>
      new Response(mistral(name), {
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

  test("le titre d'une conversation", async () => {
    const title = await createChannelTitler({
      model: MISTRAL,
      resolveApiKey: async () => "cle-d-essai",
      environment: { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
      fetchImpl: answering("large-raisonnement-texte.json"),
    })("Demandé : quelles notes de frais sont remboursées ?");
    expect(title).toBe(TITLE);
  });

  test("le titre, quand la réponse n'a que du raisonnement : pas de titre plutôt qu'un raisonnement", async () => {
    const title = await createChannelTitler({
      model: MISTRAL,
      resolveApiKey: async () => "cle-d-essai",
      environment: { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
      fetchImpl: answering("large-raisonnement-outil.json"),
    })("Demandé : quelles notes de frais sont remboursées ?");
    expect(title).toBeNull();
  });

  test("le résumé d'une conversation vocale", async () => {
    const summary = await createVoiceSummarizer({
      model: { provider: "openai", defaultModel: MISTRAL },
      environment: { OPENAI_BASE_URL: "https://api.eu.mistral.ai/v1" },
      resolveApiKey: async () => "cle-d-essai",
      fetchImpl: answering("large-raisonnement-texte.json"),
    })([{ id: "tour-1", role: "user", text: "Les notes de frais." }]);
    expect(summary).toBe(TITLE);
  });

  test.each([false, true])(
    "le routeur, la relecture des actions et le choix des outils (normalisation posée : %p)",
    async (normalized) => {
      mistralEndpoint(
        { chatJson: "mistral-wire/large-raisonnement-texte.json" },
        normalized,
      );
      const complete = createModelCompleter({
        model: { provider: "openai", defaultModel: MISTRAL },
        resolveApiKey: async () => "cle-d-essai",
      });
      expect(await complete("Quel collègue ?")).toBe(TITLE);
      expect(endpoint?.requests).toEqual([
        { api: "chat", model: MISTRAL, tools: [] },
      ]);
    },
  );
});

/*
 * Issue #109 : le raisonnement de Mistral affiché, des chunks jusqu'aux messages du collègue IA.
 */

/** Le raisonnement entier de `large-raisonnement-outil.sse`. */
const LARGE_TOOL_REASONING =
  "La personne demande la page ouverte. Je lis la page d'abord.";
/** Le raisonnement entier de `glm-raisonnement-outil.sse`. */
const GLM_REASONING =
  "La personne veut l'offre la moins chère. Je compare les trois devis, donc j'ouvre d'abord le tableau.";

/** Le texte du raisonnement d'un flux de parties. */
const reasoningOf = (parts: Part[]) =>
  parts
    .flatMap((part) => (part.type === "reasoning-delta" ? [part.delta] : []))
    .join("");

/** Les types des parties, dans l'ordre, une seule fois par suite : l'enchaînement à lire. */
const shapeOf = (parts: Part[]) =>
  parts
    .map((part) => part.type)
    .filter((type, index, all) => type !== all[index - 1]);

/** Un chunk de Chat Completions tel que le client le rend avec `includeRawChunks`. */
const rawChunk = (delta: Record<string, unknown>): Part => ({
  type: "raw",
  rawValue: { choices: [{ index: 0, delta }] },
});

const FINISH: Part = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: {
      total: 1,
      noCache: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: 1, text: undefined, reasoning: undefined },
  },
};

/** `parts` passées par la transformation, avec des identifiants lisibles. */
async function piped(parts: Part[], keepRaw = false) {
  let made = 0;
  const stream = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  }).pipeThrough(
    reasoningFromRawChunks(keepRaw, () => `raisonnement-${++made}`),
  );
  const out: Part[] = [];
  for await (const part of stream) out.push(part);
  return out;
}

describe("le raisonnement lu dans les chunks bruts (#109)", () => {
  test("`reasoning_content` du premier choix, et rien d'autre", () => {
    expect(
      chunkReasoning({
        choices: [{ index: 0, delta: { reasoning_content: "Je pense." } }],
      }),
    ).toBe("Je pense.");
    expect(
      chunkReasoning({ choices: [{ index: 0, delta: { content: "Texte" } }] }),
    ).toBe("");
    expect(
      chunkReasoning({
        choices: [{ index: 0, delta: { reasoning_content: null } }],
      }),
    ).toBe("");
    expect(chunkReasoning({ error: { message: "x" } })).toBe("");
    expect(chunkReasoning(undefined)).toBe("");
    expect(chunkReasoning("data")).toBe("");
  });

  test("une suite : une ouverture, ses morceaux, une fermeture avant le texte, sans chunk brut", async () => {
    const out = await piped([
      { type: "stream-start", warnings: [] },
      // Mistral ouvre par un `content` vide : un `text-start` et un `text-delta` vide, avant tout.
      rawChunk({ role: "assistant", content: "" }),
      { type: "response-metadata", id: "f8f9" },
      { type: "text-start", id: "0" },
      { type: "text-delta", id: "0", delta: "" },
      rawChunk({ reasoning_content: "Je " }),
      rawChunk({ reasoning_content: "pense" }),
      rawChunk({ reasoning_content: "." }),
      rawChunk({ reasoning_content: " Fini.", content: "Bon" }),
      { type: "text-delta", id: "0", delta: "Bon" },
      rawChunk({ content: "jour" }),
      { type: "text-delta", id: "0", delta: "jour" },
      { type: "text-end", id: "0" },
      FINISH,
    ]);
    expect(out.some((part) => part.type === "raw")).toBe(false);
    expect(shapeOf(out)).toEqual([
      "stream-start",
      "response-metadata",
      "text-start",
      "text-delta",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-delta",
      "text-end",
      "finish",
    ]);
    expect(out.filter((part) => part.type === "reasoning-start")).toEqual([
      { type: "reasoning-start", id: "raisonnement-1" },
    ]);
    expect(
      out
        .filter((part) => part.type.startsWith("reasoning"))
        .map((part) => ("id" in part ? part.id : undefined)),
    ).toEqual(Array(6).fill("raisonnement-1"));
    expect(reasoningOf(out)).toBe("Je pense. Fini.");
  });

  test("ni `response-metadata`, ni un chunk sans raisonnement, ni un texte vide ne coupent une suite", async () => {
    const out = await piped([
      rawChunk({ reasoning_content: "Un" }),
      { type: "response-metadata", modelId: MISTRAL },
      rawChunk({}),
      { type: "text-delta", id: "0", delta: "" },
      rawChunk({ reasoning_content: " deux" }),
      FINISH,
    ]);
    expect(shapeOf(out)).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "response-metadata",
      "text-delta",
      "reasoning-delta",
      "reasoning-end",
      "finish",
    ]);
  });

  test("deux suites séparées par un appel d'outil : deux identifiants", async () => {
    const out = await piped([
      rawChunk({ reasoning_content: "Je lis la page." }),
      {
        type: "tool-input-start",
        id: "appel-1",
        toolName: "computer_snapshot",
      },
      { type: "tool-input-end", id: "appel-1" },
      rawChunk({ reasoning_content: "Puis je réponds." }),
      { type: "text-start", id: "0" },
      { type: "text-delta", id: "0", delta: "Voilà." },
      FINISH,
    ]);
    expect(shapeOf(out)).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "tool-input-start",
      "tool-input-end",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "finish",
    ]);
    expect(
      out.flatMap((part) => (part.type === "reasoning-start" ? [part.id] : [])),
    ).toEqual(["raisonnement-1", "raisonnement-2"]);
  });

  test("un flux qui s'arrête en plein raisonnement le ferme quand même", async () => {
    const out = await piped([rawChunk({ reasoning_content: "Je pen" })]);
    expect(shapeOf(out)).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
    ]);
  });

  test("les chunks bruts passent si l'appelant les avait demandés, avant ce qu'on en tire", async () => {
    const chunk = rawChunk({ reasoning_content: "Je pense." });
    const out = await piped([chunk, FINISH], true);
    expect(out.map((part) => part.type)).toEqual([
      "raw",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "finish",
    ]);
    expect(out[0]).toBe(chunk);
  });

  test("un identifiant neuf à chaque suite, d'un flux à l'autre", async () => {
    const ids = new Set<string>();
    for (let round = 0; round < 3; round += 1) {
      const stream = new ReadableStream<Part>({
        start(controller) {
          controller.enqueue(rawChunk({ reasoning_content: "Je pense." }));
          controller.close();
        },
      }).pipeThrough(reasoningFromRawChunks(false));
      for await (const part of stream)
        if (part.type === "reasoning-start") ids.add(part.id);
    }
    expect(ids.size).toBe(3);
    // Le runtime remplace `reasoning-0` et les nombres ; tout autre identifiant devient celui du message.
    for (const id of ids) expect(id).not.toMatch(/^(\d+|reasoning-0)$/);
  });
});

describe("le client de l'AI SDK, enveloppé, sur Mistral en direct (#109)", () => {
  test("sans l'enveloppe, le client ne lit pas `reasoning_content` : c'est elle qui le fait", async () => {
    // Le jour où `@ai-sdk/openai` lira ce champ de lui-même, ce test échoue : l'enveloppe doublerait le raisonnement.
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      true,
    );
    const parts = await streamed(runtimeModel());
    expect(parts.some((part) => part.type.startsWith("reasoning"))).toBe(false);
  });

  test("Large, raisonnement puis texte : le raisonnement entier d'abord, la réponse inchangée", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      true,
    );
    const parts = await streamed(withChatReasoning(runtimeModel()));
    expect(parts.some((part) => part.type === "error")).toBe(false);
    expect(parts.some((part) => part.type === "raw")).toBe(false);
    expect(reasoningOf(parts)).toBe(LARGE_REASONING);
    expect(textOf(parts)).toBe(ANSWER);
    // Le mutant « bloc thinking qui fuit dans la réponse » : aucun mot du raisonnement dans le texte.
    expect(textOf(parts)).not.toContain("testing");
    /*
     * Le raisonnement en tête, avant même `stream-start` : entendu au niveau du `fetch`, il est rendu
     * avant que le client ait rendu son flux, qu'il retient jusqu'au premier texte (#109, essai réel du
     * 2026-12-06 ; `raisonnement-en-flux.test.ts`). Il se ferme au `text-start` du `content` vide qui
     * ouvre le flux de Mistral, quand le client rend la main.
     */
    expect(
      shapeOf(parts.filter((part) => part.type !== "text-delta" || part.delta)),
    ).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "stream-start",
      "response-metadata",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "finish",
    ]);
    expect(parts.find((part) => part.type === "finish")).toMatchObject({
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 1203 }, outputTokens: { total: 87 } },
    });
  });

  test("Large, raisonnement et appel d'outil dans le même chunk : le raisonnement se ferme avant l'appel", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-outil.sse" },
      true,
    );
    const bare = await streamed(runtimeModel());
    const parts = await streamed(withChatReasoning(runtimeModel()));
    expect(reasoningOf(parts)).toBe(LARGE_TOOL_REASONING);
    const end = parts.findIndex((part) => part.type === "reasoning-end");
    const call = parts.findIndex((part) => part.type === "tool-input-start");
    expect(end).toBeGreaterThan(-1);
    expect(end).toBeLessThan(call);
    // Les appels d'outil ne changent pas.
    const calls = (list: Part[]) =>
      list.filter((part) => part.type.startsWith("tool-"));
    expect(calls(parts)).toEqual(calls(bare));
    expect(textOf(parts)).toBe("");
  });

  test("GLM 5.4, raisonnement puis appel d'outil en morceaux : le même appel, le raisonnement en plus", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/glm-raisonnement-outil.sse" },
      true,
    );
    const bare = await streamed(runtimeModel());
    const parts = await streamed(withChatReasoning(runtimeModel()));
    expect(parts.some((part) => part.type === "error")).toBe(false);
    expect(reasoningOf(parts)).toBe(GLM_REASONING);
    expect(
      parts.filter((part) => part.type === "reasoning-start"),
    ).toHaveLength(1);
    expect(parts.filter((part) => part.type === "tool-call")).toEqual([
      expect.objectContaining({
        toolCallId: "call_7f3a1c9e",
        toolName: "computer_navigate",
        input: '{"url":"https://devis.exemple.fr/tableau"}',
      }),
    ]);
    const calls = (list: Part[]) =>
      list.filter((part) => part.type.startsWith("tool-"));
    expect(calls(parts)).toEqual(calls(bare));
    expect(textOf(parts)).toBe("");
    expect(parts.find((part) => part.type === "finish")).toMatchObject({
      finishReason: { unified: "tool-calls" },
    });
  });

  test("Mistral Small, sans raisonnement : rien de plus", async () => {
    mistralEndpoint({ chatStream: "mistral-wire/small-texte.sse" }, true);
    const bare = await streamed(runtimeModel());
    const parts = await streamed(withChatReasoning(runtimeModel()));
    expect(parts.some((part) => part.type.startsWith("reasoning"))).toBe(false);
    expect(textOf(parts)).toBe("Réponse en chaîne.");
    const strip = (list: Part[]) =>
      list.filter(
        (part) => part.type !== "response-metadata" && part.type !== "finish",
      );
    expect(strip(parts)).toEqual(strip(bare));
  });

  test("hors flux, rien ne change", async () => {
    mistralEndpoint(
      { chatJson: "mistral-wire/large-raisonnement-texte.json" },
      true,
    );
    const result = await withChatReasoning(runtimeModel()).doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "Bonjour" }] }],
    });
    expect(result.content.some((part) => part.type === "reasoning")).toBe(
      false,
    );
  });
});

describe("le modèle d'un collègue IA intégré, sur Chat Completions ou non (#109)", () => {
  const agent = {
    id: "general-assistant",
    name: "Assistant général",
    type: "built_in" as const,
    systemPrompt: "Sois utile.",
  };
  const configured = (waiting: ReadonlySet<string> = new Set()) =>
    builtInAgentConfiguration(
      agent,
      { provider: "openai", defaultModel: MISTRAL },
      "cle-d-essai",
      [],
      undefined,
      [],
      undefined,
      undefined,
      waiting,
      new Date("2026-12-06T09:00:00Z"),
    );
  const modelOf = (configuration: ReturnType<typeof configured>) =>
    "model" in configuration ? configuration.model : undefined;

  test("sur Mistral en direct, le modèle est enveloppé et rend le raisonnement", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      true,
    );
    const model = modelOf(configured());
    expect(typeof model).toBe("object");
    const parts = await streamed(model as Model);
    expect(reasoningOf(parts)).toBe(LARGE_REASONING);
    expect(textOf(parts)).toBe(ANSWER);
  });

  test("avec des outils en attente, la recherche d'outils reste au-dessus, et le raisonnement passe", async () => {
    mistralEndpoint(
      { chatStream: "mistral-wire/large-raisonnement-texte.sse" },
      true,
    );
    const model = modelOf(configured(new Set(["outil_en_attente"])));
    // `searchesTools` reconnaît l'enveloppe du dessus : celle du raisonnement est dessous.
    expect(searchesTools(model)).toBe(true);
    const parts = await streamed(model as Model);
    expect(reasoningOf(parts)).toBe(LARGE_REASONING);
  });

  test("sur OpenAI (Responses), ou sans OPENAI_BASE_URL, le modèle reste le nom que le runtime résout", () => {
    for (const name of VARIABLES) delete process.env[name];
    expect(modelOf(configured())).toBe(`openai/${MISTRAL}`);
    process.env.OPENAI_BASE_URL = "https://passerelle.test/v1";
    process.env.COPILOTKIT_OPENAI_API = "responses";
    expect(modelOf(configured())).toBe(`openai/${MISTRAL}`);
  });

  test("une valeur de COPILOTKIT_OPENAI_API inconnue ne fait pas échouer la construction", () => {
    for (const name of VARIABLES) delete process.env[name];
    process.env.OPENAI_BASE_URL = "https://passerelle.test/v1";
    process.env.COPILOTKIT_OPENAI_API = "les-deux";
    expect(modelOf(configured())).toBe(`openai/${MISTRAL}`);
  });
});

describe("un collègue IA intégré rend le raisonnement de Mistral en message (#109)", () => {
  test("Large : un message de raisonnement, entier, avant la réponse inchangée", async () => {
    const turn = await oneTurn("mistral-wire/large-raisonnement-texte.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.answer).toBe(ANSWER);
    const roles = turn.messages.map((message) => message.role);
    expect(roles).toEqual(["user", "reasoning", "assistant"]);
    expect(turn.messages[1]).toMatchObject({
      role: "reasoning",
      content: LARGE_REASONING,
    });
    // Les événements AG-UI dans l'ordre que le client vérifie : ouverture, contenu, fermeture, puis le texte.
    const reasoningEvents = turn.events.filter((type) =>
      type.startsWith("REASONING"),
    );
    expect([...new Set(reasoningEvents)]).toEqual([
      "REASONING_START",
      "REASONING_MESSAGE_START",
      "REASONING_MESSAGE_CONTENT",
      "REASONING_MESSAGE_END",
      "REASONING_END",
    ]);
    expect(
      reasoningEvents.filter((type) => type === "REASONING_START"),
    ).toHaveLength(1);
    expect(turn.events.lastIndexOf("REASONING_END")).toBeLessThan(
      turn.events.indexOf("TEXT_MESSAGE_CHUNK") === -1
        ? turn.events.indexOf("TEXT_MESSAGE_START")
        : Math.min(
            ...["TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_START"]
              .map((type) => turn.events.indexOf(type))
              .filter((at) => at >= 0),
          ),
    );
  });

  test("GLM 5.4 : le raisonnement, puis l'appel d'outil entier, comme sans raisonnement", async () => {
    const turn = await oneTurn("mistral-wire/glm-raisonnement-outil.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.messages.map((message) => message.role)).toEqual([
      "user",
      "reasoning",
      "assistant",
    ]);
    expect(turn.messages[1]).toMatchObject({ content: GLM_REASONING });
    expect(turn.last).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          id: "call_7f3a1c9e",
          function: {
            name: "computer_navigate",
            arguments: '{"url":"https://devis.exemple.fr/tableau"}',
          },
        },
      ],
    });
  });

  test("au tour suivant, le raisonnement n'est pas renvoyé au modèle, et deux tours font deux messages", async () => {
    const first = await oneTurn("mistral-wire/large-raisonnement-texte.sse");
    const second = await askAgain(
      first.agent,
      "tour-mistral-2",
      "Et en anglais ?",
    );
    expect(second.failure).toBeUndefined();
    expect(second.messages.map((message) => message.role)).toEqual([
      "user",
      "reasoning",
      "assistant",
      "user",
      "reasoning",
      "assistant",
    ]);
    const reasoningIds = second.messages
      .filter((message) => message.role === "reasoning")
      .map((message) => message.id);
    expect(new Set(reasoningIds).size).toBe(2);
    const conversation = second.conversations?.at(-1) as {
      role: string;
      content: unknown;
    }[];
    expect(conversation.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(conversation[2]?.content).toBe(ANSWER);
    expect(JSON.stringify(conversation)).not.toContain("The user is testing");
  });

  test("Mistral Small, sans raisonnement : aucun message de raisonnement", async () => {
    const turn = await oneTurn("mistral-wire/small-texte-puis-outil.sse");
    expect(turn.failure).toBeUndefined();
    expect(turn.messages.some((message) => message.role === "reasoning")).toBe(
      false,
    );
  });
});
