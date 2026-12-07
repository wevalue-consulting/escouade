// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#586, #587) : ce que la ligne `approval.evaluated` garde de la décision de la porte quand
 * l'action confie un texte privé, peut-être à une autre personne.
 *
 * Un module sans dépendance : la porte (./service.ts) l'applique à l'écriture, le lecteur du registre
 * (../audit-partage-prive.ts) aux lignes écrites avant, sans importer la porte, qui importe le
 * registre.
 */
import type { ApprovalPolicyOutcome } from "./types";

/**
 * Escouade (#586) : la seule raison que garde la ligne `approval.evaluated` d'une action dont les
 * arguments portent un texte confié en privé, peut-être à une autre personne (`contenuPourAutrui`).
 * Une phrase fixe, en français comme les raisons du partage privé (proactive/private-share.ts) :
 * seuls l'écran et l'export du registre la lisent.
 */
export const RAISON_NON_GARDEE =
  "Raison non gardée au registre : elle pourrait reprendre un texte privé destiné à une autre personne.";

/**
 * Escouade (#586) : LA DÉCISION DE LA PORTE, SANS AUCUNE PHRASE LIBRE, pour la ligne
 * `approval.evaluated` d'une action `contenuPourAutrui`.
 *
 * Le relecteur automatique lit les arguments de l'action, la tâche d'un relais par exemple, et écrit
 * une raison libre (`review.reason`, reprise dans `reason` quand il décide) qui peut les citer ou les
 * paraphraser ; il est aussi interrogé sans la relecture automatique, sous une règle « Agir si c'est
 * déjà autorisé ». Une raison de la porte peut, elle aussi, nommer ce qu'elle a lu dans les
 * arguments : les sites d'une adresse après un contenu tiers (`naming` dans ./policy.ts), même à
 * côté d'un identifiant de raison fixe. Ni `reason` ni `reasonMore` ne sont donc lus.
 *
 * La ligne est rebâtie sur une liste fermée de champs codés : la décision, la couche qui l'a prise,
 * l'identifiant de sa raison fixe, la règle, la catégorie, la carte fermée ; du relecteur, son
 * verdict, sa pré-autorisation, sa catégorie de sécurité et son échec. La phrase est fixe. Un champ
 * ajouté plus tard à la décision n'entre au registre de ces lignes que s'il est ajouté ici.
 */
export function outcomeAuRegistre(
  outcome: ApprovalPolicyOutcome,
): ApprovalPolicyOutcome {
  const { review } = outcome;
  return {
    behaviour: outcome.behaviour,
    source: outcome.source,
    reason: RAISON_NON_GARDEE,
    ...(outcome.reasonId ? { reasonId: outcome.reasonId } : {}),
    ...(outcome.ruleId ? { ruleId: outcome.ruleId } : {}),
    ...(outcome.kind ? { kind: outcome.kind } : {}),
    ...(outcome.closed ? { closed: true } : {}),
    ...(review
      ? {
          review: {
            verdict: review.verdict,
            preApproved: review.preApproved,
            reason: RAISON_NON_GARDEE,
            ...(review.safety ? { safety: review.safety } : {}),
            ...(review.failedClosed ? { failedClosed: true } : {}),
          },
        }
      : {}),
  };
}
