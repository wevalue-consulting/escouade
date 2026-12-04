// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { catalogueEntry } from "../plugins/catalogue";
import type { ApprovalCandidate, ApprovalPolicyOutcome } from "./types";

/**
 * La règle par défaut des actions qui partent chez d'autres dès qu'elles existent : elles sont
 * soumises à la personne à chaque fois.
 *
 * Aujourd'hui deux : créer un événement Microsoft 365 (`microsoft-365/create_event`), parce
 * qu'Outlook envoie l'invitation aux invités au moment même où l'événement est créé ; et créer un
 * document Docs (`lasuite-docs/create_document`), écrit à son nom et visible tout de suite de ceux
 * qui ont accès au document parent. La liste vit dans l'entrée du catalogue (`alwaysAsk`), relue à
 * chaque décision, avec la phrase de la carte quand ce n'est pas une invitation (`alwaysAskReasons`).
 *
 * Ce que la règle garantit, et que ses tests et ses mutants vérifient :
 * - elle demande, avec ou sans invités, quel que soit l'effet déclaré de l'outil ;
 * - elle est fermée (`closed`) : la carte n'offre que « Autoriser une fois » et « Refuser », jamais
 *   « Toujours autoriser » ni « Pour cette conversation » ;
 * - aucune autorisation ne la contourne : ni règle personnelle, ni réponse donnée dans la
 *   conversation, ni règle d'équipe, ni la relecture automatique, ni « Ne pas demander avant les
 *   modifications ». `decideAction` la consulte avant toutes celles-là ;
 * - seule une décision plus stricte l'emporte : une règle ou un réglage d'administrateur qui laisse
 *   l'action à la personne (`hand_off`) ;
 * - elle ne touche que les outils nommés : le brouillon (`create_draft`) n'est pas concerné.
 */
export const ALWAYS_ASK_REASON =
  "Une invitation part chez les invités dès que l'événement est créé : elle vous est soumise à chaque fois.";

export function alwaysAsks(
  candidate: Pick<ApprovalCandidate, "toolRef">,
): ApprovalPolicyOutcome | undefined {
  const slash = candidate.toolRef.indexOf("/");
  if (slash <= 0) return undefined;
  const entry = catalogueEntry(candidate.toolRef.slice(0, slash));
  const tool = candidate.toolRef.slice(slash + 1);
  if (!entry?.alwaysAsk?.includes(tool)) return undefined;
  return {
    behaviour: "ask",
    source: "safety",
    kind: "sending",
    closed: true,
    // Escouade : la phrase propre à l'outil quand l'entrée en donne une (Docs), celle de
    // l'invitation sinon.
    reason: entry.alwaysAskReasons?.[tool] ?? ALWAYS_ASK_REASON,
  };
}
