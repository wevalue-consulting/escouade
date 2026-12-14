import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import { isTurnStopped, type TurnRunner } from "@openbot/toolkit/run-turn";
import type { AgentActor } from "../agents/profile-types";
import { inscrireLArret } from "../agents/tour-arrete";
import { type AuditStore, PERSON_INITIATOR } from "../audit";
import type { ChannelStore } from "../channels/routes";
import {
  ASK_LINE,
  FAILED_LINE,
  failureReason,
  plainFailure,
  replyTail,
} from "./state";

/** A task's conversation, as its turn runs in it. */
export type TaskScope = {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
};

/** One run of a task's turn. `final` is its last: if it fails, the task has failed. */
export type TaskTurnInput = {
  runId: string;
  /**
   * The id the ask is drawn under: its message in the conversation, and its line. The same for a
   * retry of the turn as for its first run, so a retry carries on the ask already there instead of
   * putting it in the conversation, and in front of the model, a second time.
   */
  askId: string;
  /** The person's ask, as their message in the conversation. */
  text: string;
  signal: AbortSignal;
  final: boolean;
  /**
   * Escouade (#457) : une conversation occupée n'est pas encore un échec. Le tour attendra qu'elle
   * se libère (`tasks/runner.ts`) : même à son dernier run, il ne dit pas qu'il n'a pas pu finir.
   */
  mayWait?: boolean;
  /**
   * Escouade (#512) : la demande est déjà dans la conversation. Le tour a attendu une conversation
   * occupée, et l'essai d'avant l'y a écrite. Réécrite à chaque attente, elle prenait une heure neuve
   * et redevenait la dernière ligne de la conversation, pendant que l'autre tour y répondait.
   */
  askSaid?: boolean;
  /** Which run of the turn this is, counting from 1. A retry shares its first run's ask. */
  attempt?: number;
};

export type TaskTurn = (
  scope: TaskScope,
  input: TaskTurnInput,
) => Promise<void>;

/**
 * A task's turn: the person's ask as their message in the task's conversation, a person-started turn
 * through the runner every started piece of work uses, and the Bot's reply recorded, which is what
 * tells an open conversation to read the thread again.
 *
 * THE PERSON'S OWN TURN. It runs under `PERSON_INITIATOR` through the approval continuation runner,
 * so every send or change the Bot tries meets the approval gate, as it would had the person typed
 * the ask themselves, with one difference: in a task's conversation the gate asks before EVERY
 * step, whatever the person's "Ask before making changes" or their rules would allow, because the
 * work began with something a Bot noticed rather than something they wrote out. The one thing it
 * does unasked is read an app the person connected with their own account, with a tool a reviewed
 * read list names (`reviewedRead` in plugins/catalogue.ts). The gate knows a task's conversation by
 * its thread (`asksEveryChange` in approvals/store.ts), so the turn an approval carries on, and the
 * person replying there, ask the same way.
 *
 * The conversation's working dot is lit while it runs, since no browser streams this turn.
 *
 * STOPPING FOR THE PERSON IS NOT FAILING. A turn that reaches Allow once, or asks a question, ends
 * with the request waiting on them; answering it carries the turn on (approvals/resume-sweep.ts). So
 * it is recorded as the Bot's line and the turn is done, not thrown as an error the queue would log
 * and retry.
 *
 * FAILING ON ITS LAST RUN IS SAID. A turn that throws is thrown on, for the queue to hold and retry.
 * On its last run (`final`) the Bot's line says it couldn't finish and why, in plain words, so the
 * conversation does not end on the person's ask with nothing after it.
 */
