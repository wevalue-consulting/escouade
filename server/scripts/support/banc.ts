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
 */
import { readFileSync } from "node:fs";

/** Un mutant, tel que le contrôle des textes le lit. */
export type TexteAMuter = {
  /** Ce que le banc affiche pour ce mutant. */
  nom: string;
  /** Le fichier muté, en chemin absolu. */
  chemin: string;
  /** Les remplacements, appliqués dans l'ordre : chacun cherche dans le texte que le précédent a laissé. */
  edits: readonly (readonly [from: string, to: string])[];
};

/**
 * Ce qui empêche des mutants de s'appliquer, une phrase par problème, ou rien.
 *
 * Un texte absent ou présent plusieurs fois, un mutant qui ne change rien, un fichier illisible. Les
 * fins de ligne d'une copie de travail en CRLF (Windows, `core.autocrlf`) sont prises en compte : le
 * texte y est cherché avec les mêmes. Le remplacement passe par une fonction, pour qu'un `$&` ou un
 * `$1` du texte de remplacement reste tel quel.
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
    if (applique && mute === original)
      problemes.push(`${mutant.nom} : le mutant ne change rien.`);
  }
  return problemes;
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
