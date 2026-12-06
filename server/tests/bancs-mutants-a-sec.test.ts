// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#364) : le contrôle à sec de chaque banc de mutants, à chaque passage de la CI.
 *
 * POURQUOI. Un banc ne vérifiait les textes de ses mutants qu'au moment où quelqu'un le lançait, des
 * jours ou des semaines après : une PR qui changeait une ligne qu'un mutant cherche périmait le banc
 * d'une autre sans que personne le voie (le mutant 40 de `mutants-compte-oauth.ts`, déplacé par #354,
 * en est l'exemple). Ici, chaque banc (`server/scripts/mutants-*.ts`) est lancé avec `BANC_A_SEC=1` :
 * il vérifie que chaque texte de chaque mutant se trouve une fois exactement dans son fichier et
 * change quelque chose, le dit, et s'arrête sans lancer la moindre suite. La règle qui en découle,
 * écrite dans le `CLAUDE.md` du dépôt : une PR qui touche une ligne mutée met le banc à jour.
 *
 * Les bancs sont lancés, pas importés : à l'import, le banc commun pose ses écouteurs de signaux sur
 * le processus qui l'importe, ici le lanceur de tests (voir `banc-mutants-borne.test.ts`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ligneASec } from "../scripts/support/banc";

const SERVER = join(import.meta.dir, "..");
const SCRIPTS = join(SERVER, "scripts");
const FIXTURES = join(import.meta.dir, "fixtures", "banc-mutants");

const BANCS = readdirSync(SCRIPTS)
  .filter((nom) => /^mutants-.+\.ts$/.test(nom))
  .sort();

/** La ligne du contrôle à sec, quel que soit le nombre : `ligneASec` en est la seule écriture. */
const LIGNE_A_SEC = new RegExp(
  `^${ligneASec(0)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace("0 mutant", "(\\d+) mutants?")}\\n$`,
);

let dossiers: string[] = [];
afterEach(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
  dossiers = [];
});

function dossierDeTest(): string {
  const dossier = mkdtempSync(join(tmpdir(), "bancs-mutants-a-sec-"));
  dossiers.push(dossier);
  return dossier;
}

/** Un script lancé au contrôle à sec, sans base : il n'en a pas besoin. */
function aSec(
  script: string,
  env: Record<string, string> = {},
): { status: number | null; sortie: string; erreurs: string } {
  const environnement: Record<string, string | undefined> = {
    ...process.env,
    BANC_A_SEC: "1",
    ...env,
  };
  delete environnement.TEST_DATABASE_URL;
  const run = spawnSync(process.execPath, [script], {
    cwd: SERVER,
    encoding: "utf8",
    env: environnement,
    timeout: 60_000,
  });
  return { status: run.status, sortie: run.stdout, erreurs: run.stderr };
}

describe("chaque banc de mutants, au contrôle à sec : chaque texte s'applique encore (#364)", () => {
  test("la liste des bancs se lit", () => {
    expect(BANCS.length).toBeGreaterThanOrEqual(22);
  });

  for (const nom of BANCS) {
    test(`${nom}`, () => {
      const banc = aSec(join(SCRIPTS, nom));
      // Un texte périmé est nommé sur la sortie d'erreur, avec son mutant et son fichier.
      expect({ status: banc.status, erreurs: banc.erreurs }).toEqual({
        status: 0,
        erreurs: "",
      });
      const lu = banc.sortie.match(LIGNE_A_SEC);
      expect(lu).not.toBeNull();
      expect(Number(lu?.[1])).toBeGreaterThan(0);
    }, 60_000);
  }
});

describe("le contrôle à sec lui-même (#364)", () => {
  test("des textes qui s'appliquent : la ligne, aucune suite, le fichier intact", () => {
    const cible = join(dossierDeTest(), "cible.txt");
    writeFileSync(cible, "intact");
    const marque = join(dossierDeTest(), "marque.txt");

    // Ces mutants font boucler leur suite : lancée, elle n'aurait pas rendu la main.
    const banc = aSec(join(FIXTURES, "borne.ts"), {
      BANC_CAS: "mutants",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc).toEqual({
      status: 0,
      sortie: `${ligneASec(2)}\n`,
      erreurs: "",
    });
    expect(existsSync(marque)).toBe(false);
    expect(readFileSync(cible, "utf8")).toBe("intact");
  });

  test("un texte périmé fait échouer le contrôle, et le nomme", () => {
    const cible = join(dossierDeTest(), "cible.txt");
    writeFileSync(cible, "intact");
    const marque = join(dossierDeTest(), "marque.txt");

    const banc = aSec(join(FIXTURES, "textes.ts"), {
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.status).toBe(1);
    expect(banc.sortie).toBe("");
    expect(banc.erreurs).toContain(
      "2. un mutant dont le texte n'est plus dans le code : le texte à muter apparaît 0 fois",
    );
    expect(existsSync(marque)).toBe(false);
  });

  test("un banc qui lance une suite avant de vérifier ses textes échoue, sans la lancer", () => {
    const cible = join(dossierDeTest(), "cible.txt");
    writeFileSync(cible, "intact");
    const marque = join(dossierDeTest(), "marque.txt");

    // `lanceur` appelle `lancerSuite` sans passer par le contrôle des textes.
    const banc = aSec(join(FIXTURES, "borne.ts"), {
      BANC_CAS: "lanceur",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.status).toBe(1);
    expect(banc.sortie).toBe("");
    expect(banc.erreurs).toContain(
      "allait être lancé avant le contrôle des textes",
    );
    expect(existsSync(marque)).toBe(false);
  });
});
