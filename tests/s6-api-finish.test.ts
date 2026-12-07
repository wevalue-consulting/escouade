// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CODE_SORTIE_SERVEUR_DEJA_LANCE } from "../server/src/verrou-instance";

/**
 * Escouade (#198) : dans l'image, le serveur est le service s6 `api`, que s6 relance chaque fois
 * qu'il sort. Un second serveur refusé par le verrou d'instance sort avec un code à lui ; sur ce
 * code, et sur lui seul, le script `finish` du service arrête le conteneur au lieu de laisser s6 le
 * relancer en boucle. Ce test lance le vrai script, sans s6 : le fichier du code de sortie du
 * conteneur et la commande `halt` sont remplacés par un fichier et un script d'un dossier jetable.
 */

const ROOT = resolve(import.meta.dir, "..");
const FINISH = join(ROOT, "docker/s6/s6-rc.d/api/finish");
const SOURCE = readFileSync(FINISH, "utf8");
const EXITCODE = "/run/s6-linux-init-container-results/exitcode";
const HALT = "/run/s6/basedir/bin/halt";

const dossiers: string[] = [];
afterAll(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
});

function finir(codeDuServeur: string) {
  const dossier = mkdtempSync(join(tmpdir(), "escouade-s6-finish-"));
  dossiers.push(dossier);
  const exitcode = join(dossier, "exitcode");
  const halte = join(dossier, "halt");
  const arrete = join(dossier, "arrete");
  writeFileSync(halte, `#!/bin/sh\ntouch '${arrete}'\n`, { mode: 0o755 });
  expect(SOURCE).toContain(EXITCODE);
  expect(SOURCE).toContain(HALT);
  const script = SOURCE.replaceAll(EXITCODE, exitcode).replaceAll(HALT, halte);
  const resultat = Bun.spawnSync(
    ["sh", "-c", script, "finish", codeDuServeur, "0"],
    {
      env: { PATH: "/usr/bin:/bin" },
    },
  );
  return {
    sortie: resultat.exitCode,
    arrete: existsSync(arrete),
    code: existsSync(exitcode) ? readFileSync(exitcode, "utf8").trim() : null,
  };
}

describe("le script finish du service api", () => {
  test("est exécutable, et attend le code de sortie du serveur refusé", () => {
    expect(statSync(FINISH).mode & 0o111).not.toBe(0);
    expect(CODE_SORTIE_SERVEUR_DEJA_LANCE).toBe(78);
    expect(SOURCE).toContain(`"$1" = "${CODE_SORTIE_SERVEUR_DEJA_LANCE}"`);
  });

  test("un serveur refusé par le verrou d'instance arrête le conteneur, avec son code", () => {
    expect(finir(String(CODE_SORTIE_SERVEUR_DEJA_LANCE))).toEqual({
      sortie: 0,
      arrete: true,
      code: String(CODE_SORTIE_SERVEUR_DEJA_LANCE),
    });
  });

  test.each([
    ["0", "un arrêt normal"],
    ["1", "un verrou perdu ou une erreur"],
    ["256", "un signal"],
  ])("le code %s (%s) laisse s6 relancer le serveur", (code) => {
    expect(finir(code)).toEqual({ sortie: 0, arrete: false, code: null });
  });
});
