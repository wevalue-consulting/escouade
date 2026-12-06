// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * Escouade (#333) : un ordinateur dont le dossier de travail ou des profils n'est pas inscriptible
 * refuse de démarrer, et son message dit à l'exploitant quoi faire dans Compose. Il conseillait
 * `computers.podSecurityContext`, une valeur du chart Helm retiré le 6 décembre 2026 (#105).
 *
 * Le message nomme le service `agent-computer` du `docker-compose.yml` du dépôt, ses volumes nommés et
 * la ligne `user:`. La seconde moitié du test relit ce fichier et l'image : ce que dit le message y
 * est vrai, et l'option qu'il nomme y existe.
 *
 * Le dossier de travail est posé sous un fichier ordinaire : sa création échoue (ENOTDIR) quel que
 * soit l'utilisateur, root compris, donc partout où le test tourne. L'ordinateur s'arrête avant
 * d'écouter et avant tout navigateur.
 */

const REPOSITORY = join(import.meta.dir, "..", "..");
let scratch: string | undefined;

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

async function startWithAWorkspaceUnderAFile() {
  scratch = await mkdtemp(join(tmpdir(), "escouade-dossiers-"));
  const file = join(scratch, "un-fichier");
  await writeFile(file, "");
  const workspace = join(file, "workspace");
  const child = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      COMPUTER_TOKEN: "dossiers-non-inscriptibles",
      COMPUTER_BROWSER_BACKEND: "managed",
      COMPUTER_BROWSER_MODE: "headless",
      EGRESS_POLICY_REQUIRED: "0",
      WORKSPACE_DIR: workspace,
      PROFILES_DIR: join(scratch, "profiles"),
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  // Un ordinateur qui démarrerait quand même ne doit pas bloquer la suite : il est arrêté.
  const late = setTimeout(() => child.kill(), 20_000);
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  clearTimeout(late);
  return { code, stderr, workspace };
}

test("un dossier de travail non inscriptible arrête l'ordinateur, avec ce qu'il faut faire dans Compose", async () => {
  const { code, stderr, workspace } = await startWithAWorkspaceUnderAFile();

  expect(code).toBe(1);
  expect(stderr).toContain(
    `The workspace at ${workspace} is not writable by uid`,
  );
  expect(stderr).toContain(
    "Under Docker Compose, the agent-computer service of docker-compose.yml runs as root, its image's own user, and root can write its named volumes agent-workspace and agent-profiles.",
  );
  expect(stderr).toMatch(
    /If that service was given a `user:` line, remove it; if a host directory is mounted in place of a volume, chown it to uid \S+\./,
  );
  expect(stderr).not.toMatch(
    /kubernetes|podSecurityContext|fsGroup|\bpods?\b|storage class/i,
  );
}, 30_000);

test("ce que dit le message est vrai du docker-compose.yml du dépôt et de l'image de l'ordinateur", async () => {
  const compose = parse(
    await readFile(join(REPOSITORY, "docker-compose.yml"), "utf8"),
  ) as {
    services: Record<string, { user?: string; volumes?: unknown[] }>;
    volumes: Record<string, unknown>;
  };
  const computer = compose.services["agent-computer"];

  // Ses deux volumes nommés, montés là où l'ordinateur écrit.
  expect(computer?.volumes).toContain("agent-workspace:/workspace");
  expect(computer?.volumes).toContain("agent-profiles:/profiles");
  expect(Object.keys(compose.volumes)).toEqual(
    expect.arrayContaining(["agent-workspace", "agent-profiles"]),
  );
  // Aucune ligne `user:` sur ce service, et aucun USER dans son image : il tourne en root.
  expect(computer).not.toHaveProperty("user");
  const dockerfile = await readFile(
    join(REPOSITORY, "agent-computer", "Dockerfile"),
    "utf8",
  );
  expect(dockerfile).not.toMatch(/^\s*USER\s/m);
  // `user:` est bien une option que ce fichier emploie : le serveur la pose.
  expect(compose.services.server).toHaveProperty("user");
});
