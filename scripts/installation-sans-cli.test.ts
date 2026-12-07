// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Escouade (#179, spec 08, §6 et §7) : l'installation d'essai ne télécharge rien de CopilotKit, et
 * `.env.example` ne livre plus de clé de coffre valide.
 *
 * `scripts/start.sh` lançait `scripts/setup-composio.ts` quand `COMPOSIO_API_KEY` était vide, ce que
 * demande le profil souverain. Ce script exécutait la ligne de commande de CopilotKit, téléchargée
 * depuis npm à chaque lancement, auprès de son service de provisionnement hébergé.
 *
 * Le motif cherche `npx` et `copilotkit@` (la ligne de commande publiée), jamais « copilotkit » seul,
 * qui attraperait `/api/copilotkit/info`, une route locale que `start.sh` interroge.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPTS = join(ROOT, "scripts");

const FORBIDDEN: readonly [string, RegExp][] = [
  ["npx", /\bnpx\b/],
  ["copilotkit@", /copilotkit@/i],
  ["setup-composio", /setup-composio/],
];

/** Les scripts de premier niveau de `scripts/` : `*.sh`, et `*.ts` hors des tests. */
function scriptFiles(): string[] {
  return readdirSync(SCRIPTS, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(
      (name) =>
        name.endsWith(".sh") ||
        (name.endsWith(".ts") && !name.endsWith(".test.ts")),
    )
    .sort();
}

function forbiddenIn(text: string): string[] {
  return FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(
    ([name]) => name,
  );
}

describe("l'installation d'essai, sans la ligne de commande de CopilotKit", () => {
  test("la liste des scripts lus n'est pas vide, et contient start.sh", () => {
    const files = scriptFiles();
    expect(files).toContain("start.sh");
    expect(files.length).toBeGreaterThan(10);
  });

  test("aucun script de scripts/ n'appelle npx, copilotkit@ ni setup-composio", () => {
    const found = scriptFiles()
      .map((name) => ({
        name,
        found: forbiddenIn(readFileSync(join(SCRIPTS, name), "utf8")),
      }))
      .filter((file) => file.found.length > 0);
    expect(found).toEqual([]);
  });

  test("aucun script de package.json n'appelle npx, copilotkit@ ni setup-composio", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
      .scripts as Record<string, string>;
    expect(Object.keys(scripts).length).toBeGreaterThan(0);
    const found = Object.entries(scripts)
      .map(([name, command]) => ({ name, found: forbiddenIn(command) }))
      .filter((script) => script.found.length > 0);
    expect(found).toEqual([]);
    expect(scripts).not.toHaveProperty("setup:composio");
  });

  test("le motif attrape les appels retirés, et laisse passer la route locale", () => {
    expect(
      forbiddenIn(
        'runCli(["npx", "--yes", "copilotkit@latest", "integrations"])',
      ),
    ).toEqual(["npx", "copilotkit@"]);
    expect(forbiddenIn("bun scripts/setup-composio.ts")).toEqual([
      "setup-composio",
    ]);
    expect(forbiddenIn('curl -s "$SERVER/api/copilotkit/info"')).toEqual([]);
  });

  test("setup-composio.ts et copilotkit-cli.ts n'existent plus", () => {
    for (const name of [
      "setup-composio.ts",
      "setup-composio.test.ts",
      "copilotkit-cli.ts",
      "copilotkit-cli.test.ts",
    ]) {
      expect(existsSync(join(SCRIPTS, name))).toBe(false);
    }
  });
});

describe(".env.example, défauts fermés", () => {
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");

  test("KEY_ENCRYPTION_KEY est livrée vide, avec la commande qui la génère", () => {
    const lines = example
      .split("\n")
      .filter((line) => line.startsWith("KEY_ENCRYPTION_KEY="));
    expect(lines).toEqual(["KEY_ENCRYPTION_KEY="]);
    const before = example.slice(0, example.indexOf("KEY_ENCRYPTION_KEY="));
    expect(before).toContain("openssl rand -base64 32");
  });

  test("aucune clé de 32 octets en base64 n'y est écrite", () => {
    const keys = [...example.matchAll(/^[A-Z0-9_]+=(\S+)$/gm)]
      .map((match) => match[1] as string)
      .filter((value) => {
        const decoded = Buffer.from(value, "base64");
        return (
          decoded.byteLength === 32 && decoded.toString("base64") === value
        );
      });
    expect(keys).toEqual([]);
  });

  test("ni le provisionnement de Composio, ni la télémétrie présentée comme une option", () => {
    expect(forbiddenIn(example)).toEqual([]);
    expect(example).not.toMatch(
      /composio[^\n]*provision|provision[^\n]*composio/i,
    );
    expect(example).not.toContain("OPENBOT_INSTALLATION_ID");
    expect(example).not.toMatch(/^#?\s*OPENBOT_PRODUCT_TELEMETRY=/m);
    expect(example).toContain(
      "# Télémétrie produit : aucune, sans option (voir docs/TELEMETRY.md).",
    );
    expect(example).toContain(
      "Composio et Arcade sont des courtiers hors UE, non retenus par Escouade",
    );
  });
});
