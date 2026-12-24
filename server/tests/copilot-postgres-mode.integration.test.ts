// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * Le runtime monté en mode `THREAD_STORE=postgres` : SSE, runner durable, aucune variable
 * Intelligence. Le Bot est un serveur AG-UI factice qui répond une phrase par message reçu.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const runners: PostgresAgentRunner[] = [];
let bot: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  bot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      const last = input.messages.at(-1);
      const said = last && typeof last.content === "string" ? last.content : "";
      const messageId = randomUUID();
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        {
          type: "TEXT_MESSAGE_CONTENT",
          messageId,
          delta: `Reçu : ${said}`,
        },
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

/*
 * Escouade (#903) : un seul runner à la fois, comme un serveur. Le magasin des conversations est
 * commun au processus, et chaque runner monté y écrit tous les tours : celui d'un test d'avant
 * écrivait aussi la conversation du suivant. Quand l'une des deux écritures trouvait l'autre déjà en
 * base, elle retirait la conversation de la mémoire, et `listThreads` rendait une liste vide.
 */
afterEach(async () => {
  for (const runner of runners.splice(0)) {
    await runner.flush();
    runner.dispose();
  }
});

afterAll(async () => {
  bot.stop(true);
  await database.$client.close?.();
});

/** L'environnement de test sans aucune variable Intelligence ni clé CopilotKit. */
function postgresEnvironment() {
  const environment = testEnvironment();
  for (const name of Object.keys(environment)) {
    if (name.includes("INTELLIGENCE") || name.startsWith("COPILOTKIT")) {
      delete environment[name];
    }
  }
  return environment;
}

