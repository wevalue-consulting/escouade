import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { headlessTurnRefusal } from "../admin/controls";
import type { AgentActor } from "../agents/profile-types";
import {
  type AuditStore,
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import { channelThreads, responsibilityRuns, routineRuns } from "../db/schema";
import type { DeliveryScope } from "../delivery/types";
import type { ResponsibilityStore } from "../responsibilities/types";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "../work/queue";
import type { ApprovalResumeDependencies, ApprovalService } from "./service";
import { ApprovalNotFoundError } from "./types";

/**
 * Escouade (#375) : combien de reprises sans demande un même passage clôt au plus. Une telle reprise
 * ne demande rien d'autre qu'une ligne au registre : le passage prend donc la suivante tout de suite.
 * La borne garde un passage court, en temps et en lectures, même si des centaines de reprises
 * perdent leur demande d'un coup (une personne supprimée) ; les suivantes sont closes aux passages
 * d'après. Une reprise dont la demande existe n'attend pas derrière elles : voir {@link
 * REQUEST_STILL_THERE}.
 */
export const ORPHAN_RESUMES_PER_PASS = 50;

/**
 * Escouade (#375, revue de la PR 383) : une reprise dont la demande existe encore, lue sur la ligne
 * de la file avec la même clé que `store.get` (l'identifiant de la demande et sa personne). La borne
 * atteinte, le passage prend la plus ancienne de celles-là, en passant les orphelines encore dues
 * devant elle : une reprise vivante n'attend jamais plus d'un passage, quel que soit leur nombre.
 */
const REQUEST_STILL_THERE = sql`exists (
  select 1 from "approval_requests"
  where "approval_requests"."id" = "work_items"."key"
    and "approval_requests"."owner_user_id" = "work_items"."payload" ->> 'ownerUserId'
)`;

/**
 * Escouade (#385) : combien de temps une reprise reste en file une fois finie, ou arrêtée à ses
 * cinq essais. Rien ne la purgeait : elles restaient en base pour toujours.
 *
 * LA PURGER NE PEUT RIEN REJOUER. La clé d'une reprise est l'identifiant de sa demande. Seules deux
 * écritures en mettent une en file (`approvals/store.ts`) : la décision d'une demande, et son
 * retrait, et chacune exige que la demande soit encore `pending`, sous verrou ou dans sa condition.
 * Rien ne remet une demande décidée à `pending`, et une demande neuve prend un identifiant neuf
 * (`randomUUID`) ; `open` rend la demande existante pour une même action. Une clé purgée ne revient
 * donc jamais en file, et la ligne finie n'a pas à rester pour bloquer un doublon.
 *
 * Sept jours, comme les réveils : le temps de lire, sur une reprise arrêtée, la raison de son
 * dernier échec (`last_error`). Ce qui a été fait, décidé ou clos est au registre, qui a sa propre
 * durée de conservation.
 */
export const RESUME_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** Escouade (#385) : retire les reprises finies, ou arrêtées, depuis plus de `RESUME_RETENTION_MS`. */
export function purgeSettledResumes(
  queue: Pick<WorkQueue, "purge">,
): Promise<number> {
  return queue.purge({
    kind: "approval.resume",
    olderThanMs: RESUME_RETENTION_MS,
    // Le plafond de la boucle (`claim`, sans `maxAttempts`) : une reprise à ce compte n'est plus prise.
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
  });
}

/**
 * One pass of the approval resume loop: claim a decided approval, carry it out, and pick the waiting
 * turn back up — a responsibility run, a group conversation or a routine run — then tell the channel.
 *
 * Moved out of index.ts verbatim. `notify` is taken as a function because index.ts assigns delivery
 * after this loop is created: the loop reads it when it runs, never when it is built.
 */
export function createApprovalResumeTick(deps: {
  approvalQueue: WorkQueue;
  approvalOwner: string;
  approvalService: ApprovalService;
  executeApprovedAction: ApprovalResumeDependencies["execute"];
  database: Database;
  /** Escouade (#375) : où s'écrit la clôture d'une reprise dont la demande n'existe plus. */
  auditStore: AuditStore;
  responsibilityStore: ResponsibilityStore;
  groupConversations: Pick<GroupConversations, "continueWaiting">;
  approvalContinuationRunner: TurnRunner;
  channelStore: ChannelStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  notify: (
    scope: DeliveryScope,
    input: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  /**
   * Resolves once the thread's stored history holds a carried-on turn's reply, or gives up.
   *
   * The conversation reads its history again when the channel says the Bot replied, and the
   * platform's read of a thread can trail the run that wrote it. Told first, the browser read the
   * reply half written ("...shared with") and kept that half, because a message it already holds is
   * never read twice. So the channel is told, and the request finished, only once the reply is there
   * to read. Absent, the channel is told at once.
   */
  transcriptHolds?: (input: {
    ownerUserId: string;
    threadId: string;
    replyText: string;
  }) => Promise<void>;
}): () => Promise<void> {
  const {
    approvalQueue,
    approvalOwner,
    approvalService,
    executeApprovedAction,
    database,
    responsibilityStore,
    groupConversations,
    approvalContinuationRunner,
    channelStore,
    actorFor,
  } = deps;
  /*
   * Escouade (#375) : la demande d'une reprise n'existe plus. Une décision met sa reprise en file
   * dans la même transaction (`approvals/store.ts`) ; la demande ne disparaît ensuite qu'avec sa
   * personne (suppression en cascade), entre la décision et la reprise. Rien ne peut alors être fait
   * ni repris, et retentée, la reprise échouait cinq fois, à 10 s d'écart, en prenant chaque fois le
   * tour d'une autre. Seule une lecture qui répond « introuvable » le dit : une autre erreur (base
   * indisponible, délai dépassé) remonte telle quelle, et la reprise est retentée comme avant.
   */
  const requestGone = async (ownerUserId: string, approvalId: string) => {
    try {
      await approvalService.store.get(ownerUserId, approvalId);
      return false;
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) return true;
      throw error;
    }
  };

  /**
   * One decided approval off the queue. `orphan` when its request was gone and the item was closed,
   * which costs the pass nothing (Escouade, #375); `done` for anything else, including nothing due
   * and a failure, which is logged here. `only` narrows which item is taken.
   */
  const resumeOne = async (only?: SQL): Promise<"orphan" | "done"> => {
    try {
      const [item] = await approvalQueue.claim({
        kind: "approval.resume",
        owner: approvalOwner,
        leaseMs: 15 * 60_000,
        limit: 1,
        ...(only ? { only } : {}),
      });
      if (!item) return "done";
      // Set once the item is understood, so its last failed try can still tell the Bot.
      let abandon: ((reason: string) => Promise<void>) | undefined;
      try {
        const input = z
          .object({
            ownerUserId: z.string().min(1),
            approvalId: z.string().min(1),
          })
          .parse(item.payload);
        const resumeDependencies: ApprovalResumeDependencies = {
          // Asked before the action runs: with Use Bots off, or the Bot's model off the allowlist,
          // nothing is carried out and the refusal is final rather than retried.
          refusal: (action) =>
            headlessTurnRefusal({
              ownerUserId: action.actorId,
              agentId: action.botId,
              threadId: action.threadId,
              // Escouade (#352) : le refus est écrit dans la chaîne gardée avec la demande.
              ...(action.chaine ? { chaine: action.chaine } : {}),
            }),
          validate: (action) =>
            approvalService.validateReentry(action, () =>
              executeApprovedAction(action),
            ),
          execute: executeApprovedAction,
          continue: async ({
            continuation: snapshot,
            result,
            messageId,
            approvalId,
          }) => {
            const [waitingRun] = await database
              .select({ id: responsibilityRuns.id })
              .from(responsibilityRuns)
              .where(
                and(
                  eq(responsibilityRuns.status, "waiting"),
                  sql`${responsibilityRuns.waiting}->>'approvalId' = ${approvalId}`,
                ),
              )
              .limit(1);
            if (waitingRun) {
              await responsibilityStore.resumeWaiting(
                input.ownerUserId,
                waitingRun.id,
                result,
              );
              return;
            }
            const request = await approvalService.store.get(
              input.ownerUserId,
              approvalId,
            );
            /*
             * ASKING AGAIN IS WHERE THE TURN STOPS, NOT A FAILURE. A carried-on turn that reaches
             * another action needing the person opens its own request and stops on it, nothing
             * done, exactly as a run in the browser does. Thrown on from here, the resume loop
             * took it for a failure: it released this decision and carried the conversation on
             * again, from the same place, until its tries ran out, while the new request sat
             * pending where nobody was shown it. Now this decision is finished, the conversation
             * says what it waits on, and the new request carries it on when it is answered.
             */
            let waitingOn: { message: string; approvalId?: string } | undefined;
            let outcome: { replyText: string };
            try {
              // A group turn's approval also writes the resumed reply into the shared transcript.
              outcome = await groupConversations.continueWaiting(
                approvalId,
                () =>
                  approvalContinuationRunner({
                    ownerUserId: input.ownerUserId,
                    routineId: "approval",
                    agentId: request.action.botId,
                    threadId: snapshot.threadId,
                    instruction: "",
                    initiator: snapshot.initiator ?? PERSON_INITIATOR,
                    continuation: { snapshot, result, messageId },
                    // Escouade (#83) : la reprise reprend la chaîne gardée avec la demande.
                    ...(request.action.chaine
                      ? { chain: request.action.chaine }
                      : {}),
                  }),
              );
            } catch (error) {
              if (!(error instanceof HeadlessToolSuspension)) throw error;
              waitingOn = {
                message: error.message,
                ...(typeof error.waiting.approvalId === "string"
                  ? { approvalId: error.waiting.approvalId }
                  : {}),
              };
              outcome = { replyText: "" };
            }
            if (outcome.replyText)
              await deps.transcriptHolds?.({
                ownerUserId: input.ownerUserId,
                threadId: snapshot.threadId,
                replyText: outcome.replyText,
              });
            const [source] = await database
              .select({ channelId: channelThreads.channelId })
              .from(channelThreads)
              .where(
                and(
                  eq(channelThreads.userId, input.ownerUserId),
                  eq(channelThreads.threadId, snapshot.threadId),
                ),
              )
              .limit(1);
            if (source && outcome.replyText)
              await channelStore.recordActivity(
                await actorFor(input.ownerUserId),
                source.channelId,
                {
                  text: outcome.replyText,
                  agentId: request.action.botId,
                  at: new Date(),
                },
                { id: messageId },
              );
            // The conversation's last line says what it waits on, and its card is read with it.
            if (source && waitingOn)
              await channelStore.recordActivity(
                await actorFor(input.ownerUserId),
                source.channelId,
                {
                  text: waitingOn.message,
                  agentId: request.action.botId,
                  at: new Date(),
                },
                { id: `${messageId}:waiting` },
              );
            // A decision made in Slack, SMS or the phone gets its result back there too.
            if (source && outcome.replyText)
              await deps.notify(
                {
                  ownerUserId: input.ownerUserId,
                  channelId: source.channelId,
                  agentId: request.action.botId,
                  threadId: snapshot.threadId,
                },
                { id: messageId, text: outcome.replyText, kind: "reply" },
              );
            // A routine run waiting on this decision now waits on the request its turn opened.
            if (waitingOn) {
              if (waitingOn.approvalId)
                await database
                  .update(routineRuns)
                  .set({
                    waiting: sql`jsonb_set(${routineRuns.waiting}, '{approvalId}', to_jsonb(${waitingOn.approvalId}::text))`,
                  })
                  .where(
                    and(
                      eq(routineRuns.status, "waiting"),
                      sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
                    ),
                  );
              return;
            }
            await database
              .update(routineRuns)
              .set({
                status: "succeeded",
                finishedAt: new Date(),
                error: null,
                waiting: null,
              })
              .where(
                and(
                  eq(routineRuns.status, "waiting"),
                  sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
                ),
              );
          },
        };
        abandon = (reason) =>
          approvalService.abandon(
            input.ownerUserId,
            input.approvalId,
            reason,
            resumeDependencies,
          );
        /*
         * Escouade (#375) : close au premier passage, avec une ligne au registre. La ligne ne nomme
         * que la demande, par son identifiant, et la personne : rien de ce qu'elle demandait. Elle
         * n'est écrite que par le passage qui a clos la reprise, une seule fois donc, même à
         * plusieurs réplicas.
         */
        if (await requestGone(input.ownerUserId, input.approvalId)) {
          if (
            await approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: approvalOwner,
            })
          )
            await recordAuditEvent(deps.auditStore, {
              eventType: "approval.resume_closed",
              targetType: "approval",
              targetId: input.approvalId,
              actorUserId: input.ownerUserId,
              initiator: DEPLOYMENT_INITIATOR,
              payload: { reason: "request_not_found" },
            });
          return "orphan";
        }
        await approvalService.resume(
          input.ownerUserId,
          input.approvalId,
          resumeDependencies,
        );
        if (
          !(await approvalQueue.finish({
            kind: item.kind,
            key: item.key,
            owner: approvalOwner,
          }))
        )
          throw new Error(
            "The approval work lease was lost before completion.",
          );
        return "done";
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // The queue will not hand this item out again, so the conversation hears now or never.
        if (abandon && item.attempts >= DEFAULT_MAX_ATTEMPTS) {
          try {
            await abandon(reason);
            await approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: approvalOwner,
            });
            return "done";
          } catch (failure) {
            console.error(
              JSON.stringify({
                type: "approval-abandon-error",
                error:
                  failure instanceof Error ? failure.message : String(failure),
                timestamp: new Date().toISOString(),
              }),
            );
          }
        }
        await approvalQueue.release({
          kind: item.kind,
          key: item.key,
          owner: approvalOwner,
          delayMs: 10_000,
          reason,
        });
        throw error;
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "approval-resume-error",
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        }),
      );
      return "done";
    }
  };

  /*
   * Escouade (#375) : une reprise close faute de demande ne prend pas le tour. Le passage prend la
   * suivante, jusqu'à une reprise faite ou tentée, ou une file vide. La borne des orphelines
   * atteinte, il prend encore la plus ancienne reprise dont la demande existe, s'il y en a une due :
   * au plus `ORPHAN_RESUMES_PER_PASS` + 1 éléments par passage.
   */
  return async () => {
    for (let orphans = 0; orphans < ORPHAN_RESUMES_PER_PASS; orphans += 1)
      if ((await resumeOne()) !== "orphan") return;
    await resumeOne(REQUEST_STILL_THERE);
  };
}
