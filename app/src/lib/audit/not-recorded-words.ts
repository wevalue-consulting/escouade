// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { plural, t } from "@/lib/i18n";

/**
 * Escouade (#522) : ce que la page dit quand un acte est fait, mais que le registre n'a pas pu
 * l'inscrire.
 *
 * La règle : une révocation qui a eu lieu se dit comme faite, même si son registre échoue ; un
 * registre en échec se dit à part, jamais en silence. Le serveur répond donc comme d'un acte réussi,
 * avec `notRecorded` à côté, et chaque inscription manquée est écrite au journal du serveur, sans
 * jeton ni adresse.
 *
 * Retirer une personne ou un connecteur révoque un accès après l'autre, et le registre peut en manquer
 * plusieurs : `notRecorded` est alors un nombre.
 */
export function stepsNotRecorded(count: number): string {
  return t(
    `Le registre n'a pas pu inscrire ${count} ${plural(count, "étape", "étapes")} de ce retrait. ${plural(count, "Elle a", "Elles ont")} bien eu lieu, et le journal du serveur garde ce que le registre n'a pas pu écrire.`,
    `The audit log couldn't record ${count} ${count === 1 ? "step" : "steps"} of this removal. ${count === 1 ? "It" : "They"} did happen, and the server log keeps what the audit log couldn't write.`,
  );
}

/** La révocation d'un identifiant : une seule inscription, faite ou non. */
export function revocationNotRecorded(): string {
  return t(
    "Le registre n'a pas pu inscrire cette révocation : elle a bien eu lieu, et le journal du serveur la garde.",
    "The audit log couldn't record this revocation: it did happen, and the server log keeps it.",
  );
}

/**
 * Escouade (#909, quatrième lot) : un navigateur effacé, le sien ou celui d'un collègue IA. Effacer est un geste
 * d'arrêt : il se fait même quand le registre est en panne, et la page le dit à part.
 */
export function clearNotRecorded(): string {
  return t(
    "Le registre n'a pas pu inscrire cet effacement : il a bien eu lieu, et le journal du serveur le garde.",
    "The audit log couldn't record this clear: it did happen, and the server log keeps it.",
  );
}
