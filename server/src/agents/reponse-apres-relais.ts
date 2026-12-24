// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1907) : LA RÉPONSE D'UN COLLÈGUE IA APPELÉ EN RELAIS, APRÈS UNE VALIDATION.
 *
 * Le collègue appelé travaille dans un fil à lui, qu'aucune conversation ne montre. Son relais finit
 * quand il s'arrête sur une carte. Une fois l'action faite, ou refusée, il reprend dans ce même fil : ce
 * qu'il dit alors doit revenir à la conversation qui a demandé le relais, où la personne attend.
 *
 * Par la file des relais, comme la réponse d'un relais ordinaire (`handoff-runner.ts`) : elle survit à un
 * redémarrage, attend une conversation occupée, passe par l'accord de partage dans un groupe à plusieurs,
 * et arrive au nom du collègue qui l'a dite.
 */
import type { ApprovalAction, ApprovalContinuation } from "../approvals/types";
import type { WorkQueue } from "../work/queue";
import {
  mintRunAssertion,
  type RunAssertion,
  readApprovedRunAssertion,
} from "./callback-token";
import { HANDOFF_KIND } from "./handoff";
import { clip } from "./handoff-runner";

/** Un relais signé dont on connaît la conversation. */
export type RelaisSigne = RunAssertion & {
  threadId: string;
  handoff: NonNullable<RunAssertion["handoff"]>;
};

/**
 * Le relais signé où cette action a été demandée, s'il est bien celui de ce collègue IA et de cette
 * personne. L'échéance de la signature et le bail du relais ne comptent plus : l'accord vient quand la
 * personne le donne.
 */
export function relaisDeLAction(
  action: Pick<ApprovalAction, "actorId" | "botId">,
  signe: RunAssertion | null,
): RelaisSigne | null {
  return signe?.handoff &&
    signe.threadId &&
    signe.actorId === action.actorId &&
    signe.botId === action.botId
    ? { ...signe, threadId: signe.threadId, handoff: signe.handoff }
    : null;
}

/** Le relais signé que garde cette demande, quel que soit le temps passé depuis. */
const relaisGarde = (
  action: Pick<ApprovalAction, "actorId" | "botId">,
  continuation: ApprovalContinuation | undefined,
  encryptionKey: string,
) =>
  relaisDeLAction(
    action,
    readApprovedRunAssertion(
      (
        continuation?.forwardedProps as
          | { openbotRun?: unknown }
          | null
          | undefined
      )?.openbotRun,
      encryptionKey,
    ),
  );

export type RenouvelerLeRelais = (
  action: ApprovalAction,
  suite: ApprovalContinuation,
) => ApprovalContinuation;

/**
 * Le tour repris reste celui du relais. Une signature vaut dix minutes, et la personne répond quand
 * elle peut : périmée, elle était remplacée par celle d'un tour ordinaire, et une seconde action du même
 * collègue ne retrouvait plus sa conversation. Seule la reprise d'une demande enregistrée la renouvelle,
 * après l'avoir vérifiée. Le bail du relais, lui, reste fini : rien ne se coordonne en direct.
 */
export const createRenouvelerLeRelais =
  (encryptionKey: string): RenouvelerLeRelais =>
  (action, suite) => {
    const relais = relaisGarde(action, suite, encryptionKey);
    if (!relais) return suite;
    return {
      ...suite,
      forwardedProps: {
        ...(suite.forwardedProps as Record<string, unknown>),
        openbotRun: mintRunAssertion(relais, encryptionKey),
      },
    };
  };

export type RendreAuDemandeur = (
  demande: { id: string; action: ApprovalAction },
  texte: string,
  /** Une clé par sorte de réponse : la même, redite par une reprise refaite, n'arrive qu'une fois. */
  sorte: "reponse" | "coupure" | "delai",
) => Promise<void>;

export function createRendreAuDemandeur(deps: {
  queue: Pick<WorkQueue, "offer">;
  encryptionKey: string;
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ botId: string } | null>;
  botNames: (botIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}): RendreAuDemandeur {
  return async ({ id, action }, texte, sorte) => {
    const relais = relaisGarde(action, action.continuation, deps.encryptionKey);
    if (!relais || !texte.trim()) return;
    // La conversation partie, ou quittée : il n'y a plus où le dire.
    const source = await deps.sourceForCoordinationRun(relais);
    if (!source) return;
    const noms = await deps
      .botNames([action.botId, source.botId])
      .catch(() => new Map<string, string>());
    const nom = noms.get(action.botId);
    const demandeur = noms.get(source.botId);
    const answer = clip(texte);
    await deps.queue.offer({
      kind: HANDOFF_KIND,
      key: `relay:approval:${id}:${sorte}`,
      payload: {
        fromBotId: action.botId,
        toBotId: source.botId,
        actorId: action.actorId,
        threadId: relais.threadId,
        ...(relais.sourceThreadId
          ? { sourceThreadId: relais.sourceThreadId }
          : {}),
        runId: relais.runId,
        depth: relais.depth ?? 0,
        ...(relais.initiator ? { initiator: relais.initiator } : {}),
        ...(action.chaine ? { chaine: action.chaine } : {}),
        ...(nom ? { fromName: nom } : {}),
        ...(demandeur ? { toName: demandeur } : {}),
        answerIn: relais.threadId,
        answer,
        task: `${nom ?? action.botId}, which you asked for help, answered after the person decided on its request:\n\n${answer}`,
      },
    });
  };
}
