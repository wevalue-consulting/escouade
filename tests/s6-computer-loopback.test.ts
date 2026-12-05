// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Le navigateur de l'image tout-en-un n'écoute 4100 que sur 127.0.0.1 (#153). Sans cela, il écoute
// sur toutes les interfaces du conteneur, et tout conteneur d'un réseau que l'image rejoint le
// joint : sur le réseau de Grist (grist_grist), une formule sortie du bac à sable de Grist. Ce test
// lance le vrai script du service s6 `computer`, sans s6 ni bun : `s6-setuidgid pwuser` retiré, et
// `env` à la place de bun, qui affiche l'environnement que le navigateur recevrait.
// COMPUTER_BIND donne l'adresse d'écoute au navigateur (agent-computer/src/browser-runtime.ts,
// agent-computer/tests/browser-runtime.test.ts).

const ROOT = resolve(import.meta.dir, "..");
const RUN = readFileSync(join(ROOT, "docker/s6/s6-rc.d/computer/run"), "utf8");

function environnementDuNavigateur(env: Record<string, string>) {
  const script = RUN.replace(/^#!.*\n/, "")
    .replace("cd /app/agent-computer", ":")
    .replace("exec s6-setuidgid pwuser env -i", "exec env -i")
    .replace("/usr/local/bin/bun src/index.ts", "env");
  expect(script).toContain("exec env -i");
  expect(script.trimEnd().endsWith("env")).toBe(true);
  const resultat = Bun.spawnSync(["sh", "-c", script], {
    env: {
      PATH: "/usr/bin:/bin",
      // Posée, pour ne pas appeler separate-workspaces.sh de l'image.
      COMPUTER_SEPARATE_WORKSPACES: "off",
      ...env,
    },
  });
  expect(resultat.exitCode).toBe(0);
  const lignes = resultat.stdout.toString().trim().split("\n");
  // `env` garde la dernière valeur d'un nom écrit deux fois : c'est elle que lit le navigateur.
  const valeurs = new Map<string, string>();
  for (const ligne of lignes) {
    const egal = ligne.indexOf("=");
    if (egal > 0) valeurs.set(ligne.slice(0, egal), ligne.slice(egal + 1));
  }
  return valeurs;
}

describe("image tout-en-un : le navigateur n'écoute que sur 127.0.0.1", () => {
  test("COMPUTER_BIND vaut 127.0.0.1 sans réglage", () => {
    const env = environnementDuNavigateur({});
    expect(env.get("COMPUTER_BIND")).toBe("127.0.0.1");
    expect(env.get("PORT")).toBe("4100");
  });

  test("aucune variable du conteneur ne le rouvre", () => {
    for (const ouverte of ["0.0.0.0", "::", ""]) {
      // COMPUTER_SHELL_ENV transmet les noms qu'il cite : COMPUTER_BIND passe alors dans "$@".
      const env = environnementDuNavigateur({
        COMPUTER_BIND: ouverte,
        COMPUTER_SHELL_ENV: "COMPUTER_BIND",
      });
      expect(env.get("COMPUTER_BIND"), ouverte).toBe("127.0.0.1");
    }
  });

  test("l'API l'appelle à cette adresse", () => {
    const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    expect(dockerfile).toContain(
      "ENV AGENT_COMPUTER_URL=http://127.0.0.1:4100",
    );
  });
});
