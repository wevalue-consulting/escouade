// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BaseEvent,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { from, lastValueFrom, toArray } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#109) : un raisonnement, une fois le tour fini, dans la conversation enregistrée.
 *
 * Le collègue IA intégré rend le raisonnement de Mistral en événements AG-UI `REASONING_*`
 * (`mistral-thinking.test.ts` le tient, du fil jusqu'à ces événements). Ce fichier tient la suite :
 * le runner durable (`PostgresAgentRunner`) les range en message `reasoning`, la conversation relue
 * après un redémarrage le garde à sa place, et un tour suivant qui renvoie l'historique ne le perd
 * pas. Le collègue est un serveur AG-UI factice qui émet exactement ces événements : la forme du
 * runtime, sans dépendre d'un modèle.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const runners: PostgresAgentRunner[] = [];
let bot: ReturnType<typeof Bun.serve>;

const REASONING = "La personne veut l'offre la moins chère. Je compare.";

beforeAll(() => {
  bot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      const last = input.messages.at(-1);
      const said = last && typeof last.content === "string" ? last.content : "";
      const reasoningId = randomUUID();
      const messageId = randomUUID();
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "REASONING_START", messageId: reasoningId },
        {
          type: "REASONING_MESSAGE_START",
          messageId: reasoningId,
          role: "reasoning",
        },
        {
          type: "REASONING_MESSAGE_CONTENT",
          messageId: reasoningId,
          delta: "La personne veut l'offre la moins chère.",
        },
        {
          type: "REASONING_MESSAGE_CONTENT",
          messageId: reasoningId,
          delta: " Je compare.",
        },
        { type: "REASONING_MESSAGE_END", messageId: reasoningId },
        { type: "REASONING_END", messageId: reasoningId },
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: `Reçu : ${said}` },
        { type: "TEXT_MESSAGE_END", messageId },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
});

afterAll(async () => {
  bot.stop(true);
  for (const runner of runners.splice(0)) runner.dispose();
  await database.$client.close?.();
});

function postgresEnvironment() {
  const environment = testEnvironment();
  for (const name of Object.keys(environment)) {
    if (name.includes("INTELLIGENCE") || name.startsWith("COPILOTKIT")) {
      delete environment[name];
    }
  }
  return environment;
}

async function mount(person: { id: string; name: string }) {
  const runner = await PostgresAgentRunner.create({ database });
  runners.push(runner);
  const row = registeredAgentFromRow({
    id: "penseur",
    name: "Penseur",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${bot.port}/` },
    title: "Raisonne, puis répond.",
    roleDescription: "Raisonne, puis répond.",
  });
  if (!row) throw new Error("le Bot n'a pas été lu");
  const runtime = mountCopilotRuntime(
    loadConfig(postgresEnvironment()),
    createActorAgentResolver({
      model: { provider: "openai", defaultModel: "unused" },
      loadAgents: async () => [row],
      resolveModelApiKey: async () => null,
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
    { runner },
  );
  return { runner, runtime };
}

async function say(
  handler: { fetch: (request: Request) => Promise<Response> | Response },
  threadId: string,
  text: string,
  prior: unknown[] = [],
) {
  const runId = `run-${randomUUID()}`;
  const response = await handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/penseur/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId,
        state: {},
        messages: [
          ...(prior as RunAgentInput["messages"]),
          { id: `m-${runId}`, role: "user", content: text },
        ],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  return { response, body: await response.text() };
}

type Stored = { id: string; role: string; content?: unknown };

/**
 * La reprise du flux, que l'app lance en ouvrant une conversation (`join-thread.ts`) : les événements
 * enregistrés, compactés, rejoués. Passés par `verifyEvents`, la vérification que le client AG-UI du
 * navigateur applique : un contenu de raisonnement hors de son message ouvert y fait échouer la reprise.
 */
async function connect(
  handler: { fetch: (request: Request) => Promise<Response> | Response },
  threadId: string,
) {
  const response = await handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/penseur/connect", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId: `run-${randomUUID()}`,
        state: {},
        messages: [],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(response.status).toBe(200);
  const events = (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice("data: ".length)) as BaseEvent);
  const verified = await lastValueFrom(
    from(events).pipe(verifyEvents(false), toArray()),
  );
  return verified as (BaseEvent & {
    messageId?: string;
    delta?: string;
    messages?: Stored[];
  })[];
}

/** Le raisonnement que la reprise rend : par ses morceaux, ou dans un instantané des messages. */
function replayedReasoning(events: Awaited<ReturnType<typeof connect>>) {
  const pieces = events
    .filter((event) => event.type === "REASONING_MESSAGE_CONTENT")
    .map((event) => event.delta ?? "")
    .join("");
  const snapshot = events
    .flatMap((event) =>
      event.type === "MESSAGES_SNAPSHOT" ? (event.messages ?? []) : [],
    )
    .filter((message) => message.role === "reasoning")
    .map((message) => String(message.content))
    .join("");
  return pieces || snapshot;
}

describe("le raisonnement dans une conversation enregistrée (#109)", () => {
  test("rangé en message `reasoning` avant la réponse, gardé après un redémarrage et au tour suivant", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Camille" };
    const threadId = `t-${randomUUID()}`;
    const first = await mount(person);

    const { response, body } = await say(
      first.runtime.handler,
      threadId,
      "Quel devis ?",
    );
    expect(response.status).toBe(200);
    expect(body).toContain("REASONING_MESSAGE_CONTENT");
    await first.runner.flush();

    // Rouverte pendant que le serveur l'a en mémoire : la reprise passe la vérification du client.
    expect(
      replayedReasoning(await connect(first.runtime.handler, threadId)),
    ).toBe(REASONING);

    // Redémarrage : le store du processus est vidé, la base reste.
    first.runner.dispose();
    ɵGLOBAL_STORE.clear({ ownerId: person.id });

    const second = await mount(person);
    const history = (await second.runtime.history({
      threadId,
      actorId: person.id,
    })) as Stored[];
    expect(history.map((message) => message.role)).toEqual([
      "user",
      "reasoning",
      "assistant",
    ]);
    expect(history[1]?.content).toBe(REASONING);
    expect(history[2]?.content).toBe("Reçu : Quel devis ?");

    // Rouverte après le redémarrage, relue en base : la reprise passe aussi.
    expect(
      replayedReasoning(await connect(second.runtime.handler, threadId)),
    ).toBe(REASONING);

    // Le tour suivant renvoie l'historique relu, raisonnement compris : rien ne se perd.
    const again = await say(
      second.runtime.handler,
      threadId,
      "Et B ?",
      history,
    );
    expect(again.response.status).toBe(200);
    await second.runner.flush();
    const after = (await second.runtime.history({
      threadId,
      actorId: person.id,
    })) as Stored[];
    expect(after.map((message) => message.role)).toEqual([
      "user",
      "reasoning",
      "assistant",
      "user",
      "reasoning",
      "assistant",
    ]);
    expect(after[1]?.id).toBe(history[1]?.id);
    expect(after[4]?.content).toBe(REASONING);
    expect(new Set(after.map((message) => message.id)).size).toBe(6);
  }, 20_000);
});
