// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Escouade (#2056) : `start.sh` quand le serveur qu'il vient de lancer refuse de démarrer. Avant, il
 * attendait 40 secondes, puis renvoyait au journal sans la raison.
 *
 * Le vrai script, dans un dossier jetable, avec de faux `docker`, `curl`, `lsof` et `bun`. Le port du
 * serveur est libre, et le faux `bun` écrit `journal` puis s'arrête en erreur. `sleep` dort vraiment,
 * mais 0,2 seconde.
 */
const dossiers: string[] = [];
afterEach(() => {
  for (const dossier of dossiers.splice(0))
    rmSync(dossier, { recursive: true, force: true });
});

async function lancer(journal: string) {
  const racine = mkdtempSync(join(tmpdir(), "escouade-start-refus-"));
  dossiers.push(racine);
  const bin = join(racine, "bin");
  for (const dossier of ["bin", "scripts", "server"])
    mkdirSync(join(racine, dossier));
  for (const script of ["start.sh", "require-bash.sh", "processes.sh"])
    copyFileSync(
      join(import.meta.dir, script),
      join(racine, "scripts", script),
    );
  writeFileSync(
    join(racine, ".env"),
    ["MANAGED_AGENT_TOKEN", "AGENT_TOOL_TOKEN", "COMPUTER_TOKEN"]
      .concat("SUPERVISOR_TOKEN", "WORKER_SHARED_SECRET")
      .map((nom) => `${nom}=${nom.toLowerCase()}-essai\n`)
      .join(""),
  );
  const faux = (nom: string, corps: string) => {
    const chemin = join(bin, nom);
    writeFileSync(chemin, `#!/usr/bin/env bash\n${corps}\n`);
    chmodSync(chemin, 0o755);
  };
  faux(
    "docker",
    'for t in agent_profiles agent_preferences; do case "$*" in *"public.$t"*) echo "$t";; esac; done; exit 0',
  );
  faux(
    "curl",
    'printf "%s\\n" "$*" >> "$CURL_LOG"; case "$*" in *copilotkit/info*) exit 7;; esac; exit 0',
  );
  faux("lsof", "exit 1");
  faux("pgrep", "exit 1");
  faux("pkill", "exit 0");
  faux("sleep", "exec /bin/sleep 0.2");
  faux(
    "bun",
    'printf "%s\\n" "$*" >> "$BUN_LOG"; printf "%s\\n" "$JOURNAL" >&2; exit 1',
  );
  const traces = {
    CURL_LOG: join(racine, "curl.log"),
    BUN_LOG: join(racine, "bun.log"),
  };
  const enfant = Bun.spawn({
    cmd: ["bash", "scripts/start.sh"],
    cwd: racine,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      JOURNAL: journal,
      ...traces,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, sortie] = await Promise.all([
    enfant.exited,
    new Response(enfant.stdout).text(),
  ]);
  return {
    code,
    sortie,
    /** Les demandes faites au serveur : une par seconde d'attente. */
    attentes: readFileSync(traces.CURL_LOG, "utf8")
      .split("\n")
      .filter((ligne) => ligne.includes("copilotkit/info")).length,
    lances: readFileSync(traces.BUN_LOG, "utf8"),
  };
}

describe("start.sh quand le serveur s'arrête au démarrage (#2056)", () => {
  test("la raison est affichée tout de suite, sans attendre les 40 secondes", async () => {
    const { code, sortie, attentes, lances } = await lancer(
      [
        "1449 |       throw new Error(",
        "error: PROCONNECT_DOMAIN est remplie dans .env, mais ses identifiants sont vides.",
        "      at proconnectAuth (config.ts:1449:13)",
      ].join("\n"),
    );
    expect(code).toBe(1);
    expect(sortie).toContain("arrêté au démarrage");
    expect(sortie).toContain(
      "  PROCONNECT_DOMAIN est remplie dans .env, mais ses identifiants sont vides.",
    );
    expect(sortie).not.toContain("at proconnectAuth");
    expect(sortie).not.toContain("never answered as OpenBot");
    expect(attentes).toBeLessThan(40);
    // Rien ne démarre après lui.
    expect(lances).toContain("production-entry.ts");
    expect(lances).not.toContain("worker/src/index.ts");
  }, 30_000);

  test("un refus de plusieurs lignes est affiché en entier, avec quoi changer", async () => {
    const { sortie } = await lancer(
      [
        "error: MODELES_EN_UE=exige : Escouade n'envoie rien hors de l'Union européenne.",
        "- OPENAI_BASE_URL nomme api.openai.com : écrivez-y une adresse servie dans l'Union.",
        "Puis redémarrez Escouade.",
        "      at loadConfig (config.ts:2088:9)",
      ].join("\n"),
    );
    for (const ligne of [
      "  MODELES_EN_UE=exige",
      "  - OPENAI_BASE_URL nomme api.openai.com",
      "  Puis redémarrez Escouade.",
    ])
      expect(sortie).toContain(ligne);
    expect(sortie).not.toContain("at loadConfig");
  }, 30_000);

  test("le refus est affiché, pas la cause technique que Bun écrit après lui", async () => {
    const { sortie } = await lancer(
      [
        "error: Le verrou d'instance n'a pas pu être pris : la base ne répond pas.",
        "      at prendre (verrou.ts:12:3)",
        "",
        "error: connect ECONNREFUSED 127.0.0.1:1",
        "      at connect (node:net:1:1)",
      ].join("\n"),
    );
    expect(sortie).toContain("la base ne répond pas");
    expect(sortie).not.toContain("ECONNREFUSED");
  }, 30_000);

  test("sans ligne d'erreur, la fin du journal est affichée", async () => {
    const { code, sortie } = await lancer("Killed: 9");
    expect(code).toBe(1);
    expect(sortie).toContain("Killed: 9");
  }, 30_000);
});
