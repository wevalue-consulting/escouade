// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Escouade (#193, spec 10 §6) : `openbot-apt` devient `apt-restreint`. Ce nom est écrit à plusieurs
 * endroits qui doivent dire le même chemin : la copie du script dans l'image, ses droits, la règle de
 * `sudoers`, le contrôle de l'image en CI, et la description de l'outil que lit le modèle (serveur et
 * app). Un renommage à moitié fait laisserait `sudo` ouvert sur un chemin absent, ou ferait dire au
 * modèle une commande refusée.
 */
const REPO = join(import.meta.dir, "..");
const NAME = "apt-restreint";
const PATH = `/usr/local/sbin/${NAME}`;

const read = (path: string) => readFileSync(join(REPO, path), "utf8");

test("le script existe sous son nom neutre, exécutable, et l'ancien nom est parti", () => {
  expect(existsSync(join(REPO, "docker", NAME))).toBe(true);
  expect(statSync(join(REPO, "docker", NAME)).mode & 0o111).not.toBe(0);
  expect(existsSync(join(REPO, "docker", "openbot-apt"))).toBe(false);
  expect(read(`docker/${NAME}`)).toContain(`usage: sudo ${NAME} update`);
});

test("la règle de sudoers ne donne que ce chemin, celui où l'image copie le script", () => {
  const dockerfile = read("Dockerfile");
  expect(dockerfile).toContain(`COPY docker/${NAME} ${PATH}`);
  expect(dockerfile).toContain(`chown root:root /usr/local/sbin ${PATH}`);
  expect(dockerfile).toContain(`chmod 0755 /usr/local/sbin ${PATH}`);
  const rules = [
    ...dockerfile.matchAll(/'pwuser ALL=\(root\) NOPASSWD: ([^']+)'/g),
  ];
  expect(rules.map((rule) => rule[1])).toEqual([PATH]);
  expect(dockerfile).not.toContain("openbot-apt");
});

test("le contrôle de l'image en CI attend la même règle", () => {
  expect(read(".github/workflows/ci.yml")).toContain(
    `"(root) NOPASSWD: ${PATH}"`,
  );
});

test("l'outil dit au modèle la commande que sudo accepte", () => {
  for (const path of [
    "server/src/computer/headless-tools.ts",
    "app/src/lib/copilot/computer-tools.tsx",
  ]) {
    const text = read(path);
    expect(text).toContain(
      `sudo ${NAME} update && sudo ${NAME} install <package>`,
    );
    expect(text).not.toContain("openbot-apt");
  }
});
