// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AuditInitiator } from "../audit";

/**
 * Si un tour a lieu pendant la session de la personne (#5, point 5) : elle parle au collègue IA,
 * directement (aucun initiateur, ou `person`), ou par un chef d'équipe qui le consulte pour elle, ou
 * par un relais parti de sa conversation. Faux pour une routine, une responsabilité, la mémoire, un
 * bilan proactif ou le déploiement : ils tournent sans elle.
 *
 * L'origine d'un relais ou d'une consultation est toujours la racine (`handoffInitiator`,
 * `consultationInitiator`). Une consultation sans origine vient d'une conversation, qui n'en porte
 * pas ; un relais sans origine vient d'un relais plus ancien dont on ne sait rien, et ne passe pas.
 */
export function pendantLaSession(
  initiator: AuditInitiator | undefined,
  inTask = false,
): boolean {
  // La tâche d'un point de suivi garde les droits de la personne, mais son
  // initiateur « person » ne signifie pas que la personne suit son exécution.
  if (inTask) return false;
  if (!initiator || initiator.kind === "person") return true;
  if (initiator.kind === "consultation" || initiator.kind === "handoff") {
    const racine = initiator.origin;
    if (!racine) return initiator.kind === "consultation";
    return racine.kind === "person";
  }
  return false;
}

/** Ce que lit le modèle quand une application de la session est appelée sans la personne. */
export function refusHorsSession(ref: string): string {
  return `${ref} ne sert que pendant la session de la personne, quand elle parle au collègue IA : une routine, une responsabilité ou une tâche lancée sans elle ne l'ouvre pas. Rien n'a été lu ni envoyé.`;
}
