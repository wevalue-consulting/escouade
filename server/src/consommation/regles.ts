// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le budget de jetons d'un déploiement, lu dans l'environnement au démarrage (#69).
 *
 * Comme les plafonds de délégation (`BOT_HANDOFF_*`) : une valeur mal écrite empêche le démarrage,
 * au lieu de retomber sur un défaut qui laisserait croire qu'un plafond est posé. Sans variable, il
 * n'y a aucun plafond et tout tour est admis : le comportement d'avant cette fonction.
 */
export type ReglesConsommation = {
  /**
   * Jetons (entrée et sortie) qu'une personne peut consommer sur 24 heures glissantes, tous
   * collègues IA confondus. `null` : aucun plafond.
   */
  plafondJournalier: number | null;
  /**
   * Ce que devient un tour dont Escouade ne mesurera pas les jetons (un collègue IA sur un agent
   * externe) : admis, et compté zéro ; ou refusé avant de partir. Admis par défaut.
   */
  usageInconnu: "autoriser" | "refuser";
};

export const SANS_REGLE: ReglesConsommation = {
  plafondJournalier: null,
  usageInconnu: "autoriser",
};

export const VARIABLE_PLAFOND = "BOT_DAILY_TOKEN_BUDGET";
export const VARIABLE_INCONNU = "BOT_UNMETERED_TURNS";

export function reglesConsommation(
  environment: Record<string, string | undefined>,
): ReglesConsommation {
  const brut = environment[VARIABLE_PLAFOND]?.trim();
  let plafondJournalier: number | null = null;
  if (brut) {
    const valeur = Number(brut);
    if (!Number.isSafeInteger(valeur) || valeur < 0)
      throw new Error(
        `${VARIABLE_PLAFOND} doit être un nombre entier de jetons, zéro ou plus`,
      );
    // Zéro, comme l'absence : pas de plafond. Un plafond de zéro jeton serait un interrupteur
    // déguisé, et couper les collègues IA se fait par la capacité « Utiliser les collègues IA ».
    plafondJournalier = valeur === 0 ? null : valeur;
  }
  const inconnu = environment[VARIABLE_INCONNU]?.trim().toLowerCase();
  if (inconnu && inconnu !== "allow" && inconnu !== "refuse")
    throw new Error(`${VARIABLE_INCONNU} doit valoir allow ou refuse`);
  return {
    plafondJournalier,
    usageInconnu: inconnu === "refuse" ? "refuser" : "autoriser",
  };
}
