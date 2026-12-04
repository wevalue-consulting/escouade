import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAgentInput } from "@ag-ui/client";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createStallGuard } from "../src/channels/stall-guard";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, type RegisteredAgent } from "../src/copilot";
import { testEnvironment } from "./support/environment";
import { runnerSansBase, sseEvents } from "./support/runner-local";

/**
 * A Bot that runs three shell commands in a row, each one a follow-up run.
 *
 * Found on a fresh Helm install: General Assistant ran two of three commands and stopped, with no
 * third command and no answer. A Bot's computer tools run in the browser, so every command ends the
 * run, and the browser starts the next run with the result at once. The platform releases a run's
 * lock a moment after the run finishes, so the follow-up asked for the lock while the run before it
 * still held it, got Intelligence's retryable 409 THREAD_LOCK_FAILED, the runtime answered the
 * browser 409, and the browser gave up (AgentThreadLockedError). The base client never waited on it
 * either; the run before just usually let go in time.
 *
 * What must hold: every follow-up runs, and no run leaves the conversation locked behind it.
 *
 * Escouade : ni plateforme ni verrou distant. Le navigateur lit la réponse SSE d'un run jusqu'à sa
 * fin, puis lance aussitôt le suivant ; le runner durable doit alors tenir la conversation pour
 * libre : plus de run en cours dans le store du runtime, aucun verrou de `ThreadLocks`. Un seul
 * runtime, car le verrou local vaut pour le processus et le déploiement visé n'a qu'un réplica
 * (`runtime/local-thread-platform.ts`).
 *
 * Réel : le runtime tel que copilot.ts le monte, sa route de run, le Bot intégré et le runner
 * durable (ici sans base). Simulé : le modèle (`@copilotkit/aimock`).
 */

const person = { id: "dev-local-user", name: "Dev" };
const BOT = "general-assistant";
const COMMANDS = ["uname -a", "whoami", "df -h"];
const FINAL = "All three ran: Linux, pwuser, and the disk is 40% full.";

const realFetch = globalThis.fetch;
const llm = new LLMock({ host: "127.0.0.1", port: 0 });
let relay: ReturnType<typeof Bun.serve>;
const guard = createStallGuard({ stallMs: 0 });
let environmentBefore: Record<string, string | undefined> = {};
/** Le runner durable du runtime, sans base. */
const runner = runnerSansBase();

const shell = {
  name: "run_shell",
  description: "Run one shell command on the computer and return its output.",
  parameters: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
  },
};

function toolResults(request: ChatCompletionRequest): number {
  return request.messages.filter((message) => message.role === "tool").length;
}

beforeAll(async () => {
  llm.on({ predicate: () => true }, async (request) => {
    const done = toolResults(request);
    return done < COMMANDS.length
      ? {
          toolCalls: [
            {
              name: shell.name,
              arguments: JSON.stringify({ command: COMMANDS[done] }),
            },
          ],
        }
      : { content: FINAL };
  });
  const model = await llm.start();
  // Ends each response a moment after its last byte, as a real provider's connection does.
  relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const answer = await realFetch(
        new URL(`${url.pathname}${url.search}`, model),
        {
          method: request.method,
          headers: request.headers,
          body: await request.text(),
        },
      );
      const body = answer.body?.getReader();
      return new Response(
        body
          ? new ReadableStream({
              async pull(controller) {
                const { done, value } = await body.read();
                if (!done) return controller.enqueue(value);
                await Bun.sleep(25);
                controller.close();
              },
            })
          : null,
        { status: answer.status, headers: answer.headers },
      );
    },
  });

  environmentBefore = {
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    COPILOTKIT_TELEMETRY_DISABLED: process.env.COPILOTKIT_TELEMETRY_DISABLED,
  };
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${relay.port}/v1`;
  process.env.OPENAI_API_KEY = "test-key";
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
});

afterAll(async () => {
  await llm.stop();
  relay.stop(true);
  runner.dispose();
  guard.stop();
  for (const [name, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Le runtime, monté comme index.ts le monte, sur le runner durable. */
function mount() {
  const roster: RegisteredAgent[] = [
    {
      id: BOT,
      name: "General Assistant",
      type: "built_in",
      systemPrompt: "Run what the person asks on the computer.",
    },
  ];
  return mountCopilotRuntime(
    loadConfig(testEnvironment()),
    createActorAgentResolver({
      loadAgents: async () => roster,
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      resolveModelApiKey: async () => "test-key",
      stallGuard: guard,
    }),
    async () => person,
    async () => ({ id: person.id, role: "admin" }),
    { runner },
  );
}

test("three commands in a row, each a follow-up run started at once, all run and the Bot answers", async () => {
  const runtime = mount();
  const threadId = randomUUID();
  const messages: Record<string, unknown>[] = [
    {
      id: randomUUID(),
      role: "user",
      content: "Run uname -a, whoami and df -h.",
    },
  ];
  const ran: string[] = [];
  let answer = "";
  for (let turn = 0; turn < COMMANDS.length + 1; turn++) {
    const runId = randomUUID();
    // The browser, which runs the computer tool and starts the next run with its result at once.
    const response = await runtime.handler.fetch(
      new Request(`http://127.0.0.1/api/copilotkit/agent/${BOT}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId,
          runId,
          state: {},
          messages,
          tools: [shell],
          context: [],
          forwardedProps: {},
        } as unknown as RunAgentInput),
      }),
    );
    expect([turn, response.status]).toEqual([turn, 200]);
    // Le navigateur lit la réponse jusqu'à la fin du run : c'est là qu'il lance le suivant.
    const events = await sseEvents(response);
    if (!events.some((event) => event.type === "RUN_FINISHED"))
      throw new Error(
        `run ${turn} never finished: ${JSON.stringify(events.map(({ type, message }) => ({ type, message })))}`,
      );
    const call = events.find((event) => event.type === "TOOL_CALL_START");
    if (!call) {
      answer = events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => String(event.delta ?? ""))
        .join("");
      break;
    }
    const toolCallId = String(call.toolCallId);
    const args = events
      .filter(
        (event) =>
          event.type === "TOOL_CALL_ARGS" && event.toolCallId === toolCallId,
      )
      .map((event) => String(event.delta ?? ""))
      .join("");
    const { command } = JSON.parse(args) as { command: string };
    ran.push(command);
    messages.push(
      {
        id: randomUUID(),
        role: "assistant",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: String(call.toolCallName), arguments: args },
          },
        ],
      },
      {
        id: randomUUID(),
        role: "tool",
        toolCallId,
        content: `ran ${command}`,
      },
    );
  }
  expect(ran).toEqual(COMMANDS);
  expect(answer).toBe(FINAL);
  // Rien ne retient la conversation : aucun run en cours dans le store du runtime, aucun verrou.
  expect(ɵGLOBAL_STORE.peek(threadId)?.isRunning).toBe(false);
  expect(runner.locks.blocks(threadId, randomUUID())).toBe(false);
  // Un tour lancé par le serveur (relais, routine) la prend aussitôt.
  const next = randomUUID();
  expect(
    await runtime.threadLock.acquire({
      threadId,
      runId: next,
      userId: person.id,
      agentId: BOT,
    }),
  ).toEqual({ runId: next });
  await runtime.threadLock.release({ threadId, runId: next });
}, 30_000);
