// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le serveur complet (`src/index.ts`) en sous-processus, pour les tests de bout en bout du fork.
 *
 * - `startFakeModel` : un faux endpoint compatible OpenAI en Chat Completions, comme Albert, qui
 *   répond « Reçu : » suivi de la dernière ligne du dernier message de la personne.
 * - `createBootDatabase` : une base créée et migrée pour le test, supprimée à la fin.
 * - `startServer` : le serveur, dans un environnement construit ici et rien d'autre, avec les
 *   variables et le préchargement que le test ajoute.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { SQL } from "bun";
import { testDatabaseUrl } from "./database";

export const SERVER_DIRECTORY = fileURLToPath(
  new URL("../..", import.meta.url),
);

/** Le Bot intégré du paquet d'exemple. */
export const BOT = "general-assistant";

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

export function startFakeModel(): ReturnType<typeof Bun.serve> {
  return Bun.serve({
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
}

export type BootDatabase = { url: string; drop: () => Promise<void> };

/** Une base neuve, migrée, à supprimer avec `drop`. */
export async function createBootDatabase(): Promise<BootDatabase> {
  const admin = new SQL(testDatabaseUrl());
  const name = `escouade_boot_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  const migrate = Bun.spawn(["bun", "scripts/migrate.ts"], {
    cwd: SERVER_DIRECTORY,
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: url.toString() },
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((await migrate.exited) !== 0) {
    throw new Error(
      `La migration a échoué : ${await new Response(migrate.stderr).text()}`,
    );
  }
  return {
    url: url.toString(),
    drop: async () => {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.close();
    },
  };
}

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

export type RunningServer = {
  port: number;
  output: () => string;
  stop: () => Promise<void>;
  /** Un arrêt brutal (`kill -9`) : rien n'est écrit en partant. */
  tuer: () => Promise<void>;
  /** Le code de sortie du processus, quand il sort de lui-même ou après `stop`. */
  exited: Promise<number>;
};

/**
 * Le serveur, dans un environnement qui ne contient QUE ceci et `extraEnv` : aucune variable
 * CopilotKit, pas de THREAD_STORE (le défaut du fork doit suffire).
 */
export async function startServer(options: {
  databaseUrl: string;
  modelPort: number;
  extraEnv?: Record<string, string>;
  preload?: string;
}): Promise<RunningServer> {
  const port = freePort();
  const command = options.preload
    ? ["bun", "--preload", options.preload, "src/index.ts"]
    : ["bun", "src/index.ts"];
  const child = Bun.spawn(command, {
    cwd: SERVER_DIRECTORY,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      DATABASE_URL: options.databaseUrl,
      // Escouade (#179) : l'environnement du serveur ne contient que ceci, sans `NODE_ENV=test` ; la
      // clé d'exemple y refuserait le démarrage. Une clé générée, comme le guide d'installation.
      KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      OPENBOT_SINGLE_USER: "true",
      PORT: String(port),
      OPENAI_BASE_URL: `http://127.0.0.1:${options.modelPort}/v1`,
      OPENAI_API_KEY: "cle-de-test",
      COPILOTKIT_OPENAI_API: "chat",
      BOT_MODEL: "albert-test",
      ...options.extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const part of stream) output += decoder.decode(part);
  };
  const reading = Promise.all([read(child.stdout), read(child.stderr)]).catch(
    () => {},
  );
  const deadline = Date.now() + 60_000;
  while (!output.includes("Escouade server listening")) {
    if (child.exitCode !== null || Date.now() > deadline) {
      const code = child.exitCode;
      child.kill();
      // Un serveur qui refuse de démarrer écrit sa raison juste avant de sortir : la lire en entier
      // (au plus 5 s) avant de la rendre.
      await Promise.race([reading, Bun.sleep(5_000)]);
      throw new Error(
        `Le serveur n'a pas démarré (code de sortie : ${code ?? "aucun"}) :\n${output}`,
      );
    }
    await Bun.sleep(100);
  }
  return {
    port,
    output: () => output,
    exited: child.exited,
    stop: async () => {
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await child.exited;
      clearTimeout(killed);
    },
    tuer: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
}

/** Un message de la personne au Bot, par la route du runtime, comme le navigateur l'envoie. */
export async function say(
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

/** Les messages d'une conversation, relus par la route du runtime. */
export async function messages(port: number, threadId: string) {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/copilotkit/threads/${threadId}/messages`,
  );
  return { status: response.status, body: await response.text() };
}
