// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { HandoffReasonId } from "@/lib/computers/handoff";
import { locale } from "./index";
import { serverWords } from "./server-words";

/**
 * Escouade (#188, spec 11 §5) : pourquoi une demande d'aide sur l'ordinateur du collègue IA s'est
 * terminée sans la main rendue, dans la langue de l'interface.
 *
 * Le modèle lit la raison anglaise de `HANDOFF_REASONS` (`app/src/lib/computers/handoff.ts`), qui ne
 * change pas ; la carte d'aide lit le texte de son identifiant. Le type exige un texte pour chaque
 * identifiant.
 */
const RAISONS_FR: Readonly<Record<HandoffReasonId, string>> = {
  unreachable:
    "Impossible de suivre cette demande. Rouvrez cette conversation et utilisez le bouton Reprendre la tâche pour la vérifier à nouveau.",
  other_request:
    "L'ordinateur n'a pas renvoyé cette demande d'aide. Rien n'a été marqué comme terminé.",
  challenge_still_active:
    "La demande est terminée, mais la page affiche encore une vérification. Regardez le navigateur avant de continuer.",
  view_disconnected: "La vue d'attente s'est déconnectée.",
  stopped_waiting:
    "Le collègue IA n'attend plus. La personne qui a la main la garde jusqu'à ce qu'elle la rende.",
  request_unidentified: "L'ordinateur n'a pas identifié la demande d'aide.",
};

const estUneRaison = (id: unknown): id is HandoffReasonId =>
  typeof id === "string" && Object.hasOwn(RAISONS_FR, id);

/**
 * Ce que la carte d'aide ajoute à son titre quand une attente se termine sans la main rendue, et
 * ce que dit le bandeau « Reprendre la tâche » quand la reprise échoue (#247, `handoff-resume.ts`).
 *
 * En anglais, la raison telle que le modèle la lit, comme avant. En français, le texte de son
 * identifiant. Une raison sans identifiant (un échec de l'ordinateur, une erreur levée, une carte
 * enregistrée avant #188) n'est montrée que si c'est une phrase connue du serveur, traduite en
 * entier par `serverWords` ; sinon rien : le titre dit déjà ce qui s'est passé, et l'interface
 * française ne montre pas la phrase anglaise du modèle. Pas `outcomeForPerson`, qui garde une raison
 * inconnue dans un cadre français (« Non fait : The calendar … »).
 */
export function handoffReasonForPerson(outcome: {
  reason?: string;
  reasonId?: unknown;
}): string | undefined {
  if (!outcome.reason) return undefined;
  if (locale() !== "fr") return outcome.reason;
  if (estUneRaison(outcome.reasonId)) return RAISONS_FR[outcome.reasonId];
  const traduite = serverWords(outcome.reason);
  return traduite === outcome.reason ? undefined : traduite;
}
