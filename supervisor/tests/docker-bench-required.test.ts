// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

/*
 * Escouade (#392) : le banc Docker du superviseur se saute sans Docker, sauf quand
 * `SUPERVISOR_DOCKER_BENCH=required` le demande, comme le fait son job de la CI. Là, il échoue : un
 * banc sauté passerait pour vert. Le banc est lancé dans un processus à part, vers un socket qui
 * n'existe pas, depuis `supervisor/` (sans les préchargements de la racine). Rien ne joint Docker.
 * Son résumé est lu ici sans être recopié : `scripts/test-ci.ts` compte celui de la suite.
 */
const bench = join(import.meta.dir, "docker.integration.test.ts");

function runBench(required: string) {
  const run = Bun.spawnSync([process.execPath, "test", bench], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      DOCKER_SOCKET: join(import.meta.dir, "no-docker-here.sock"),
      SUPERVISOR_DOCKER_BENCH: required,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: run.exitCode,
    said: `${run.stdout.toString()}${run.stderr.toString()}`,
  };
}

describe("the supervisor's Docker bench without Docker (#392)", () => {
  test("is skipped when nothing requires it", () => {
    const { status, said } = runBench("");
    // Bun ne nomme le test sauté que dans certains journaux (celui de la CI) : le résumé le compte.
    expect(said).toMatch(/^ 0 pass$/m);
    expect(said).toMatch(/^ 1 skip$/m);
    expect(said).toMatch(/^ 0 fail$/m);
    expect(status).toBe(0);
  }, 30_000);

  test("fails, and says why, when SUPERVISOR_DOCKER_BENCH=required", () => {
    const { status, said } = runBench("required");
    expect(said).toContain("(fail) supervisor Docker lifecycle");
    expect(said).toContain(
      "SUPERVISOR_DOCKER_BENCH=required, and Docker cannot be used: no Docker socket at",
    );
    expect(status).not.toBe(0);
  }, 30_000);
});
