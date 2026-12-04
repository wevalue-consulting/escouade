import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import type { LambdaSendOptions } from "@copilotkit/shared";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { createProductTelemetry } from "../src/telemetry/product";
import { testEnvironment } from "./support/environment";
import { runnerSansBase, sseEvents } from "./support/runner-local";

/**
 * Only work somebody asked for is counted as an OpenBot run.
 *
 * The CopilotKit runtime used to name a new conversation itself: it built the conversation's Bot again
 * and ran it on a title prompt. That run went through the same agent, so the product middleware saw
 * it, and it was counted as a run with an unknown trigger and no root task, once per new
 * conversation. Depuis le retrait d'Intelligence (#9), le runtime tourne en SSE sur le runner
 * durable d'Escouade, où il ne nomme jamais une conversation : ce nommage n'existait que sur le
 * chemin d'Intelligence. Le premier message d'une conversation neuve est donc l'exécution de la
 * personne, et rien d'autre.
 *
 * Driven through the real path: the handler `mountCopilotRuntime` returns, a Bot built from a stored
 * row. Le runtime tourne sur le runner durable (`PostgresAgentRunner`, sans base ici) et renvoie les
 * événements du run en SSE ; le point d'accès du Bot tient lieu de son modèle.
 *
 * The Bot is a harness this deployment runs, holding its token: the kind of remote Bot the runtime
 * used to name a conversation on (runtime-own-runs.test.ts).
 */

const MANAGED_AGENT_TOKEN = "deployment-token";
const managedAgentToken = process.env.MANAGED_AGENT_TOKEN;

const sent: LambdaSendOptions[] = [];
const seen: { forwardedProps: unknown }[] = [];

let endpoint: ReturnType<typeof Bun.serve>;
const runner = runnerSansBase();

// The runtime's own telemetry goes nowhere from a test. OpenBot's is given its own env below.
const runtimeTelemetry = process.env.COPILOTKIT_TELEMETRY_DISABLED;

beforeAll(() => {
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
  process.env.MANAGED_AGENT_TOKEN = MANAGED_AGENT_TOKEN;
  endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      seen.push({ forwardedProps: input.forwardedProps });
      const reply = '{"title":"Standup notes"}';
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "TEXT_MESSAGE_START", messageId: "reply", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "reply", delta: reply },
        { type: "TEXT_MESSAGE_END", messageId: "reply" },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
});

afterAll(() => {
  endpoint.stop(true);
  runner.dispose();
  if (runtimeTelemetry === undefined)
    delete process.env.COPILOTKIT_TELEMETRY_DISABLED;
  else process.env.COPILOTKIT_TELEMETRY_DISABLED = runtimeTelemetry;
  if (managedAgentToken === undefined) delete process.env.MANAGED_AGENT_TOKEN;
  else process.env.MANAGED_AGENT_TOKEN = managedAgentToken;
});

/*
 * Fork souverain (lot 1) : l'export de la télémétrie produit est coupé. Le comportement du runtime
 * reste vérifié (seule l'exécution de la personne atteint le Bot), et plus aucune exécution n'est
 * comptée, même avec OPENBOT_PRODUCT_TELEMETRY=1, qui allumait l'export en amont.
 */
test("le premier message d'une conversation neuve est la seule exécution, et rien n'en sort", async () => {
  const productTelemetry = await createProductTelemetry({
    privacyKey: "synthetic-privacy-key",
    deploymentId: "dep_fixture_01",
    env: { OPENBOT_PRODUCT_TELEMETRY: "1", NODE_ENV: "test" },
    send: async (event) => {
      sent.push(event);
    },
  });
  const bot = registeredAgentFromRow({
    id: "standup",
    name: "Standup",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${endpoint.port}/ag-ui` },
    title: "Standup Bot",
    roleDescription: "Write the standup.",
  });
  if (bot?.type !== "remote_ag_ui") throw new Error("the Bot did not parse");
  // What `runtime-agents.ts` attaches to an endpoint this deployment runs.
  bot.headers = { "x-openbot-agent-token": MANAGED_AGENT_TOKEN };
  const person = { id: "colleague", name: "Colleague" };
  const runtime = mountCopilotRuntime(
    loadConfig(testEnvironment()),
    createActorAgentResolver({
      productTelemetry,
      model: { provider: "openai", defaultModel: "unused" },
      loadAgents: async () => [bot],
      resolveModelApiKey: async () => null,
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
    { productTelemetry, runner },
  );

  const response = await runtime.handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/standup/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: "thread-new",
        runId: "run-person",
        state: {},
        messages: [
          { id: "ask-1", role: "user", content: "Write the standup." },
        ],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(response.status).toBe(200);
  // Le corps se ferme à la fin du run : la personne a eu sa réponse jusqu'au bout.
  const events = await sseEvents(response);
  expect(events.map((event) => event.type)).toContain("RUN_FINISHED");
  // Long enough for a title run, had the runtime started one as the thread was made.
  await Bun.sleep(300);
  await productTelemetry.flush();

  // Only the person's run reached the Bot: the runtime no longer names the conversation itself.
  expect(seen).toHaveLength(1);
  // Le Bot ne reçoit aucun contexte de télémétrie, et aucun événement ne quitte le déploiement.
  expect(seen[0]?.forwardedProps).not.toHaveProperty("openbotTelemetry");
  expect(sent).toEqual([]);
});
