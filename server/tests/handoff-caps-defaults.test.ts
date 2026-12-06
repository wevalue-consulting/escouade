import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * One number, written down in two places.
 *
 * The caps have a fallback in `config.ts` and a figure quoted in `docs/configuration.md`. Nothing
 * here can merge them: one is read by the server, the other by an operator. So they are held
 * together, and the next person to change one finds out here rather than from an operator debugging
 * a refusal against a number their deployment never had.
 *
 * The Kubernetes chart held a third and a fourth copy, checked here and by its CI job, until it left
 * the repository (#105).
 */

/*
 * Resolved from this file rather than from the working directory. The read is at the top level,
 * so a relative path that misses takes the whole file's tests with it and reports nothing: the suite
 * gets smaller and stays green. That is what `bun test` from inside `server/` used to do.
 */
const repositoryRoot = resolve(import.meta.dir, "..", "..");

const docs = await Bun.file(
  resolve(repositoryRoot, "docs/configuration.md"),
).text();

/** What `handoffCaps` falls back to with nothing in the environment. */
const code = loadConfig(testEnvironment()).handoff;

describe("the handoff caps say the same thing everywhere", () => {
  test("the documented defaults are the code's fallbacks", () => {
    const row = (name: string) =>
      docs.split("\n").find((line) => line.includes(name)) ?? "";
    expect(row("BOT_HANDOFF_MAX_DEPTH")).toContain(`\`${code.maxDepth}\``);
    expect(row("BOT_HANDOFF_MAX_PER_RUN")).toContain(`\`${code.maxPerRun}\``);
  });
});
