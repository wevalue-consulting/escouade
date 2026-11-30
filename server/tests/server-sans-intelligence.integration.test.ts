import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { SQL } from "bun";
import { testDatabaseUrl } from "./support/database";

/**
 * Critère de fin du lot 2 : le serveur complet (`src/index.ts`) démarre SANS AUCUNE variable
 * Intelligence ni clé CopilotKit, fait tourner une conversation avec un Bot, et la relit après un
 * redémarrage.
 *
 * Le serveur est lancé en sous-processus, avec un environnement construit ici et rien d'autre. Sa
 * base est créée et migrée pour ce test, puis supprimée. Le Bot est le Bot intégré du paquet
 * d'exemple, et son modèle un faux endpoint compatible OpenAI en Chat Completions, comme Albert,
 * qui répond « Reçu : » suivi du dernier message de la personne.
 */

const SERVER_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));
const BOT = "general-assistant";

let model: ReturnType<typeof Bun.serve>;
let admin: SQL;
let databaseName: string;
let databaseUrl: string;

/** Le texte du dernier message de la personne, quelle que soit sa forme. */
function lastUserText(messages: { role: string; content: unknown }[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  if (Array.isArray(last.content)) {
    return last.content
      .map((part) =>
        typeof part === "object" && part && "text" in part
          ? String((part as { text: unknown }).text)
          : "",
      )
      .join("");
  }
  return "";
}

function chunk(delta: Record<string, unknown>, finish: string | null = null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 0,
    model: "albert-test",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

beforeAll(async () => {
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/v1/models") {
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      }
      if (request.method !== "POST" || path !== "/v1/chat/completions") {
        return new Response(null, { status: 404 });
      }
      const body = (await request.json()) as {
        messages: { role: string; content: unknown }[];
      };
      const said = lastUserText(body.messages);
      // La consigne d'une conversation est encadrée par le serveur ; on renvoie sa dernière ligne.
      const text = `Reçu : ${said.trim().split("\n").at(-1) ?? ""}`;
      return new Response(
        chunk({ role: "assistant", content: text }) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  admin = new SQL(testDatabaseUrl());
  databaseName = `escouade_boot_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${databaseName}`;
  databaseUrl = url.toString();
  const migrate = Bun.spawn(["bun", "scripts/migrate.ts"], {
    cwd: SERVER_DIRECTORY,
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: databaseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((await migrate.exited) !== 0) {
    throw new Error(
      `La migration a échoué : ${await new Response(migrate.stderr).text()}`,
    );
  }
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  if (admin && databaseName) {
    await admin.unsafe(
      `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
    );
    await admin.close();
  }
});

/** Un port libre : réservé, lu, rendu. */
function freePort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

type Server = { port: number; output: () => string; stop: () => Promise<void> };

/**
 * Le serveur, dans un environnement qui ne contient QUE ceci : aucune variable INTELLIGENCE_*,
 * aucune clé CopilotKit, pas de THREAD_STORE (le défaut du fork doit suffire).
 */
async function startServer(): Promise<Server> {
  const port = freePort();
  const child = Bun.spawn(["bun", "src/index.ts"], {
    cwd: SERVER_DIRECTORY,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      DATABASE_URL: databaseUrl,
      KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      OPENBOT_SINGLE_USER: "true",
      PORT: String(port),
      OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      OPENAI_API_KEY: "cle-de-test",
      COPILOTKIT_OPENAI_API: "chat",
      BOT_MODEL: "albert-test",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const part of stream) output += decoder.decode(part);
  };
  void read(child.stdout);
  void read(child.stderr);
  const deadline = Date.now() + 60_000;
  while (!output.includes("OpenBot server listening")) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error(`Le serveur n'a pas démarré :\n${output}`);
    }
    await Bun.sleep(100);
  }
  return {
    port,
    output: () => output,
    stop: async () => {
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await child.exited;
      clearTimeout(killed);
    },
  };
}

async function say(
  port: number,
  threadId: string,
  text: string,
  prior: unknown[] = [],
) {
  const runId = randomUUID();
  const response = await fetch(
    `http://127.0.0.1:${port}/api/copilotkit/agent/${BOT}/run`,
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
        messages: [...prior, { id: `m-${runId}`, role: "user", content: text }],
        tools: [],
        context: [],
        forwardedProps: {},
      }),
    },
  );
  return { status: response.status, body: await response.text() };
}

async function messages(port: number, threadId: string) {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/copilotkit/threads/${threadId}/messages`,
  );
  return { status: response.status, body: await response.text() };
}

describe("serveur complet sans CopilotKit Intelligence", () => {
  test("démarre, fait tourner une conversation et la relit après redémarrage", async () => {
    const threadId = randomUUID();
    const first = await startServer();
    try {
      const capabilities = (await (
        await fetch(`http://127.0.0.1:${first.port}/api/capabilities`)
      ).json()) as { mode: string };
      expect(capabilities.mode).toBe("postgres");

      const info = (await (
        await fetch(`http://127.0.0.1:${first.port}/api/copilotkit/info`)
      ).json()) as { mode?: string; intelligence?: unknown };
      expect(info.mode).toBe("sse");
      expect(info.intelligence).toBeUndefined();

      const asked = await say(first.port, threadId, "Bonjour Escouade");
      expect(asked.status).toBe(200);
      expect(asked.body).toContain("Reçu : Bonjour Escouade");
      // Pas d'attente ici : l'arrêt (SIGTERM) vide les écritures du runner avant de quitter.
    } finally {
      await first.stop();
    }
    expect(first.output()).not.toContain("CopilotKit Intelligence is required");

    const second = await startServer();
    try {
      const read = await messages(second.port, threadId);
      expect(read.status).toBe(200);
      expect(read.body).toContain("Bonjour Escouade");
      expect(read.body).toContain("Reçu : Bonjour Escouade");
    } finally {
      await second.stop();
    }
  }, 180_000);
});
