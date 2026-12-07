import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("..", import.meta.url));

function envFileArgument(envPath: string): string {
  const relativePath = relative(serverRoot, envPath).split(sep).join("/");
  return `--env-file=${relativePath}`;
}

async function runProductionEntry() {
  const proofDir = await mkdtemp(`${tmpdir()}${sep}openbot-loader-boundary-`);
  const envPath = `${proofDir}${sep}synthetic.env`;
  await writeFile(
    envPath,
    [
      "DATABASE_URL=postgres://openbot:openbot@127.0.0.1:1/openbot",
      // Escouade (#179) : le sous-processus n'a pas `NODE_ENV=test`, la clé d'exemple y est refusée.
      `KEY_ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
      "OPENBOT_SINGLE_USER=true",
      "MANAGED_AGENT_AG_UI_URL=http://127.0.0.1:4200/ag-ui",
      "MANAGED_AGENT_TOKEN=synthetic-managed-token",
      "COMPUTER_SUPERVISOR_URL=http://127.0.0.1:4300",
      "SUPERVISOR_TOKEN=synthetic-supervisor-token",
      "COMPUTER_TOKEN=synthetic-computer-token",
      "WORKER_SHARED_SECRET=synthetic-worker-secret",
      "AGENT_TOOL_TOKEN=synthetic-tool-token",
      "TENANT_PACKAGE_DIR=../examples/fintech",
      "PORT=39999",
      "",
    ].join("\n"),
  );

  const proc = Bun.spawn({
    cmd: [
      process.execPath,
      envFileArgument(envPath),
      "src/production-entry.ts",
    ],
    cwd: serverRoot,
    env: {
      PATH: process.env.PATH ?? "",
      ...(process.platform === "win32"
        ? {
            SystemRoot: process.env.SystemRoot ?? "",
            WINDIR: process.env.WINDIR ?? "",
            TEMP: process.env.TEMP ?? "",
            TMP: process.env.TMP ?? "",
          }
        : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeout = setTimeout(() => proc.kill(), 5_000);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, exitCode };
  } finally {
    clearTimeout(timeout);
    await rm(proofDir, { recursive: true, force: true });
  }
}

describe("production server loader boundary", () => {
  test("the production-used server entry reaches the configured database boundary after preloading EventSource", async () => {
    const result = await runProductionEntry();
    const output = `${result.stdout}\n${result.stderr}`;

    expect(result.exitCode).not.toBe(0);
    expect(output).not.toContain("require() async module");
    expect(output).not.toContain("OPENBOT_SERVER_LOADER_SMOKE");
    // Escouade (#198) : la première requête du serveur est la prise du verrou d'instance
    // (`src/verrou-instance.ts`), avant la relecture des conversations par le runner durable.
    expect(output).toContain(
      "Le verrou d'instance n'a pas pu être pris : la base ne répond pas",
    );
    expect(output).toMatch(
      /ECONNREFUSED|Connection closed|Failed to connect|ERR_POSTGRES_CONNECTION_REFUSED/,
    );
  });
});
