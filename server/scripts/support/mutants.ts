// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#207) : le banc commun des scripts de mutants (`mutants-chaine.ts`,
 * `mutants-vigilance.ts`).
 *
 * Chaque mutant remplace un texte dans un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test nommé de ces suites échoue
 * (une ligne `(fail)` de bun) : une erreur d'import ou un plantage hors d'un test ne compte pas, bien
 * que bun les compte dans « fail ».
 *
 * Le passage sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît pas une
 * fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant survit. Sans
 * `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés non mesurés,
 * et le passage sort en erreur.
 *
 * INTERROMPU, IL REND LE FICHIER ET S'ARRÊTE. Les suites tournent dans un processus à part, attendu
 * sans bloquer : sur SIGINT (Ctrl-C), SIGTERM (délai dépassé d'une session ou d'une CI) ou SIGHUP
 * (terminal fermé), le banc tue ce processus et son groupe, rend le fichier muté, et sort en erreur
 * (128 + le numéro du signal). Il n'annonce pas de verdict pour le mutant en cours. Le test
 * `server/tests/banc-mutants-signaux.test.ts` le tient sur chacun des trois signaux (#265). Un SIGKILL,
 * aucun écouteur ne le rattrape : le passage suivant verra le texte à muter absent et s'arrêtera.
 * Une suite d'intégration arrêtée en route garde ses lignes de test dans la base : bun ne lance ses
 * `afterAll` sur aucun de ces trois signaux (essayé avec bun 1.4.3). Le passage suivant se fait
 * alors sur une base neuve, migrée.
 *
 * Les suites tournent avec le `bun` qui lance le script (`process.execPath`), pas celui du PATH,
 * depuis la racine du dépôt.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..", "..", "..");

export type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: string;
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const RUN_TIMEOUT_MS = 10 * 60 * 1000;

const SIGNAUX = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

/** Ce qui est en cours : la suite qui tourne, et le fichier muté à rendre. */
const enCours: { suite?: ChildProcess; rendre?: () => void } = {};

function tuer(suite: ChildProcess | undefined): void {
  if (!suite?.pid || suite.exitCode !== null) return;
  try {
    // Le groupe entier : la suite lancée en tête de son propre groupe (`detached`).
    process.kill(-suite.pid, "SIGKILL");
  } catch {
    suite.kill("SIGKILL");
  }
}

function surSignal(signal: keyof typeof SIGNAUX): void {
  tuer(enCours.suite);
  enCours.rendre?.();
  console.error(
    `\nInterrompu (${signal}) : suite arrêtée${enCours.rendre ? ", fichier rendu" : ""}, aucun verdict pour le mutant en cours.`,
  );
  process.exit(128 + SIGNAUX[signal]);
}

for (const signal of Object.keys(SIGNAUX) as (keyof typeof SIGNAUX)[])
  process.on(signal, () => surSignal(signal));

/**
 * Lance les suites ; `failedTests` compte les tests nommés en échec, `ok` dit si la commande a
 * réussi, et `failedSuites` nomme les suites où un test a échoué (bun écrit le nom du fichier
 * avant ses tests).
 */
export function runSuites(suites: string[]): Promise<{
  ok: boolean;
  failedTests: number;
  failedSuites: string[];
}> {
  return new Promise((resolve) => {
    const suite = spawn(process.execPath, ["test", ...suites], {
      cwd: ROOT,
      // En tête de son propre groupe : un Ctrl-C ne l'atteint pas, le banc l'arrête lui-même.
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    enCours.suite = suite;
    let output = "";
    suite.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    suite.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    const delai = setTimeout(() => tuer(suite), RUN_TIMEOUT_MS);
    suite.on("close", (code) => {
      clearTimeout(delai);
      if (enCours.suite === suite) enCours.suite = undefined;
      let failedTests = 0;
      const failedSuites = new Set<string>();
      let current: string | undefined;
      for (const line of output.split("\n")) {
        const header = suites.find((name) => line.trim() === `${name}:`);
        if (header) current = header;
        else if (
          line.startsWith("(fail) ") &&
          !line.startsWith("(fail) (unnamed)")
        ) {
          failedTests++;
          if (current) failedSuites.add(current);
        }
      }
      resolve({ ok: code === 0, failedTests, failedSuites: [...failedSuites] });
    });
  });
}

/**
 * Le passage entier : les numéros donnés en arguments (tous sinon), le compte des textes à muter,
 * les suites sans mutant, puis chaque mutant. Sort avec le code du passage.
 */
export async function jouerLesMutants(
  mutants: Mutant[],
  { needsDatabase }: { needsDatabase: Set<string> },
): Promise<never> {
  const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
  const only = process.argv
    .slice(2)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const chosen = mutants
    .map((mutant, index) => ({ ...mutant, n: index + 1 }))
    .filter((mutant) => only.length === 0 || only.includes(mutant.n));
  /*
   * Sans base, un mutant se mesure sur ses suites sans base, s'il en a ; ceux qui n'ont qu'une suite
   * d'intégration sont annoncés non mesurés.
   */
  const measured = chosen
    .map((mutant) => ({
      ...mutant,
      suites: database
        ? mutant.suites
        : mutant.suites.filter((suite) => !needsDatabase.has(suite)),
    }))
    .filter((mutant) => mutant.suites.length > 0);

  // Chaque texte à muter, une fois exactement, avant de lancer quoi que ce soit.
  for (const mutant of measured) {
    const text = readFileSync(join(ROOT, mutant.file), "utf8");
    const count = text.split(mutant.from).length - 1;
    if (count !== 1) {
      console.error(
        `${mutant.n}. ${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
  }

  // Les suites passent sans mutant : un mutant « tué » par une suite déjà rouge ne prouve rien.
  for (const suite of new Set(measured.flatMap((mutant) => mutant.suites))) {
    const run = await runSuites([suite]);
    if (!run.ok) {
      console.error(`${suite} échoue sans mutant : rien à mesurer.`);
      process.exit(1);
    }
  }

  const results: { killed: boolean }[] = [];
  for (const mutant of measured) {
    const path = join(ROOT, mutant.file);
    const original = readFileSync(path);
    // Posé avant d'écrire : un signal reçu dès l'écriture rend le fichier.
    enCours.rendre = () => writeFileSync(path, original);
    try {
      writeFileSync(
        path,
        original.toString("utf8").replace(mutant.from, mutant.to),
      );
      const run = await runSuites(mutant.suites);
      const killed = run.failedTests > 0;
      results.push({ killed });
      // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
      const par = run.failedSuites.length
        ? ` (${run.failedTests} en échec : ${run.failedSuites.map((suite) => suite.split("/").at(-1)).join(", ")})`
        : "";
      console.log(
        `${killed ? "tué    " : "SURVIT "} ${String(mutant.n).padStart(2)}. [${mutant.group}] ${mutant.name}${killed ? par : ""}`,
      );
    } finally {
      enCours.rendre();
      enCours.rendre = undefined;
    }
    if (!readFileSync(path).equals(original)) {
      console.error(`${mutant.file} n'a pas été rendu tel quel.`);
      process.exit(1);
    }
  }

  const unmeasured = chosen.filter(
    (mutant) => !measured.some((kept) => kept.n === mutant.n),
  );
  for (const mutant of unmeasured) {
    console.log(
      `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
    );
  }
  const survivors = results.filter((result) => !result.killed);
  console.log(
    `\n${results.length - survivors.length}/${results.length} mutants tués${unmeasured.length ? `, ${unmeasured.length} non mesurés` : ""}.`,
  );
  process.exit(survivors.length === 0 && unmeasured.length === 0 ? 0 : 1);
}
