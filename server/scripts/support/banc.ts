// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : ce que les bancs de mutants partagent sans effet de bord, pour que les tests
 * puissent l'importer. Le lanceur lui-même est dans `mutants.ts`, qui pose à l'import ses écouteurs
 * de signaux : un test qui l'importerait les poserait sur le lanceur de tests.
 *
 * DEUX RÈGLES.
 * - Chaque texte à muter, de chaque mutant, mesuré ou non, se trouve une fois exactement dans son
 *   fichier, et le mutant change quelque chose. C'est vérifié avant de lancer la moindre suite
 *   ({@link textesQuiNeSAppliquentPas}). Les bancs ne le vérifiaient qu'au fil de l'eau, et seulement
 *   pour les mutants mesurés : sans base, un texte devenu introuvable dans une suite d'intégration ne
 *   se voyait pas.
 * - Chaque suite lancée a une borne ({@link borneDuLancement}). Bun 1.4.3 n'arrête, avec `--timeout`,
 *   ni une boucle synchrone ni une boucle de microtâches : un mutant qui en fait tourner une bloquait
 *   le banc sans fin. Au-delà de la borne, la suite est arrêtée avec son groupe, et le mutant compte
 *   comme tué : la suite n'a pas rendu la main, elle ne l'a donc pas laissé passer.
 *
 * Escouade (#495) : un mutant qui rend un fichier illisible ne dit rien des tests. Il n'est compté ni
 * tué ni survivant : il est INVALIDE, et le banc échoue. Une erreur de syntaxe se voit avant toute
 * suite, en analysant le fichier muté ({@link erreurDAnalyse}, appelée par
 * {@link textesQuiNeSAppliquentPas}). Escouade (#517) : cette analyse compile aussi le module avec
 * JavaScriptCore, sans l'exécuter, et voit donc une expression régulière littérale invalide ou un
 * `delete` interdit en mode strict, au contrôle à sec comme au passage entier. Une erreur d'import ne
 * se voit qu'au chargement : le banc la lit dans ce que bun écrit hors de tout test
 * ({@link erreursDeChargement}).
 */
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { SourceTextModule } from "node:vm";

/** Un mutant, tel que le contrôle des textes le lit. */
export type TexteAMuter = {
  /** Ce que le banc affiche pour ce mutant. */
  nom: string;
  /** Le fichier muté, en chemin absolu. */
  chemin: string;
  /** Les remplacements, appliqués dans l'ordre : chacun cherche dans le texte que le précédent a laissé. */
  edits: readonly (readonly [from: string, to: string])[];
};

/** Escouade (#495) : le chargeur de bun d'un fichier de code, d'après son extension. */
const CHARGEURS: Readonly<Record<string, "ts" | "tsx" | "jsx">> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "jsx",
  ".mjs": "jsx",
  ".cjs": "jsx",
  ".jsx": "jsx",
};

const transpileurs = new Map<string, Bun.Transpiler>();

/**
 * Escouade (#495) : ce qui empêche bun d'analyser ce texte, dit en une phrase, ou rien.
 *
 * Le texte est analysé avec le chargeur de son extension (`.ts`, `.tsx`, `.js`…), par le même
 * analyseur que celui de bun au chargement, sans être exécuté. Les macros de bun sont refusées :
 * une macro s'exécuterait pendant l'analyse, et un texte qui en appelle une est donc illisible ici.
 * Un fichier d'une autre extension (Markdown, SQL, texte) n'est pas analysé : la réponse est
 * toujours rien.
 *
 * Escouade (#517) : cet analyseur ne vérifie ni les expressions régulières littérales ni les règles
 * du mode strict, que JavaScriptCore applique en compilant le module. Le JavaScript qu'il rend est
 * donc compilé à son tour (`SourceTextModule` de `node:vm`) : JavaScriptCore l'analyse sans le lier ni
 * l'exécuter. Aucune ligne du fichier ne tourne, aucun import n'est suivi, pas même celui d'une
 * macro : une erreur d'import ne se voit qu'au chargement ({@link erreursDeChargement}).
 *
 * Escouade (#542) : ce qui est compilé l'est comme un module ES, donc en mode strict. Un fichier
 * CommonJS (`.cjs`, ou un `.js` sans `import` ni `export`) que seul le mode relâché accepte serait dit
 * illisible à tort. Aucun banc n'en mute aujourd'hui ; le premier qui le fera devra le traiter ici.
 */
export function erreurDAnalyse(
  chemin: string,
  texte: string,
): string | undefined {
  const chargeur = CHARGEURS[extname(chemin).toLowerCase()];
  if (!chargeur) return undefined;
  let transpileur = transpileurs.get(chargeur);
  if (!transpileur) {
    transpileur = new Bun.Transpiler({
      loader: chargeur,
      // Escouade (#517) : sans cette option, une macro (`import … with { type: "macro" }`) charge
      // son module et s'exécute pendant l'analyse. Avec elle, bun la refuse (« Macros are
      // disabled ») sans rien exécuter. bun-types ne type ce champ que comme une table de macros.
      macro: false as unknown as Bun.TranspilerOptions["macro"],
    });
    transpileurs.set(chargeur, transpileur);
  }
  let javascript: string;
  try {
    javascript = transpileur.transformSync(texte);
  } catch (error) {
    // Bun lève un `BuildMessage`, qui n'est pas une `Error` : son message et sa position.
    const { message, position } = (error ?? {}) as {
      message?: unknown;
      position?: { line?: unknown; column?: unknown } | null;
    };
    const phrase =
      typeof message === "string" && message ? message : String(error);
    return typeof position?.line === "number"
      ? `${phrase} (ligne ${position.line}, colonne ${position.column})`
      : phrase;
  }
  try {
    // Compilé seulement : ni lié, ni évalué.
    new SourceTextModule(javascript);
    return undefined;
  } catch (error) {
    return `${String(error)} (à la compilation du module)`;
  }
}

/**
 * Ce qui empêche des mutants de s'appliquer, une phrase par problème, ou rien.
 *
 * Un texte absent ou présent plusieurs fois, un mutant qui ne change rien, un fichier illisible. Les
 * fins de ligne d'une copie de travail en CRLF (Windows, `core.autocrlf`) sont prises en compte : le
 * texte y est cherché avec les mêmes. Le remplacement passe par une fonction, pour qu'un `$&` ou un
 * `$1` du texte de remplacement reste tel quel.
 *
 * Escouade (#495) : un mutant dont le fichier muté ne s'analyse plus est INVALIDE ({@link
 * erreurDAnalyse}). Il n'est signalé que si le fichier d'origine, lui, s'analyse : un écart entre cet
 * analyseur et le chargement réel ne fabrique pas de faux invalide.
 */
export function textesQuiNeSAppliquentPas(
  mutants: readonly TexteAMuter[],
): string[] {
  const problemes: string[] = [];
  for (const mutant of mutants) {
    let original: string;
    try {
      original = readFileSync(mutant.chemin, "utf8");
    } catch {
      problemes.push(`${mutant.nom} : ${mutant.chemin} ne se lit pas.`);
      continue;
    }
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    let mute = original;
    let applique = true;
    for (const [from, to] of mutant.edits) {
      const texte = from.replace(/\r?\n/g, eol);
      const fois = mute.split(texte).length - 1;
      if (fois !== 1) {
        problemes.push(
          `${mutant.nom} : le texte à muter apparaît ${fois} fois dans ${mutant.chemin} : ${JSON.stringify(from).slice(0, 120)}`,
        );
        applique = false;
        break;
      }
      mute = mute.replace(texte, () => to.replace(/\r?\n/g, eol));
    }
    if (!applique) continue;
    if (mute === original) {
      problemes.push(`${mutant.nom} : le mutant ne change rien.`);
      continue;
    }
    // Escouade (#495) : l'original n'est analysé que si le fichier muté ne s'analyse pas.
    const erreur = erreurDAnalyse(mutant.chemin, mute);
    if (
      erreur !== undefined &&
      erreurDAnalyse(mutant.chemin, original) === undefined
    )
      problemes.push(
        `${mutant.nom} : INVALIDE, le fichier muté ne s'analyse plus : ${erreur}.`,
      );
  }
  return problemes;
}

/**
 * Les erreurs de chargement de bun 1.4.3, relevées le 7 décembre 2026 (#495) : celles d'import, puis
 * l'expression régulière invalide.
 */
const ERREUR_DE_CHARGEMENT =
  /^(?:SyntaxError: (?:Export named '.*' not found in module |Missing '.*' export in module |export '.*' not found in |Invalid regular expression)|error: Cannot find (?:module|package) ')/;

/**
 * Escouade (#495) : les erreurs de chargement que bun écrit hors de tout test, une ligne par erreur.
 *
 * Quand un fichier de test ne se charge pas, bun 1.4.3 n'en lance aucun test : il écrit l'erreur
 * entre une ligne `# Unhandled error between tests` et une ligne de tirets, sans ligne `(fail)`
 * nommée. N'en sont retenues que deux sortes d'erreurs, telles que bun les écrit :
 * - une erreur d'import : module ou paquet introuvable, nom importé ou réexporté absent du module ;
 * - une expression régulière invalide (`SyntaxError: Invalid regular expression`). Depuis #517,
 *   {@link erreurDAnalyse} voit une expression littérale avant toute suite ; reste celle d'un
 *   `new RegExp` exécuté au chargement : le module ne se charge pas davantage.
 *
 * Sont laissées de côté :
 * - une autre erreur de syntaxe : {@link erreurDAnalyse} voit avant toute suite celles de
 *   l'analyseur de bun et celles de la compilation par JavaScriptCore ;
 * - une autre erreur levée au chargement par le code lui-même, ou dans un `describe` : le fichier se
 *   lit, c'est son exécution qui échoue ;
 * - toute erreur écrite par un test nommé, même une `SyntaxError` (`JSON.parse`) : ce test a échoué,
 *   il a tué le mutant.
 */
export function erreursDeChargement(sortie: string): string[] {
  const erreurs: string[] = [];
  const lignes = sortie.split(/\r?\n/);
  const tirets = (ligne: string | undefined) =>
    /^-{3,}$/.test(ligne?.trim() ?? "");
  for (let i = 0; i < lignes.length; i++) {
    if (lignes[i]?.trim() !== "# Unhandled error between tests") continue;
    if (!tirets(lignes[i + 1])) continue;
    let j = i + 2;
    for (; j < lignes.length && !tirets(lignes[j]); j++) {
      const ligne = lignes[j]?.trim() ?? "";
      if (ERREUR_DE_CHARGEMENT.test(ligne)) erreurs.push(ligne);
    }
    i = j;
  }
  return erreurs;
}

/**
 * Escouade (#517) : les numéros de mutants donnés en arguments, dans leur ordre : les entiers
 * strictement positifs, le reste ignoré. Un mutant a pour numéro sa place dans son banc, à partir de 1.
 * Aucun numéro : tous les mutants.
 */
export function numerosDemandes(argumentsDuBanc: readonly string[]): number[] {
  return argumentsDuBanc
    .map(Number)
    .filter((numero) => Number.isInteger(numero) && numero > 0);
}

/**
 * Escouade (#364) : le contrôle à sec, demandé par `BANC_A_SEC=1`. Le banc vérifie les textes de
 * tous ses mutants, dit combien s'appliquent, et s'arrête sans lancer la moindre suite : c'est ce que
 * `server/tests/bancs-mutants-a-sec.test.ts` fait de chaque banc, à chaque passage de la CI. Une PR
 * qui change une ligne qu'un mutant cherche le voit donc tout de suite, et met le banc à jour.
 */
export function bancASec(
  environment: Record<string, string | undefined> = process.env,
): boolean {
  return environment.BANC_A_SEC?.trim() === "1";
}

/** La ligne que le contrôle à sec écrit quand tous les textes s'appliquent, et que son test attend. */
export function ligneASec(mutants: number): string {
  return `contrôle à sec : ${mutants} mutant${mutants > 1 ? "s" : ""}, chaque texte s'applique une fois ; aucune suite lancée.`;
}

/** La borne la plus courte d'un lancement : dix minutes, comme l'ancienne borne du banc commun. */
export const BORNE_MINIMALE_MS = 10 * 60 * 1000;

/** Une suite qui prend plus d'une minute sans mutant a une borne de dix fois sa durée. */
export const FACTEUR_DE_BORNE = 10;

/**
 * La borne d'un lancement, en millisecondes.
 *
 * `BANC_BORNE_MS`, quand elle vaut un entier positif, l'emporte : c'est ce que les tests du banc
 * posent pour ne pas attendre dix minutes. Sinon, dix minutes, ou dix fois la durée de la même suite
 * sans mutant si c'est plus long. La borne protège d'une boucle sans fin, pas d'un mutant lent : un
 * mutant qui ne fait que ralentir une suite qui finit par passer survit. Elle est donc large, parce
 * qu'un délai dépassé compte comme tué, et qu'une borne trop courte fabriquerait de faux tués.
 */
export function borneDuLancement(
  dureeSansMutantMs: number | undefined,
  environment: Record<string, string | undefined> = process.env,
): number {
  const demandee = Number(environment.BANC_BORNE_MS?.trim());
  if (Number.isInteger(demandee) && demandee > 0) return demandee;
  return Math.max(
    BORNE_MINIMALE_MS,
    FACTEUR_DE_BORNE * (dureeSansMutantMs ?? 0),
  );
}