async function mount(
  person: { id: string; name: string },
  /** Des variables de plus, écrites par l'exploitant. */
  ajouts: Record<string, string> = {},
) {
  const runner = await PostgresAgentRunner.create({ database });
  runners.push(runner);
  const config = loadConfig({ ...postgresEnvironment(), ...ajouts });
  expect(config.runtime.mode).toBe("postgres");
  const row = registeredAgentFromRow({
    id: "echo",
    name: "Écho",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${bot.port}/` },
    title: "Répète.",
    roleDescription: "Répète.",
  });
  if (!row) throw new Error("le Bot n'a pas été lu");
  const runtime = mountCopilotRuntime(
    config,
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
  /** Ce que le navigateur renvoie en SSE : toute la conversation avant ce message. */
  prior: unknown[] = [],
) {
  const runId = `run-${randomUUID()}`;
  const response = await handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/echo/run", {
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
  return { response, body: await response.text(), runId };
}

describe("runtime en mode THREAD_STORE=postgres", () => {
  test("une conversation passe en SSE et survit au redémarrage du runner, pour son seul propriétaire", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Camille" };
    const threadId = `t-${randomUUID()}`;
    const first = await mount(person);

    const { response, body } = await say(
      first.runtime.handler,
      threadId,
      "Bonjour",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(body).toContain("Reçu : Bonjour");
    await first.runner.flush();

    // Redémarrage : le store du processus est vidé, la base reste.
    first.runner.dispose();
    ɵGLOBAL_STORE.clear({ ownerId: person.id });
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();

    const second = await mount(person);
    const history = await second.runtime.history({
      threadId,
      actorId: person.id,
    });
    expect(JSON.stringify(history)).toContain("Reçu : Bonjour");
    expect(
      await second.runtime.history({ threadId, actorId: "quelqu-un" }),
    ).toEqual([]);

    // La conversation continue sur l'historique relu.
    const again = await say(
      second.runtime.handler,
      threadId,
      "Encore",
      history,
    );
    expect(again.body).toContain("Reçu : Encore");
    await second.runner.flush();
    const after = await second.runtime.history({
      threadId,
      actorId: person.id,
    });
    expect(JSON.stringify(after)).toContain("Reçu : Bonjour");
    expect(JSON.stringify(after)).toContain("Reçu : Encore");
  }, 20_000);

  test("un tour lancé par le serveur prend le verrou, tourne pour la personne et bloque un run concurrent", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Dominique" };
    const threadId = `t-${randomUUID()}`;
    const { runner, runtime } = await mount(person);

    const runId = `run-${randomUUID()}`;
    const held = await runtime.threadLock.acquire({
      threadId,
      runId,
      userId: person.id,
      agentId: "echo",
    });
    expect(held).toEqual({ runId });

    // Le navigateur ne passe pas devant un tour qui détient le verrou.
    const blocked = await say(runtime.handler, threadId, "Je double");
    expect(blocked.body).not.toContain("Reçu : Je double");

    const agent = await runtime.agentFor({
      actor: { id: person.id, role: "user" } as never,
      botId: "echo",
    });
    if (!agent) throw new Error("le Bot n'est pas disponible");
    const message = {
      id: `m-${runId}`,
      role: "user" as const,
      content: "Relais",
    };
    agent.messages = [message];
    agent.threadId = threadId;
    const events: { type: string }[] = [];
    await new Promise<void>((resolve, reject) => {
      runtime
        .serverRunner()
        .run({
          threadId,
          agent,
          input: {
            threadId,
            runId,
            messages: [message],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
        })
        .subscribe({
          next: (event) => events.push(event as { type: string }),
          error: reject,
          complete: resolve,
        });
    });
    await runtime.threadLock.release({ threadId, runId });
    await runner.flush();

    expect(events.map((event) => event.type)).toContain("RUN_FINISHED");
    expect(ɵGLOBAL_STORE.ownerOf(threadId)).toBe(person.id);
    expect(
      runner
        .listThreads({ ownerId: person.id } as never)
        .map((thread) => thread.id),
    ).toContain(threadId);
    const history = await runtime.history({ threadId, actorId: person.id });
    expect(JSON.stringify(history)).toContain("Reçu : Relais");

    // Verrou rendu : la personne peut reprendre la conversation.
    const next = await say(runtime.handler, threadId, "À moi");
    expect(next.body).toContain("Reçu : À moi");
  }, 20_000);

  test("une routine (tour headless) tourne sur le runner local, avec l'historique de la personne", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Alix" };
    const threadId = `t-${randomUUID()}`;
    const { runner, runtime } = await mount(person);
    await say(runtime.handler, threadId, "Premier message");
    await runner.flush();

    const platform = createLocalThreadPlatform(runner);
    const runTurn = createTurnRunner({
      intelligence: platform,
      runner: serverRunnerView(runner),
      admission: async ({ signal }) => signal ?? new AbortController().signal,
      buildAgentFor: async ({ ownerUserId, agentId }) => {
        const agent = await runtime.agentFor({
          actor: { id: ownerUserId, role: "user" } as never,
          botId: agentId,
        });
        if (!agent) throw new Error("le Bot n'est pas disponible");
        return agent;
      },
    });
    const result = await runTurn({
      ownerUserId: person.id,
      routineId: "routine-test",
      agentId: "echo",
      threadId,
      instruction: "Rapport du matin",
    });
    await runner.flush();

    expect(result.replyText).toContain("Rapport du matin");
    expect(runner.locks.blocks(threadId, "nimporte")).toBe(false);
    expect(ɵGLOBAL_STORE.ownerOf(threadId)).toBe(person.id);
    const history = JSON.stringify(
      (await platform.getThreadMessages({ threadId, userId: person.id }))
        .messages,
    );
    expect(history).toContain("Reçu : Premier message");
    expect(history).toContain("Rapport du matin");
  }, 20_000);

  test("/info annonce SSE au navigateur, sans aucune adresse de passerelle Intelligence", async () => {
    const person = { id: `u-${randomUUID()}`, name: "Sacha" };
    const { runtime } = await mount(person);
    const response = await runtime.handler.fetch(
      new Request("http://127.0.0.1/api/copilotkit/info"),
    );
    expect(response.status).toBe(200);
    const info = (await response.json()) as {
      mode?: string;
      intelligence?: unknown;
    };
    // Le SDK du navigateur (@copilotkit/core) choisit son transport sur ce champ : `sse`, il
    // parle au runtime sur /api/copilotkit et n'ouvre aucune socket vers une passerelle.
    expect(info.mode).toBe("sse");
    expect(info.intelligence).toBeUndefined();
    expect(JSON.stringify(info)).not.toContain("ws://");
    expect(JSON.stringify(info)).not.toContain("wss://");
  });

  /*
   * Escouade (#490) : le SDK du navigateur dessine les interfaces écrites en HTML dès que /info
   * annonce `openGenerativeUIEnabled`, quel que soit le réglage que lui passe l'application. Le
   * runtime ne l'annonce qu'avec leur propre interrupteur, et jamais avec celui des interfaces A2UI
   * seul.
   */
  test.each([
    ["par défaut", {}, false],
    [
      "avec les interfaces A2UI seules",
      { OPENBOT_GENERATIVE_UI: "true" },
      false,
    ],
    [
      "avec les interfaces en HTML sans les interfaces A2UI",
      { OPENBOT_GENERATIVE_UI: "false", OPENBOT_GENERATIVE_UI_HTML: "true" },
      false,
    ],
    [
      "avec les deux interrupteurs",
      { OPENBOT_GENERATIVE_UI: "true", OPENBOT_GENERATIVE_UI_HTML: "true" },
      true,
    ],
  ] as const)(
    "/info annonce les interfaces écrites en HTML %s : %p (#490)",
    async (_cas, ajouts, annoncees) => {
      const person = { id: `u-${randomUUID()}`, name: "Sacha" };
      const { runtime } = await mount(person, ajouts);
      const response = await runtime.handler.fetch(
        new Request("http://127.0.0.1/api/copilotkit/info"),
      );
      expect(response.status).toBe(200);
      const info = (await response.json()) as {
        openGenerativeUIEnabled?: unknown;
      };
      expect(info.openGenerativeUIEnabled === true).toBe(annoncees);
    },
  );
});
