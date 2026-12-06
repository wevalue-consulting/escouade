// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * `scripts/update.ts`, lancé comme `scripts/start.sh` le lance au démarrage : `local assert-start`
 * quand un journal de mise à jour existe, `local build-environment` quand un manifeste accepté
 * existe. Les tests de `update-local` appellent les fonctions, jamais la ligne de commande : sans
 * ce fichier, une branche du répartiteur coupée passait sans bruit (revue de la PR 275).
 *
 * Le mode `kubernetes` est parti avec le chart (#105) : il répond par l'usage, comme toute action
 * inconnue.
 */

const script = join(import.meta.dir, "..", "scripts", "update.ts");
const installed = join(
  import.meta.dir,
  "..",
  "shared",
  "fixtures",
  "releases",
  "installed.json",
);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/** Une installation : le manifeste accepté, et un journal si on en donne un. */
function installation(journal?: object): string {
  const root = mkdtempSync(join(tmpdir(), "escouade-update-cli-"));
  roots.push(root);
  copyFileSync(installed, join(root, ".openbot-release.json"));
  if (journal)
    writeFileSync(
      join(root, ".openbot-update-journal.json"),
      `${JSON.stringify(journal, null, 2)}\n`,
    );
  return root;
}

function update(args: string[], operation?: string) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.OPENBOT_UPDATE_OPERATION;
  if (operation) env.OPENBOT_UPDATE_OPERATION = operation;
  const run = Bun.spawnSync([process.execPath, script, ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
  };
}

describe("scripts/update.ts, mode local, comme start.sh l'appelle", () => {
  test("build-environment imprime les cinq OPENBOT_BUILD_* du manifeste accepté", () => {
    const root = installation();
    const manifest = JSON.parse(readFileSync(installed, "utf8"));
    const result = update(["local", "build-environment", "--root", root]);
    expect(result.code).toBe(0);
    expect(result.stdout.trimEnd().split("\n")).toEqual([
      `OPENBOT_BUILD_VERSION=${manifest.version}`,
      `OPENBOT_BUILD_COMMIT=${manifest.source.commit}`,
      `OPENBOT_BUILD_DISTRIBUTION_ID=${manifest.distribution.id}`,
      `OPENBOT_BUILD_REPOSITORY=${manifest.distribution.repository}`,
      `OPENBOT_BUILD_CHANNEL=${manifest.distribution.channel}`,
    ]);
  });

  test("assert-start refuse un journal en cours sans OPENBOT_UPDATE_OPERATION", () => {
    const root = installation({ phase: "starting", operation: "op-1" });
    const result = update(["local", "assert-start", "--root", root]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Startup is blocked");
  });

  test("assert-start laisse démarrer l'opération que nomme le journal", () => {
    const root = installation({ phase: "starting", operation: "op-1" });
    const result = update(["local", "assert-start", "--root", root], "op-1");
    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("assert-start refuse une autre opération que celle du journal", () => {
    const root = installation({ phase: "starting", operation: "op-1" });
    expect(update(["local", "assert-start", "--root", root], "op-2").code).toBe(
      1,
    );
  });

  test("status imprime le journal", () => {
    const journal = { phase: "starting", operation: "op-1" };
    const root = installation(journal);
    const result = update(["local", "status", "--root", root]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(journal);
    expect(result.stdout).toBe(
      `${readFileSync(join(root, ".openbot-update-journal.json"), "utf8")}\n`,
    );
  });
});

describe("scripts/update.ts répond par l'usage à ce qu'il ne fait pas", () => {
  test.each([
    ["kubernetes plan", ["kubernetes", "plan"]],
    ["local gitops", ["local", "gitops"]],
    ["un mode sans action", ["local"]],
  ])("%s : l'usage, avec le code 1", (_name, args) => {
    const result = update(args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.startsWith("Usage:\n")).toBe(true);
    expect(result.stderr).toContain("bun scripts/update.ts local");
    expect(result.stderr).not.toContain("kubernetes");
  });
});
