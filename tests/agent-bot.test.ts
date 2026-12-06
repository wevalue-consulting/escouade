import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * The compose healthcheck asks `/health`, and `/health` answers without consulting the model key.
 * The refusal to run without one therefore has to happen before the server listens: a Bot that
 * cannot answer should not be running, let alone reporting healthy. These spawn the real
 * entrypoint with the environment compose would hand it.
 */

async function startBot(environment: Record<string, string>) {
  const proc = Bun.spawn(
    ["bun", join(import.meta.dir, "..", "agent-bot", "src", "index.ts")],
    {
      // Every variable the repository's `.env` could inject is named explicitly: bun loads that
      // file into the child, and a leaked token or key would let a configuration under test pass
      // a check it is supposed to fail.
      env: {
        PATH: process.env.PATH ?? "",
        MANAGED_AGENT_TOKEN: "",
        OPENAI_API_KEY: "",
        OPENAI_BASE_URL: "",
        ...environment,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  // Both configurations under test exit before the server listens. If one reaches `serve` anyway,
  // kill it so the test fails on the missing refusal rather than on bun's test timeout.
  const killer = setTimeout(() => proc.kill(), 5_000);
  const exitCode = await proc.exited;
  clearTimeout(killer);
  const stderr = await new Response(proc.stderr).text();
  return { exitCode, stderr };
}

// Escouade (#175) : sans OPENAI_BASE_URL, la bibliothèque d'OpenAI prenait api.openai.com.
test("agent-bot refuses to start without OPENAI_BASE_URL, key or no key", async () => {
  // Compose passes `${OPENAI_BASE_URL:-}`, so an unset address arrives as an empty string, and a
  // blank one counts as unset.
  for (const address of ["", "   "]) {
    const { exitCode, stderr } = await startBot({
      MANAGED_AGENT_TOKEN: "test-token",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: address,
    });

    expect(exitCode).toBe(1);
    expect(stderr).toContain(
      "OPENAI_BASE_URL n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite.",
    );
    expect(stderr).toContain("https://albert.api.etalab.gouv.fr/v1");
  }
});

test("agent-bot refuses to start when OpenAI is named and the model key is empty", async () => {
  // Compose passes `${OPENAI_API_KEY:-}`, so an unset key arrives as an empty
  // string rather than missing altogether.
  const { exitCode, stderr } = await startBot({
    MANAGED_AGENT_TOKEN: "test-token",
    OPENAI_API_KEY: "",
    OPENAI_BASE_URL: "https://api.openai.com/v1",
  });

  expect(exitCode).toBe(1);
  expect(stderr).toContain("OPENAI_API_KEY is not set");
});

test("agent-bot still refuses to start without its server token", async () => {
  const { exitCode, stderr } = await startBot({
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
  });

  expect(exitCode).toBe(1);
  expect(stderr).toContain("MANAGED_AGENT_TOKEN is not set");
});

test("agent-bot refuses a model it cannot drive however the name is spaced", async () => {
  for (const model of ["gpt-5.6-terra", " gpt-5.6-terra", "\tgpt-6 "]) {
    const { exitCode, stderr } = await startBot({
      MANAGED_AGENT_TOKEN: "test-token",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      BOT_MODEL: model,
    });

    expect(exitCode).toBe(1);
    expect(stderr).toContain("cannot be used by this Bot");
  }
});