export function createTaskTurn(deps: {
  channels: Pick<ChannelStore, "recordActivity" | "signalBusy">;
  /**
   * Escouade (#427) : retire ce tour de l'état « travaille » que garde la file des messages, sans
   * rien annoncer (`forgetTurn` de `channels/file-d-attente.ts`). Pour un tour refusé par le verrou,
   * qui ne dit pas « a fini » pour ne pas éteindre le point de l'autre tour (#512).
   */
  forgetTurn?: (threadId: string, turn: string) => Promise<void>;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  /** The approval continuation runner, so a write the Bot tries is held for the person. */
  runTurn: TurnRunner;
  /** Escouade (#603) : où s'écrit la ligne d'un tour arrêté (`agent.turn_stopped`). */
  auditStore: AuditStore;
}): TaskTurn {
  return async (scope, input) => {
    const actor = await deps.actorFor(scope.ownerUserId);
    const record = (text: string, agentId: string | null, id: string) =>
      deps.channels.recordActivity(
        actor,
        scope.channelId,
        { text, agentId, at: new Date() },
        { id },
      );
    if (!input.askSaid)
      await record(input.text, null, `${input.askId}${ASK_LINE}`);
    const turn = `tache:${input.runId}`;
    await deps.channels.signalBusy(scope.threadId, true, turn).catch(() => {});
    /*
     * Escouade (#512) : refusé par le verrou, le tour n'a rien fait, et la conversation est à un
     * autre tour. Son point « au travail » est le sien : ce tour-ci ne l'éteint pas en partant.
     */
    let conversationTenue = false;
    try {
      const result = await deps.runTurn({
        ...scope,
        routineId: input.runId,
        telemetry: {
          trigger: "human",
          surface: "web",
          rootTaskId: input.askId,
          attempt: input.attempt,
        },
        instruction: input.text,
        userMessage: { id: input.askId, role: "user", content: input.text },
        initiator: PERSON_INITIATOR,
        signal: input.signal,
      });
      /*
       * Recorded as how the reply ends, its next step, not how it starts: the task list shows this
       * line after the task's status (`TaskPayload.next`), and the conversation keeps only its
       * first 200 characters, which for a long reply would be its opening, not where it leaves
       * things.
       */
      if (result.replyText)
        await record(
          replyTail(result.replyText) ?? result.replyText,
          scope.agentId,
          `${input.runId}:reply`,
        );
    } catch (error) {
      conversationTenue = isThreadBusy(error);
      /*
       * Escouade (#603) : UN TOUR ARRÊTÉ N'EST PAS RELANCÉ. Un tour qu'une personne ou son délai a
       * arrêté, relancé dix secondes plus tard, faisait refaire au modèle ce que l'arrêt avait
       * empêché (le courriel du pas suivant). Il n'est pas levé, donc la file finit son élément ; la
       * tâche ne se lit pas « échouée », et le registre dit l'arrêt.
       *
       * Le délai est dit dans la conversation, comme avant #603 au dernier run : personne d'autre ne
       * dit à la personne que le délai est passé. Le Stop d'une personne n'y dit rien : elle sait.
       */
      if (isTurnStopped(error)) {
        await inscrireLArret(deps.auditStore, {
          error,
          ownerUserId: scope.ownerUserId,
          agentId: scope.agentId,
          threadId: scope.threadId,
          work: "task",
          ref: input.runId,
        });
        if (error.stoppedBy === "deadline")
          await record(
            `I couldn't finish this: ${plainFailure(failureReason(error))}.`,
            scope.agentId,
            `${input.runId}${FAILED_LINE}`,
          ).catch(() => {});
        return;
      }
      if (!(error instanceof HeadlessToolSuspension)) {
        if (input.final && !(input.mayWait && isThreadBusy(error)))
          await record(
            `I couldn't finish this: ${plainFailure(failureReason(error))}.`,
            scope.agentId,
            `${input.runId}${FAILED_LINE}`,
          ).catch(() => {});
        throw error;
      }
      await record(error.message, scope.agentId, `${input.runId}:waiting`);
    } finally {
      if (!conversationTenue)
        await deps.channels
          .signalBusy(scope.threadId, false, turn)
          .catch(() => {});
      // Escouade (#427) : refusé, il retire quand même son propre tour de la file, et seulement lui.
      else await deps.forgetTurn?.(scope.threadId, turn).catch(() => {});
    }
  };
}
