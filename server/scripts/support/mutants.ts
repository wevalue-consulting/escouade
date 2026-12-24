// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#207) : le banc commun des scripts de mutants (`mutants-chaine.ts`,
 * `mutants-vigilance.ts`).
 *
 * Chaque mutant remplace un texte dans un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test nommé de ces suites échoue
 * (une ligne `(fail)` de bun) : une erreur hors d'un test ne le tue jamais, bien que bun la compte
 * dans « fail ». Depuis #495, un fichier qui ne se charge plus rend le mutant INVALIDE (plus bas) ;
 * une autre erreur hors d'un test, un plantage du code muté au chargement par exemple, ne compte pas.
 *
 * Escouade (#495) : un mutant qui rend un fichier illisible n'est compté ni tué ni survivant : il est
 * INVALIDE, et le passage échoue.
 * - Une erreur de syntaxe que l'analyseur de bun voit arrête le banc avant toute suite, avec les
 *   textes qui ne s'appliquent pas ({@link verifierLesTextes}).
 * - Une erreur d'import, et une expression régulière invalide (que cet analyseur ne vérifie pas), se
 *   lisent dans ce que bun écrit hors de tout test (`erreursDeChargement`, dans `banc.ts`). Elles
 *   l'emportent sur un test en échec dans une autre suite.
 *
 * Escouade (#517) : l'analyse compile aussi le module avec JavaScriptCore, sans l'exécuter ; une
 * expression régulière littérale invalide est donc vue avant toute suite. Les douze bancs qui lancent
 * leurs suites eux-mêmes ({@link lancerSuite}) les jugent par {@link jugerLeLancement} et comptent par
 * {@link bilanDesMutants} : un fichier qui ne se charge plus y rend aussi le mutant INVALIDE, au lieu
 * d'un faux « tué ». `server/tests/bancs-mutants-structure.test.ts` le vérifie.
 *
 * Le passage sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît pas une
 * fois exactement, si un fichier n'est pas rendu tel quel, si un mutant est invalide ou s'il survit.
 * Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés non
 * mesurés, et le passage sort en erreur.
 *
 * Escouade (#354) : les textes de TOUS les mutants, mesurés ou non, sont vérifiés avant la première
 * suite ({@link verifierLesTextes}), et chaque suite a une borne ({@link lancerSuite}) : au-delà, elle
 * est arrêtée avec son groupe et le mutant compte comme tué, affiché « tué (délai) ». Les bancs qui
 * lancent leurs suites eux-mêmes passent par les mêmes fonctions (`mutants-lasuite.ts` et les autres) :
 * `server/tests/bancs-mutants-structure.test.ts` le vérifie. Depuis #364, tous les bancs le font.
 *
 * Escouade (#364) : `BANC_A_SEC=1` arrête le banc juste après le contrôle des textes, sans suite
 * (`bancASec`, dans `banc.ts`) ; une suite lancée avant ce contrôle fait alors échouer le banc.
 * `server/tests/bancs-mutants-a-sec.test.ts` lance ainsi chaque banc à chaque passage de la CI.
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
import {
  bancASec,
  borneDuLancement,
  erreursDeChargement,
  ligneASec,
  numerosDemandes,
  type TexteAMuter,
  textesQuiNeSAppliquentPas,
} from "./banc";

export { numerosDemandes, type TexteAMuter } from "./banc";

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

const SIGNAUX = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

/** Ce qui est en cours : la suite qui tourne, et le fichier muté à rendre. */
const enCours: { suite?: ChildProcess; rendre?: () => void } = {};

function tuer(suite: ChildProcess | undefined): void {
  if (!suite?.pid) return;
  try {
    // Le groupe entier : la suite lancée en tête de son propre groupe (`detached`). Même quand la
    // suite est déjà sortie (#354) : un petit-enfant qui garde ses sorties ouvertes retiendrait sinon
    // la fin du lancement au-delà de sa borne.
    process.kill(-suite.pid, "SIGKILL");
  } catch {
    if (suite.exitCode === null) suite.kill("SIGKILL");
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

/** Ce qu'a donné une suite lancée par {@link lancerSuite}. */
export type Lancement = {
  /** Code de sortie 0, sans que la borne ait été atteinte. */
  ok: boolean;
  /** La suite a dépassé sa borne, et elle a été arrêtée avec son groupe. */
  borneAtteinte: boolean;
  /** Sa sortie standard et sa sortie d'erreur, mêlées dans l'ordre d'arrivée. */
  sortie: string;
  /**
   * Escouade (#517) : les fichiers qui ne se chargent plus, tels que bun les écrit hors de tout test
   * (`erreursDeChargement`, dans `banc.ts`). Lus une fois ici, pour tous les bancs.
   */
  erreursDeChargement: string[];
};

/** La durée de chaque suite quand elle a passé pour la première fois : sans mutant (voir plus bas). */
const dureesSansMutant = new Map<string, number>();

/**
 * Escouade (#354) : lance `bun <args>` depuis `cwd`, avec une borne.
 *
 * La suite tourne en tête de son propre groupe (`detached`), attendue sans bloquer : un signal reçu
 * par le banc l'arrête avec son groupe et rend le fichier muté (plus haut). Au-delà de sa borne
 * (`borneDuLancement`, dans `banc.ts`), elle est arrêtée de même, petits-enfants compris, et le
 * lancement revient avec `borneAtteinte` : le banc compte alors le mutant comme tué, et une suite qui
 * dépasse sa borne sans mutant fait échouer le banc comme une suite rouge.
 *
 * La borne d'une suite se règle sur sa durée sans mutant : la première fois qu'une suite passe, c'est
 * le passage sans mutant, que chaque banc fait avant le premier mutant.
 */
export function lancerSuite(
  args: string[],
  { cwd = ROOT }: { cwd?: string } = {},
): Promise<Lancement> {
  /*
   * Escouade (#364) : au contrôle à sec, {@link verifierLesTextes} arrête le banc avant toute suite.
   * Une suite lancée quand même vient d'un banc qui en lance une avant de vérifier ses textes : il
   * échoue, plutôt que de faire tourner ses suites dans le test qui le contrôle.
   */
  if (bancASec()) {
    console.error(
      `contrôle à sec : bun ${args.join(" ")} allait être lancé avant le contrôle des textes.`,
    );
    process.exit(1);
  }
  const cle = `${cwd}\0${args.join("\0")}`;
  const borne = borneDuLancement(dureesSansMutant.get(cle));
  const debut = Date.now();
  return new Promise((resolve) => {
    const suite = spawn(process.execPath, args, {
      cwd,
      // En tête de son propre groupe : un Ctrl-C ne l'atteint pas, le banc l'arrête lui-même.
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    enCours.suite = suite;
    let sortie = "";
    suite.stdout?.on("data", (chunk) => {
      sortie += chunk;
    });
    suite.stderr?.on("data", (chunk) => {
      sortie += chunk;
    });
    let borneAtteinte = false;
    const delai = setTimeout(() => {
      borneAtteinte = true;
      console.error(
        `  borne de ${Math.round(borne / 1000)} s atteinte : bun ${args.join(" ")} arrêté avec son groupe.`,
      );
      tuer(suite);
    }, borne);
    suite.on("close", (code) => {
      clearTimeout(delai);
      if (enCours.suite === suite) enCours.suite = undefined;
      const ok = code === 0 && !borneAtteinte;
      if (ok && !dureesSansMutant.has(cle))
        dureesSansMutant.set(cle, Date.now() - debut);
      resolve({
        ok,
        borneAtteinte,
        sortie,
        erreursDeChargement: erreursDeChargement(sortie),
      });
    });
  });
}

/**
 * Lance les suites ; `failedTests` compte les tests nommés en échec, `ok` dit si la commande a
 * réussi, et `failedSuites` nomme les suites où un test a échoué (bun écrit le nom du fichier
 * avant ses tests). Escouade (#495) : `erreursDeChargement` dit les fichiers qui ne se chargent plus.
 */
export async function runSuites(suites: string[]): Promise<{
  ok: boolean;
  failedTests: number;
  failedSuites: string[];
  borneAtteinte: boolean;
  erreursDeChargement: string[];
}> {
  const run = await lancerSuite(["test", ...suites]);
  let failedTests = 0;
  const failedSuites = new Set<string>();
  let current: string | undefined;
  for (const line of run.sortie.split("\n")) {
    const header = suites.find((name) => line.trim() === `${name}:`);
    if (header) current = header;
    else if (estUnTestNommeEnEchec(line)) {
      failedTests++;
      if (current) failedSuites.add(current);
    }
  }
  return {
    ok: run.ok,
    failedTests,
    failedSuites: [...failedSuites],
    borneAtteinte: run.borneAtteinte,
    erreursDeChargement: run.erreursDeChargement,
  };
}

/**
 * Escouade (#354) : écrit le fichier muté, fait `travail`, puis rend le fichier tel qu'il était, même
 * si `travail` lève. Un signal reçu entre-temps le rend aussi, et arrête la suite (plus haut) : c'est
 * ce qui remplace, dans les bancs qui lancent leurs suites eux-mêmes, leur ancien
 * `process.once("SIGINT", restore)`, qui ne rendait la main qu'après la suite.
 */
export async function avecLeFichierMute<T>(
  chemin: string,
  original: string | Buffer,
  mute: string,
  travail: () => Promise<T>,
): Promise<T> {
  return avecLesFichiersMutes([{ chemin, original, mute }], travail);
}

/**
 * Escouade (#364) : {@link avecLeFichierMute} pour un mutant qui change plusieurs fichiers
 * (`mutants-apprentissage.ts`, `mutants-consultation.ts`) : une entrée par fichier, avec son texte
 * muté final. Tous sont rendus, même si `travail` lève, et un signal reçu entre-temps les rend tous.
 */
export async function avecLesFichiersMutes<T>(
  fichiers: readonly {
    chemin: string;
    original: string | Buffer;
    mute: string;
  }[],
  travail: () => Promise<T>,
): Promise<T> {
  const rendre = () => {
    for (const { chemin, original } of fichiers)
      writeFileSync(chemin, original);
  };
  // Posé avant d'écrire : un signal reçu dès la première écriture rend tout.
  enCours.rendre = rendre;
  try {
    for (const { chemin, mute } of fichiers) writeFileSync(chemin, mute);
    return await travail();
  } finally {
    rendre();
    enCours.rendre = undefined;
  }
}

/**
 * Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, se trouve une fois exactement et
 * change quelque chose ; sinon le banc s'arrête, avant toute suite, en nommant chaque mutant qui ne
 * s'applique pas (`textesQuiNeSAppliquentPas`, dans `banc.ts`).
 */
export function verifierLesTextes(mutants: readonly TexteAMuter[]): void {
  const problemes = textesQuiNeSAppliquentPas(mutants);
  if (problemes.length === 0) {
    // Escouade (#364) : au contrôle à sec (`BANC_A_SEC=1`), le banc s'arrête ici, sans suite.
    if (bancASec()) {
      console.log(ligneASec(mutants.length));
      process.exit(0);
    }
    return;
  }
  for (const probleme of problemes) console.error(probleme);
  console.error(
    `\n${problemes.length} mutant${problemes.length > 1 ? "s ne s'appliquent" : " ne s'applique"} pas : banc arrêté avant toute suite.`,
  );
  process.exit(1);
}

/** Escouade (#495) : ce que le passage dit d'un mutant mesuré. */
export type Verdict = "tué" | "survit" | "invalide";

/** Sa colonne, de même largeur pour les trois. */
export const AFFICHE: Record<Verdict, string> = {
  tué: "tué     ",
  survit: "SURVIT  ",
  invalide: "INVALIDE",
};

/**
 * Escouade (#517) : un verdict, et pour un mutant invalide, la première erreur de chargement. Escouade
 * (#542) : `horsTest` dit qu'une suite a échoué sans qu'aucun test nommé n'échoue : le mutant survit,
 * et la même suite sans mutant n'est pas verte ({@link sansEchec}).
 */
export type Jugement = {
  verdict: Verdict;
  chargement?: string;
  horsTest?: true;
};

/**
 * Escouade (#517) : ce qu'un lancement dit du mutant, pour les bancs qui jugent eux-mêmes (ceux qui
 * appellent {@link lancerSuite} sans passer par {@link jouerLesMutants}).
 *
 * - **invalide** : un fichier ne se charge plus (`erreursDeChargement`), que la suite ait échoué ou
 *   non. Ces bancs le comptaient tué, puisque la suite sortait en erreur.
 * - **tué** : un test nommé a échoué, ou la borne est atteinte. Escouade (#542) : la règle du banc
 *   commun. Ces bancs comptaient aussi une erreur levée hors de tout test ; mesuré le 24 décembre
 *   2026 sur les treize bancs concernés, aucun verdict ne tenait à cet écart.
 * - **survit** : aucun test nommé n'a échoué. `horsTest` dit que la suite a échoué quand même.
 */
export function jugerLeLancement(run: Lancement): Jugement {
  const [chargement] = run.erreursDeChargement;
  if (chargement !== undefined) return { verdict: "invalide", chargement };
  if (run.borneAtteinte || testsNommesEnEchec(run.sortie).length > 0)
    return { verdict: "tué" };
  return run.ok ? { verdict: "survit" } : { verdict: "survit", horsTest: true };
}

/**
 * Escouade (#542) : ce qu'un banc exige de chaque suite avant son premier mutant : elle passe, sans
 * erreur hors d'un test non plus. Un mutant « tué » par une suite déjà rouge ne prouve rien.
 */
export function sansEchec(jugement: Jugement): boolean {
  return jugement.verdict === "survit" && !jugement.horsTest;
}

/** Les lignes `(fail)` des tests nommés en échec, telles que bun les écrit. */
function testsNommesEnEchec(sortie: string): string[] {
  return sortie.split("\n").filter(estUnTestNommeEnEchec);
}

function estUnTestNommeEnEchec(ligne: string): boolean {
  return ligne.startsWith("(fail) ") && !ligne.startsWith("(fail) (unnamed)");
}

/**
 * Escouade (#542) : plusieurs suites pour un même mutant, lancées dans l'ordre, et leur verdict commun.
 *
 * - **invalide** dès qu'une suite le dit, et les suivantes ne sont pas lancées : un fichier qui ne se
 *   charge plus ne dit rien des tests, même si une suite d'avant a échoué ;
 * - **tué** si une suite au moins l'a tué et qu'aucune ne le dit invalide. Les suites d'après tournent
 *   donc encore : s'arrêter au premier échec cachait un fichier qui ne se charge plus dans la suivante ;
 * - **survit** sinon.
 */
export async function jugerLesSuites(
  suites: readonly (() => Promise<Jugement>)[],
): Promise<Jugement> {
  let retenu: Jugement = { verdict: "survit" };
  for (const juger of suites) {
    const lu = await juger();
    if (lu.verdict === "invalide") return lu;
    if (lu.verdict === "tué" || (lu.horsTest && retenu.verdict !== "tué"))
      retenu = lu;
  }
  return retenu;
}

/**
 * Escouade (#542) : les mutants que le passage doit jouer, chacun avec son numéro (sa place dans le
 * banc, à partir de 1) : ceux dont les numéros sont donnés en arguments, tous sinon.
 *
 * Un argument qui n'est pas le numéro d'un mutant arrête le banc avant toute suite. Ignoré, il lançait
 * tous les mutants à la place du seul demandé ; et un numéro trop grand n'en jouait aucun, et passait.
 */
export function mutantsDemandes<M extends object>(
  mutants: readonly M[],
  argumentsDuBanc: readonly string[] = process.argv.slice(2),
): (M & { n: number })[] {
  const inconnus = argumentsDuBanc.filter((argument) => {
    const [numero] = numerosDemandes([argument]);
    return numero === undefined || numero > mutants.length;
  });
  if (inconnus.length > 0) {
    console.error(
      `${inconnus.join(", ")} : pas un numéro de mutant de ce banc (de 1 à ${mutants.length}). Rien n'est lancé.`,
    );
    process.exit(1);
  }
  const demandes = numerosDemandes(argumentsDuBanc);
  return mutants
    .map((mutant, index) => ({ ...mutant, n: index + 1 }))
    .filter(({ n }) => demandes.length === 0 || demandes.includes(n));
}

/** Escouade (#517) : la ligne d'un mutant, avec l'erreur de chargement d'un mutant invalide. */
export function ligneDuJugement(jugement: Jugement, nom: string): string {
  const precision =
    jugement.chargement ??
    (jugement.horsTest ? "la suite échoue, mais aucun test nommé" : undefined);
  return `${AFFICHE[jugement.verdict]} ${nom}${precision ? ` (${precision})` : ""}`;
}

/**
 * Escouade (#517) : le compte final d'un passage, et son code de sortie. Un mutant invalide n'est
 * compté ni tué ni survivant (#495) ; sans invalide, la ligne est celle d'avant, octet pour octet.
 * Escouade (#542) : un passage qui n'a joué ni annoncé aucun mutant sort en erreur : il ne prouve rien.
 */
export function bilanDesMutants(
  verdicts: readonly Verdict[],
  nonMesures = 0,
): 0 | 1 {
  const compte = (verdict: Verdict) =>
    verdicts.filter((lu) => lu === verdict).length;
  const tues = compte("tué");
  const survivants = compte("survit");
  const invalides = compte("invalide");
  console.log(
    `\n${tues}/${tues + survivants} mutants tués${invalides ? `, ${invalides} invalide${invalides > 1 ? "s" : ""}` : ""}${nonMesures ? `, ${nonMesures} non mesurés` : ""}.`,
  );
  if (invalides)
    console.error(
      "Un mutant INVALIDE rend un fichier illisible : il ne dit rien des tests, il est à réécrire.",
    );
  if (verdicts.length === 0 && nonMesures === 0) {
    console.error("Aucun mutant joué : ce passage ne prouve rien.");
    return 1;
  }
  return survivants === 0 && invalides === 0 && nonMesures === 0 ? 0 : 1;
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
  const chosen = mutantsDemandes(mutants);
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

  // Chaque texte à muter, mesuré ou non, une fois exactement, avant de lancer quoi que ce soit.
  verifierLesTextes(
    chosen.map((mutant) => ({
      nom: `${mutant.n}. ${mutant.name}`,
      chemin: join(ROOT, mutant.file),
      edits: [[mutant.from, mutant.to]],
    })),
  );

  // Les suites passent sans mutant : un mutant « tué » par une suite déjà rouge ne prouve rien.
  for (const suite of new Set(measured.flatMap((mutant) => mutant.suites))) {
    const run = await runSuites([suite]);
    if (!run.ok) {
      console.error(`${suite} échoue sans mutant : rien à mesurer.`);
      process.exit(1);
    }
  }

  const results: { verdict: Verdict }[] = [];
  for (const mutant of measured) {
    const path = join(ROOT, mutant.file);
    const original = readFileSync(path);
    const run = await avecLeFichierMute(
      path,
      original,
      original.toString("utf8").replace(mutant.from, () => mutant.to),
      () => runSuites(mutant.suites),
    );
    // Escouade (#495) : un fichier qui ne se charge plus ne dit rien des tests, même si l'un d'eux
    // échoue dans une autre suite. Escouade (#354) : une suite arrêtée à sa borne n'a pas laissé
    // passer le mutant.
    const verdict: Verdict =
      run.erreursDeChargement.length > 0
        ? "invalide"
        : run.failedTests > 0 || run.borneAtteinte
          ? "tué"
          : "survit";
    results.push({ verdict });
    // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
    const par =
      verdict === "invalide"
        ? ` (${run.erreursDeChargement[0]})`
        : verdict === "survit"
          ? ""
          : run.borneAtteinte
            ? " (délai)"
            : run.failedSuites.length
              ? ` (${run.failedTests} en échec : ${run.failedSuites.map((suite) => suite.split("/").at(-1)).join(", ")})`
              : "";
    console.log(
      `${AFFICHE[verdict]} ${String(mutant.n).padStart(2)}. [${mutant.group}] ${mutant.name}${par}`,
    );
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
  // Escouade (#495) : un mutant invalide n'est compté ni tué ni survivant.
  process.exit(
    bilanDesMutants(
      results.map((result) => result.verdict),
      unmeasured.length,
    ),
  );
}
