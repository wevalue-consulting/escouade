// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { TurnStoppedError } from "@openbot/toolkit/run-turn";
import {
  type AuditStore,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../audit";
import { reasonWithoutStatement } from "../db/query-failure";

/**
 * Escouade (#603) : le travail qu'un tour sans navigateur arrêté faisait, tel que le registre le
 * nomme (`payload.work` de `agent.turn_stopped`).
 */
export type TravailArrete =
  | "task"
  | "approval_resume"
  | "question_response"
  | "sign_in_resume"
  | "computer_help_resume"
  | "app_connection_resume"
  | "routine";

/**
 * Escouade (#603) : la raison d'un passage de routine dont le tour a été arrêté, sur sa ligne de run
 * (`routine_runs.error`). Sauté pour le Stop d'une personne, comme un collègue IA en pause ; en échec
 * pour le délai, que la règle des dix échecs compte.
 */
export function routineArreteeParce(error: TurnStoppedError): string {
  return error.stoppedBy === "deadline"
    ? "The turn reached its time limit and was stopped, so the routine did not finish."
    : "The turn was stopped, so the routine did not finish.";
}

/**
 * Escouade (#603) : la ligne du registre d'un tour arrêté, par une personne (son Stop) ou par son
 * délai, que son appelant ne relance pas (`TurnStoppedError`).
 *
 * La tâche, la reprise, la réponse à une question et la routine ne relancent pas un tour arrêté.
 * Le Stop d'une personne n'y est pas un échec. Le délai d'une routine compte pour sa règle des dix
 * échecs, et celui d'une tâche est dit dans sa conversation. Cette ligne dit l'arrêt : quel collègue
 * IA, qui a arrêté, quel travail, dans quelle conversation. Rien de ce que le tour disait ou faisait.
 *
 * Ne lève jamais : une ligne qui ne s'écrit pas ne change pas l'issue du tour, qui est déjà
 * décidée. L'échec d'écriture est noté pour l'exploitant.
 */
export async function inscrireLArret(
  auditStore: AuditStore,
  input: {
    error: TurnStoppedError;
    ownerUserId: string;
    agentId: string;
    threadId: string;
    work: TravailArrete;
    /** L'identifiant du travail : le run de la tâche, la demande, la question, le run de routine. */
    ref: string;
  },
): Promise<void> {
  const { error, ownerUserId, agentId, threadId, work, ref } = input;
  try {
    await recordAuditEvent(auditStore, {
      eventType: "agent.turn_stopped",
      targetType: "agent",
      targetId: agentId,
      actorUserId: ownerUserId,
      // Sans initiateur, c'est une personne qui l'a fait : son Stop. Le délai est le déploiement.
      ...(error.stoppedBy === "deadline"
        ? { initiator: DEPLOYMENT_INITIATOR }
        : {}),
      payload: {
        bot: agentId,
        stoppedBy: error.stoppedBy,
        work,
        thread: threadId,
        ref,
      },
    });
  } catch (failure) {
    console.error(
      JSON.stringify({
        type: "turn-stopped-audit-error",
        work,
        // Escouade (#549) : la raison, sans la requête ni ses valeurs.
        error: reasonWithoutStatement(failure),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}
