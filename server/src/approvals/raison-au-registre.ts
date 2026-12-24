// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#586, #587, #620) : ce que la ligne `approval.evaluated` garde de la décision de la porte.
 *
 * Le relecteur automatique lit les arguments de l'action (le corps d'un courriel, le texte d'une
 * page, la tâche d'un relais) et écrit une raison libre qui peut les citer. Or la ligne d'un appel
 * d'application ne garde aucun argument : cette raison était la seule copie du contenu d'un envoi au
 * registre, que lisent les administrateurs, l'export CSV et l'API. La ligne n'en garde donc rien.
 * Le motif d'une règle ou d'une catégorie, une phrase fixe de la porte, reste lisible.
 *
 * Un module qui ne dépend que de `types.ts` : la porte (./service.ts) l'applique à l'écriture, le lecteur du registre
 * (../audit-partage-prive.ts) aux lignes écrites avant, sans importer la porte, qui importe le
 * registre.
 */
import { ACTION_CUT_REASON, type ApprovalPolicyOutcome } from "./types";

/**
 * Escouade (#586) : la seule raison que garde la ligne `approval.evaluated` d'une action dont les
 * arguments portent un texte confié en privé, peut-être à une autre personne (`contenuPourAutrui`).
 * Une phrase fixe, en français comme les raisons du partage privé (proactive/private-share.ts) :
 * seuls l'écran et l'export du registre la lisent.
 */
export const RAISON_NON_GARDEE =
  "Raison non gardée au registre : elle pourrait reprendre un texte privé destiné à une autre personne.";

/**
 * Escouade (#620) : ce que garde la ligne `approval.evaluated` de toute autre action relue (un
 * courriel, une page, un message) à la place de la phrase du relecteur. Fixe et en français, comme
 * `RAISON_NON_GARDEE`.
 */
export const RAISON_ACTION_NON_GARDEE =
  "Raison non gardée au registre : elle pourrait reprendre le contenu de l'action.";

/**
 * Escouade (#586) : LA DÉCISION DE LA PORTE, SANS AUCUNE PHRASE LIBRE.
 *
 * Le relecteur automatique lit les arguments de l'action et écrit une raison libre (`review.reason`,
 * reprise dans `reason` quand il décide) qui peut les citer ou les paraphraser ; il est aussi
 * interrogé sans la relecture automatique, sous une règle « Agir si c'est déjà autorisé ». Une
 * raison de la porte peut, elle aussi, nommer ce qu'elle a lu dans les arguments : les sites d'une
 * adresse après un contenu tiers (`naming` dans ./policy.ts), même à côté d'un identifiant de raison
 * fixe. Ni `reason` ni `reasonMore` ne sont donc lus.
 *
 * La ligne est rebâtie sur une liste fermée de champs codés : la décision, la couche qui l'a prise,
 * l'identifiant de sa raison fixe, la règle, la catégorie, la carte fermée ; du relecteur, son
 * verdict, sa pré-autorisation, sa catégorie de sécurité, son échec et l'action coupée (`cut`, #820). La phrase est fixe. Un champ
 * ajouté plus tard à la décision n'entre au registre de ces lignes que s'il est ajouté ici.
 */
export function outcomeAuRegistre(
  outcome: ApprovalPolicyOutcome,
  phrase: string = RAISON_NON_GARDEE,
): ApprovalPolicyOutcome {
  const { review } = outcome;
  return {
    behaviour: outcome.behaviour,
    source: outcome.source,
    reason: phrase,
    ...(outcome.reasonId ? { reasonId: outcome.reasonId } : {}),
    ...(outcome.ruleId ? { ruleId: outcome.ruleId } : {}),
    ...(outcome.kind ? { kind: outcome.kind } : {}),
    ...(outcome.closed ? { closed: true } : {}),
    ...(review
      ? {
          review: {
            verdict: review.verdict,
            preApproved: review.preApproved,
            reason: phrase,
            ...(review.safety ? { safety: review.safety } : {}),
            ...(review.failedClosed ? { failedClosed: true } : {}),
            ...(review.cut ? { cut: true as const } : {}),
          },
        }
      : {}),
  };
}

/**
 * Escouade (#620) : le motif de la décision (`reason`) est-il la phrase du relecteur ?
 *
 * Oui quand le relecteur a décidé (`source: "auto_review"`) : `decideAction` (./policy.ts) y reprend
 * sa phrase. Oui aussi quand le motif est mot pour mot sa phrase, quel que soit `source` : une ligne
 * d'avant qui l'aurait recopiée ailleurs ne la garde pas. Sinon, le motif est une phrase fixe de la
 * porte, que le relecteur ait parlé ou non : une règle qui demande ou qui autorise, « Agir si c'est
 * déjà autorisé », une catégorie, le réglage par défaut.
 *
 * Escouade (#820) : non pour une action trop longue pour lui (`ACTION_CUT_REASON`) : la porte écrit
 * cette phrase à la place de la sienne, sans rien lire de l'action.
 */
export function motifDuRelecteur(outcome: ApprovalPolicyOutcome): boolean {
  if (outcome.reason === ACTION_CUT_REASON) return false;
  return (
    outcome.source === "auto_review" ||
    (outcome.review !== undefined && outcome.reason === outcome.review.reason)
  );
}

/**
 * Escouade (#620) : une décision relue, sans aucune phrase du relecteur. Elle est rebâtie, avec
 * `RAISON_ACTION_NON_GARDEE` à la place de `review.reason`, toujours, et de `reason` quand c'est la
 * phrase du relecteur (`motifDuRelecteur`). Une phrase fixe de la porte reste : sans elle, l'écran
 * du registre, qui ne lit que `reason`, ne dirait plus pourquoi la porte a demandé.
 */
export function outcomeRelueAuRegistre(
  outcome: ApprovalPolicyOutcome,
): ApprovalPolicyOutcome {
  const rebatie = outcomeAuRegistre(outcome, RAISON_ACTION_NON_GARDEE);
  if (motifDuRelecteur(outcome) || typeof outcome.reason !== "string")
    return rebatie;
  return { ...rebatie, reason: outcome.reason };
}

/**
 * Escouade (#620) : la décision telle que la ligne `approval.evaluated` la garde, pour cette action.
 *
 * - **un texte confié peut-être à une autre personne** (`contenuPourAutrui`, #586) : rebâtie, avec
 *   `RAISON_NON_GARDEE`, que le relecteur ait parlé ou non ;
 * - **un relais vers un collègue IA privé de la même personne** (`ownerOnly`, #587) : entière, comme
 *   `agent.handoff_offered` garde la tâche depuis #560 ;
 * - **toute autre action relue** (le relecteur a parlé : `review`) : rebâtie, sans la phrase du
 *   relecteur (`outcomeRelueAuRegistre`). Le motif d'une règle ou d'une catégorie reste ;
 * - **une action que personne n'a relue** : entière. Sa raison est une phrase de la porte ou d'une
 *   règle.
 */
export function outcomePourLeRegistre(
  outcome: ApprovalPolicyOutcome,
  action: { contenuPourAutrui?: true; ownerOnly?: true },
): ApprovalPolicyOutcome {
  if (action.contenuPourAutrui) return outcomeAuRegistre(outcome);
  if (action.ownerOnly) return outcome;
  if (outcome.review) return outcomeRelueAuRegistre(outcome);
  return outcome;
}
