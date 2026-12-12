// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AbstractAgent, RunAgentInput } from "@ag-ui/client";
import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import type { HandoffForRun, HoldsTools } from "../copilot";
import { restrictCoordinationForRun } from "../proactive/restriction";
import type { ProductSurface } from "../telemetry/product";
import {
  type AgentResolutionContext,
  CoworkerUnavailableError,
} from "./agent-resolver";
import type { SubagentTool } from "./equipe";
import type { AgentActor } from "./profile-types";
import type { SubagentParent } from "./subagent";

/*
 * Escouade (#82) : deux pièces du câblage de `index.ts`, sorties ici pour être testées. Elles portent
 * l'échéance d'un tour sans navigateur jusqu'à l'outil `run_subagent` d'un chef d'équipe :
 * `createTurnRunner` → `constructeurDuTour` → le résolveur → `coordinationDuTour` → le sous-agent,
 * qui arrête ses consultations au moins 60 s avant (spec 01, section 2, « Délai »).
 */

/**
 * Un collègue IA, construit pour le tour d'une routine, d'une tâche ou d'un sous-agent, au nom de la
 * personne à qui le tour appartient (`buildAgentFor` de `createTurnRunner`).
 *
 * Par tour plutôt qu'au démarrage, comme le chemin des requêtes : un collègue IA créé ou modifié
 * depuis la dernière fois doit compter, et un collègue privé n'existe que pour son propriétaire. Ni
 * en-tête ni requête : la personne est donnée par construction, depuis la ligne de la routine.
 */
export function constructeurDuTour(deps: {
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  resolveAgentForActor: (
    actor: AgentActor,
    agentId: string,
    context: AgentResolutionContext,
  ) => Promise<AbstractAgent>;
}) {
  return async ({
    ownerUserId,
    agentId,
    initiator,
    depth,
    subagent,
    echeance,
  }: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
    /** A subagent's run: the same Bot with no coordination. See agents/subagent.ts. */
    subagent?: boolean;
    /** L'échéance du tour sans navigateur, pour les consultations d'un chef d'équipe. */
    echeance?: number;
  }): Promise<AbstractAgent> => {
    const actor = await deps.actorFor(ownerUserId);
    let agent: AbstractAgent | undefined;
    try {
      agent = await deps.resolveAgentForActor(actor, agentId, {
        initiator,
        depth,
        ...(subagent ? { subagent } : {}),
        ...(echeance ? { echeance } : {}),
      });
    } catch (error) {
      if (!(error instanceof CoworkerUnavailableError)) throw error;
    }
    if (!agent) {
      /*
       * Named, and raised rather than swallowed. The routine's Bot was deleted, or made private by
       * somebody else, or the owner lost the role that could see it. The runner turns this into a
       * failed run row with this sentence on it, the first failure is said once in the channel, and
       * the fatigue rule switches the routine off after ten — which is exactly the right handling
       * for a routine pointed at something that is not coming back.
       */
      const error = new Error(
        `That Bot is no longer registered, so this routine has nothing to run: ${agentId}.`,
      );
      error.name = "RoutineBotNotRegistered";
      throw error;
    }
    return agent;
  };
}

/**
 * La coordination d'un tour (`handoffForActor` du résolveur) : passer la main et demander à la
 * personne, puis un sous-agent du collègue IA, proposé à chaque tour. Rien pour un point de suivi ni
 * pour une consultation (`restrictCoordinationForRun`).
 */
export function coordinationDuTour(deps: {
  coordinationForActor: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => HandoffForRun;
  consultationTurnTimeoutMs?: number;
  sousAgentPour: (parent: SubagentParent) => SubagentTool;
  lignee: (
    actorId: string,
    forwardedProps: unknown,
  ) => { rootTaskId?: string; surface?: ProductSurface };
}) {
  return (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
    echeance?: number,
    holdsTools?: HoldsTools,
  ): HandoffForRun =>
    restrictCoordinationForRun(
      initiator,
      async (botId: string, input: RunAgentInput) => [
        ...(await deps.coordinationForActor(
          actorId,
          initiator,
          depth,
        )(botId, input)),
        deps.sousAgentPour({
          actorId,
          botId,
          threadId: input.threadId,
          runId: input.runId,
          // The subagent carries on the asking run's task, on the asking run's surface.
          ...deps.lignee(actorId, input.forwardedProps),
          initiator: initiator ?? PERSON_INITIATOR,
          ...(depth ? { depth } : {}),
          // L'échéance du tour sans navigateur qui demande.
          ...(echeance ? { echeance } : {}),
          // Le serveur marque la demande du navigateur. Ni l'initiateur ni les props ne suffisent.
          ...(deps.consultationTurnTimeoutMs && holdsTools?.(input)
            ? { consultationTurnTimeoutMs: deps.consultationTurnTimeoutMs }
            : {}),
        }),
      ],
    );
}
