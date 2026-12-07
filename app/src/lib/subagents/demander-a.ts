// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { t } from "@/lib/i18n";
import { withoutUntrustedEnvelope } from "@/lib/plugins/tool-result";

/**
 * Escouade (#127) : le bouton « Demander à <Nom> » de la carte d'une consultation (spec 01, §3).
 *
 * Un spécialiste consulté ne fait que lire. Ce qu'il propose d'écrire, ou la lecture qu'il n'a pas pu
 * faire sans validation, la personne le lui fait faire dans sa propre conversation avec lui, où il a
 * tous ses outils, ses règles d'action et la carte de validation habituelle. Le bouton ouvre cette
 * conversation avec un texte écrit dans la zone de saisie : RIEN N'EST ENVOYÉ tant que la personne ne
 * l'a pas relu et envoyé (risque de la spec : une réponse piégée reprise sans être lue).
 *
 * LE TEXTE NE PASSE JAMAIS PAR L'ADRESSE. Il porte la tâche et la réponse du spécialiste : dans
 * l'adresse, il irait dans l'historique du navigateur et dans les journaux du serveur à chaque
 * rechargement. Il est confié ici, en mémoire, sous l'identifiant de la nouvelle conversation, que
 * `/channel/new` reçoit dans l'état de l'historique (`newConversation`) et lit une fois. Comme
 * `pending-start.ts` : jamais enregistré, perdu au rechargement, rien qu'un autre onglet lirait.
 */

/** La longueur gardée de la tâche et de la réponse, chacune (spec 01, §3). */
export const LONGUEUR_GARDEE = 2000;

/**
 * Le texte coupé à {@link LONGUEUR_GARDEE} caractères, avec « (coupé) » à la fin quand il l'a été.
 *
 * Compté en caractères, pas en unités UTF-16 : une coupe au milieu d'un emoji laisserait un demi
 * caractère. La marque s'ajoute après les 2 000 caractères gardés, sans compter dans ceux-ci.
 */
export function coupe(texte: string, max = LONGUEUR_GARDEE): string {
  const caracteres = Array.from(texte.trim());
  if (caracteres.length <= max) return caracteres.join("");
  return `${caracteres.slice(0, max).join("").trimEnd()} ${t("(coupé)", "(cut)")}`;
}

/**
 * Une phrase du gabarit qui finit par un texte venu d'ailleurs : le point n'est ajouté que s'il n'y
 * a pas déjà une ponctuation de fin. « … pour la rénovation de l'école ?. » se lisait mal.
 */
function fini(texte: string): string {
  return /[.!?…]$/.test(texte) ? texte : `${texte}.`;
}

/** Les trois états de la carte qui portent le bouton, avec ce que chacun écrit (spec 01, §3). */
export type DemandeAuSpecialiste =
  /** Rendue : sa réponse, telle qu'il l'a rendue, sans l'enveloppe écrite pour le collègue qui consulte. */
  | { etat: "rendue"; tache: string; reponse: string }
  /** Arrêtée avant une lecture à valider (`handedBack`) : l'outil, par le nom qu'il connaît. */
  | { etat: "arretee"; tache: string; outil: string }
  /** En échec : délai, quota ou erreur. */
  | { etat: "en-echec"; tache: string };

/**
 * Le texte écrit dans la zone de saisie, au mot près de la spec.
 *
 * Escouade (spec 16, question 13) : il nomme le collègue IA qui a consulté (`consultant`), celui dont
 * le message porte la carte ; « Un collègue IA » quand la carte ne le connaît pas.
 *
 * L'outil d'un arrêt est nommé comme le spécialiste le connaît (`handedBack.tool`, le nom proposé au
 * modèle) : c'est lui qui lira le texte et devra retrouver l'outil parmi les siens. La carte, elle, le
 * nomme pour la personne.
 */
export function texteDemanderA(
  demande: DemandeAuSpecialiste,
  consultant?: string,
): string {
  const tache = fini(coupe(demande.tache));
  const nom = consultant?.trim();
  const consulte = nom
    ? t(
        `${nom} vous a consulté pour cette tâche : ${tache}`,
        `${nom} consulted you on this task: ${tache}`,
      )
    : t(
        `Un collègue IA vous a consulté pour cette tâche : ${tache}`,
        `A Bot consulted you on this task: ${tache}`,
      );
  switch (demande.etat) {
    case "rendue": {
      const reponse = fini(coupe(withoutUntrustedEnvelope(demande.reponse)));
      return t(
        `${consulte} Votre réponse : ${reponse} Faites maintenant ce que vous proposiez.`,
        `${consulte} Your answer: ${reponse} Now do what you proposed.`,
      );
    }
    case "arretee":
      return t(
        `${consulte} Vous vous êtes arrêté avant « ${demande.outil} », qui demande ma validation. Faites-le ici.`,
        `${consulte} You stopped before "${demande.outil}", which needs my approval. Do it here.`,
      );
    case "en-echec":
      return t(
        `${consulte} La consultation n'a pas abouti. Faites-la ici.`,
        `${consulte} The consultation didn't finish. Do it here.`,
      );
  }
}

/** Les textes confiés, par identifiant de nouvelle conversation. Jamais enregistrés. */
const confies = new Map<string, string>();

/** Confier le texte à la nouvelle conversation `conversation`, qui le lira une fois. */
export function confierLeTexte(conversation: string, texte: string): void {
  confies.set(conversation, texte);
}

/**
 * Le texte confié à cette nouvelle conversation ; null s'il n'y en a pas. Lu au rendu, sans effet :
 * React peut rendre une page deux fois, ou en jeter un rendu, avant de l'afficher.
 */
export function lireLeTexte(conversation: string): string | null {
  return confies.get(conversation) ?? null;
}

/**
 * Oublier le texte une fois la nouvelle conversation affichée : Précédent puis Suivant la rouvrent
 * vide, et rien ne reste en mémoire.
 */
export function oublierLeTexte(conversation: string): void {
  confies.delete(conversation);
}
