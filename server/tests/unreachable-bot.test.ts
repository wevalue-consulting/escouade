import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { isUnreachable } from "../src/agents/unreachable";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { testEnvironment } from "./support/environment";
import { runnerSansBase, sseEvents } from "./support/runner-local";

/**
 * A Bot whose address answers nothing, as the person reading the conversation is told.
 *
 * Seen on OpenBot Desktop: the personal starter was left pointing at a harness that had stopped, and
 * every message ended in red with "ECONNREFUSED: Unable to connect. Is the computer able to access
 * the url?". The run here goes through the real runtime and the fetch index.ts builds, to an address
 * where nothing listens, and the RUN_ERROR the runtime streams back is what both surfaces draw.
 */

/** A loopback port nothing listens on: bound, read and released. */
let closedPort: number;
const runner = runnerSansBase();

beforeAll(() => {
  const released = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  closedPort = released.port as number;
  released.stop(true);
});

afterAll(() => {
  runner.dispose();
});

test("a Bot that can't be reached is named in words, without the socket error", async () => {
  const config = loadConfig(testEnvironment());
  const bot = registeredAgentFromRow({
    id: "picked-harness",
    name: "Personal Assistant F5",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${closedPort}/` },
    title: "Everyday life.",
    roleDescription: "Answer.",
  });
  if (!bot) throw new Error("the Bot did not parse");
  const person = { id: "person", name: "Person" };
  const runtime = mountCopilotRuntime(
    config,
    createActorAgentResolver({
      model: { provider: "openai", defaultModel: "unused" },
      loadAgents: async () => [bot],
      resolveModelApiKey: async () => null,
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => person,
    async () => ({ id: person.id, role: "user" }),
    { runner },
  );
  const runId = `run-${crypto.randomUUID()}`;
  const response = await runtime.handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/picked-harness/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: `thread-${runId}`,
        runId,
        state: {},
        messages: [{ id: `ask-${runId}`, role: "user", content: "Hello?" }],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(response.status).toBe(200);
  const events = await sseEvents(response);
  // The response carries this run's events only; a RUN_ERROR carries no runId.
  const failure = () => events.find((event) => event.type === "RUN_ERROR");
  if (!failure()) {
    throw new Error(
      `the run never failed: ${JSON.stringify(events.map(({ type, message }) => ({ type, message })))}`,
    );
  }
  expect(failure()?.message).toBe(
    "Couldn't reach Personal Assistant F5. Check that it's running and that its address on its Setup page is right, then try again.",
  );
}, 15_000);

test("only a failure to connect is put in words; a stop and a Bot's own refusal are not", async () => {
  const refused = await fetch(`http://127.0.0.1:${closedPort}/`).catch(
    (error: unknown) => error,
  );
  expect(isUnreachable(refused)).toBe(true);
  // Node's fetch keeps the socket's code on the cause.
  expect(
    isUnreachable(
      new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }),
    ),
  ).toBe(true);
  const controller = new AbortController();
  controller.abort();
  const stopped = await fetch(`http://127.0.0.1:${closedPort}/`, {
    signal: controller.signal,
  }).catch((error: unknown) => error);
  expect(isUnreachable(stopped)).toBe(false);
  expect(isUnreachable(new Error("HTTP 500: Internal Server Error"))).toBe(
    false,
  );
});
