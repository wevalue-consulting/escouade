import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { headlessTurnRefusal } from "../admin/controls";
import type { RunAssertion } from "../agents/callback-token";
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
import { type Repeating, repeatAfterEach } from "../work/loop";
import {
  DEFAULT_MAX_ATTEMPTS,
  type WorkItem,
  type WorkQueue,
} from "../work/queue";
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
 * Escouade (#385) : combien de reprises un processus fait tourner à la fois, chacune d'une
 * personne différente. Une reprise attend la fin du tour repris, appel au modèle compris : avec
 * une seule boucle, une reprise lente faisait attendre toutes les autres. Mesuré sur la boucle du
 * serveur (une passe toutes les 2 s), contre PostgreSQL, avec un tour simulé :
 * - derrière une reprise de 5 s, trois autres personnes étaient reprises au bout de 9, 11 et
 *   13 s ; avec quatre voies, toutes au bout de 2 s ;
 * - douze décisions prises ensemble, avec un tour instantané : la dernière au bout de 24 s, une
 *   toutes les 2 s, alors qu'une reprise sans modèle coûte 4 ms ; avec quatre voies, 6 s.
 *
 * Quatre, une borne petite : autant de tours repris à la fois au plus, donc d'appels au modèle
 * faits en arrière-plan, en plus de ceux des conversations ouvertes. Chaque voie garde l'ordre
 * (la plus ancienne reprise due d'abord) et la borne des reprises sans demande. Voir
 * {@link repeatApprovalResumes}.
 */
export const RESUME_LANES = 4;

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
 * LA PURGER NE PEUT RIEN REJOUER. La clé d'une reprise est l'identifiant de sa demande. Seules
 * deux écritures en mettent une en file (`approvals/store.ts`) : la décision d'une demande, et son
 * retrait, et chacune exige que la demande soit encore `pending`, sous verrou ou dans sa
 * condition. Rien ne remet une demande décidée à `pending`, et une demande neuve prend un
 * identifiant neuf (`randomUUID`) ; `open` rend la demande existante pour une même action. Une clé
 * purgée ne revient donc jamais en file : la ligne finie n'a pas à rester pour bloquer un doublon.
 *
 * Sept jours, comme les réveils : le temps de lire, sur une reprise arrêtée, la raison de son
 * dernier échec (`last_error`). Ce qui a été fait, décidé ou clos est au registre, qui a sa
 * propre durée de conservation.
 */
export const RESUME_RETENTION_MS = 7 * 24 * 60 * 60_000;

/**
 * Escouade (#457) : ce que le collègue IA dit d'une reprise coupée (`cutOff`, plus bas). L'action
 * validée a pu être faite, et le tour qui suivait a pu agir, avant la coupure : la personne regarde
 * avant de redemander. Une seule phrase, comme celle d'une réponse reprise et coupée
 * (`CUT_OFF_LINE`, `person-response-sweep.ts`).
 */
export const RESUME_CUT_OFF_LINE =
  "I was cut off partway through carrying on after your decision, so some of it may already be done: check before you ask me again.";

/** Escouade (#457) : la raison d'une reprise coupée, sur la ligne de la file et la demande. */
const RESUME_CUT_OFF_REASON =
  "The resume was cut off partway through, by a restart or a crash, and is never run again.";

/**
 * Escouade (#457) : ce que la boucle prend. Une reprise sous son nombre d'essais ; ou une reprise
 * coupée, quel que soit son essai : prise et jamais rendue (`claimed_by` encore posé), son bail
 * passé. Sans la seconde moitié, une reprise coupée à son cinquième essai n'était plus jamais prise,
 * et personne n'était prévenu. Une reprise rendue après un échec n'a plus de `claimed_by` : elle
 * reste sous la règle de ses cinq essais.
 */
const TO_CARRY_ON = sql`(
  "work_items"."attempts" < ${DEFAULT_MAX_ATTEMPTS}
  or "work_items"."claimed_by" is not null
)`;

/** What a resume carries: the request to carry on, and whose it is. */
const resumePayloadSchema = z.object({
  ownerUserId: z.string().min(1),
  approvalId: z.string().min(1),
});

/** Escouade (#385) : retire les reprises finies, ou arrêtées, depuis `RESUME_RETENTION_MS`. */
export function purgeSettledResumes(
  queue: Pick<WorkQueue, "purge">,
): Promise<number> {
  return queue.purge({
    kind: "approval.resume",
    olderThanMs: RESUME_RETENTION_MS,
    // Le plafond de la boucle (`claim` sans `maxAttempts`) : à ce compte, plus aucune prise.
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
  groupConversations: Pick<
    GroupConversations,
    "continueWaiting" | "closeWaiting"
  >;
  approvalContinuationRunner: TurnRunner;
  channelStore: ChannelStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  /**
   * Escouade (#457) : la conversation d'une demande, directe ou de groupe, comme la boucle des
   * réponses la cherche (`person-response-sweep.ts`), pour y dire qu'une reprise a été coupée.
   */
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string } | null | undefined>;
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

  /*
   * Escouade (#385) : plusieurs voies jouent ce passage en même temps (`repeatApprovalResumes`),
   * et jamais deux reprises d'une même personne à la fois dans ce processus. Ses reprises tournent
   * dans ses conversations : deux à la fois se disputeraient un fil. Et le bail d'une reprise n'est
   * pas renouvelé : une reprise plus longue que lui redeviendrait libre, et une autre voie la
   * reprendrait pendant qu'elle tourne. La personne est notée dans la même prise que sa reprise,
   * une prise à la fois, sans quoi deux voies prendraient ensemble deux reprises d'une personne.
   */
  const personnesEnCours = new Set<string>();
  let prises: Promise<unknown> = Promise.resolve();
  const uneApresLautre = <T>(prise: () => Promise<T>): Promise<T> => {
    const tour = prises.then(prise, prise);
    prises = tour.catch(() => undefined);
    return tour;
  };
  /** Rien quand aucune reprise ne tourne : la prise reste celle d'avant, sans condition. */
  const horsDesPersonnesEnCours = (): SQL | undefined =>
    personnesEnCours.size === 0
      ? undefined
      : sql`coalesce("work_items"."payload" ->> 'ownerUserId', '') not in (${sql.join(
          [...personnesEnCours].map((personne) => sql`${personne}`),
          sql`, `,
        )})`;

  /*
   * Escouade (#457, revue de la PR 489) : une reprise coupée par un redémarrage a-t-elle pu agir ?
   * Seule une reprise qui a pu agir n'est jamais refaite (`cutOff`, plus bas). Les autres reprennent
   * le chemin normal, aussi sûr qu'un premier essai :
   * - une demande encore `approved` ou `denied`, sans résultat : rien n'est parti. L'action ne part
   *   qu'une fois, après `consume`, et le tour seulement après `saveResult` (`service.ts`, `resume`).
   *   Traitée comme coupée, la décision de la personne était perdue, et elle lisait qu'une partie
   *   était peut-être faite, même après un refus ;
   * - une demande `completed` : tout est fait, seule la file n'était pas finie. Le chemin normal la
   *   finit sans rien dire ;
   * - une demande qui n'existe plus : le chemin normal la clôt, avec sa ligne au registre ;
   * - le run d'un objectif qui attend cette demande, son résultat enregistré : la suite n'est qu'une
   *   écriture en base (`resumeWaiting`, sans effet si le run n'attend plus), pas un tour. Coupé,
   *   l'objectif restait « en attente » pour toujours.
   * Une demande `consumed` sans résultat (coupée pendant l'action), ou dont le résultat est
   * enregistré et le tour de la conversation peut-être parti, a pu agir.
   */
  const peutAvoirAgi = async (item: WorkItem): Promise<boolean> => {
    const parsed = resumePayloadSchema.safeParse(item.payload);
    if (!parsed.success) return true;
    const { ownerUserId, approvalId } = parsed.data;
    let request: Awaited<ReturnType<typeof approvalService.store.get>>;
    try {
      request = await approvalService.store.get(ownerUserId, approvalId);
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) return false;
      throw error;
    }
    if (request.status === "completed" || request.status === "pending")
      return false;
    if (!request.result) return request.status === "consumed";
    const [objectif] = await database
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      )
      .limit(1);
    return !objectif;
  };

  /*
   * Escouade (#457) : UNE REPRISE COUPÉE QUI A PU AGIR N'EST JAMAIS REFAITE. Le serveur s'est arrêté
   * pendant la reprise (un redémarrage, une panne) : elle est restée prise, son bail passé. L'action
   * validée a pu être faite, ou le tour qui reprenait la conversation a pu agir (envoyer, écrire),
   * et rien ne dit jusqu'où il est allé. Refaite, la reprise refaisait ce tour depuis le même
   * endroit ; à son cinquième essai, elle restait prise, et personne n'était prévenu. C'est la règle
   * des réponses reprises (#435, `person-response-sweep.ts`).
   *
   * Finie d'abord, avec sa raison pour l'exploitant : rien ne la prend plus, et la tâche ne se lit
   * plus « au travail ». Une seule prise la tient à la fois (`claim`), et seule celle qui la finit
   * continue : l'avis part au plus une fois, même à plusieurs réplicas. Puis la demande est close
   * (`completed`), avec cette raison si rien n'était enregistré, la ligne d'un groupe qui l'attendait
   * est close avec la phrase de la coupure, et le collègue IA le dit, dans la conversation, directe
   * ou de groupe, et là où la personne a pu décider (Slack, téléphone).
   */
  const cutOff = async (item: WorkItem) => {
    if (
      !(await approvalQueue.finish({
        kind: item.kind,
        key: item.key,
        owner: approvalOwner,
        reason: RESUME_CUT_OFF_REASON,
      }))
    )
      return;
    console.warn(
      JSON.stringify({
        type: "approval-resume-cut-off",
        timestamp: new Date().toISOString(),
      }),
    );
    const parsed = resumePayloadSchema.safeParse(item.payload);
    if (!parsed.success) return;
    const { ownerUserId, approvalId } = parsed.data;
    try {
      const request = await approvalService.store.get(ownerUserId, approvalId);
      if (request.status === "completed" || request.status === "pending")
        return;
      if (!request.result)
        await approvalService.store.saveResult(ownerUserId, approvalId, {
          content: RESUME_CUT_OFF_REASON,
          error: RESUME_CUT_OFF_REASON,
        });
      await approvalService.store.finish(ownerUserId, approvalId);
      await groupConversations.closeWaiting(approvalId, RESUME_CUT_OFF_LINE);
      const threadId =
        request.action.continuation?.threadId ?? request.action.threadId;
      const source = await deps.sourceForCoordinationRun({
        actorId: ownerUserId,
        botId: request.action.botId,
        runId: request.action.runId,
        threadId,
        depth: 0,
      });
      if (!source) return;
      const line = {
        id: `approval:${approvalId}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      };
      await channelStore.recordActivity(
        await actorFor(ownerUserId),
        source.channelId,
        { text: line.text, agentId: request.action.botId, at: new Date() },
        { id: line.id },
      );
      await deps.notify(
        {
          ownerUserId,
          channelId: source.channelId,
          agentId: request.action.botId,
          threadId,
        },
        { ...line, kind: "reply" },
      );
    } catch (error) {
      // La demande partie avec sa personne : il n'y a plus personne à prévenir.
      if (error instanceof ApprovalNotFoundError) return;
      console.error(
        JSON.stringify({
          type: "approval-resume-cut-off-notice-error",
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        }),
      );
    }
  };

  /**
   * One decided approval off the queue. `orphan` when its request was gone and the item was closed,
   * which costs the pass nothing (Escouade, #375); `done` for anything else, including nothing due
   * and a failure, which is logged here. `only` narrows which item is taken.
   */
  const resumeOne = async (only?: SQL): Promise<"orphan" | "done"> => {
    let personne: string | undefined;
    try {
      const item = await uneApresLautre(async () => {
        const condition =
          and(TO_CARRY_ON, only, horsDesPersonnesEnCours()) ?? TO_CARRY_ON;
        const [pris] = await approvalQueue.claim({
          kind: "approval.resume",
          owner: approvalOwner,
          leaseMs: 15 * 60_000,
          limit: 1,
          // Escouade (#457) : un de plus, que seules les reprises coupées atteignent (`TO_CARRY_ON`).
          maxAttempts: DEFAULT_MAX_ATTEMPTS + 1,
          only: condition,
        });
        const sienne = pris?.payload.ownerUserId;
        if (typeof sienne === "string") {
          personne = sienne;
          personnesEnCours.add(sienne);
        }
        return pris;
      });
      if (!item) return "done";
      /*
       * Escouade (#457) : coupée après avoir peut-être agi, jamais refaite, ni rendue pour un autre
       * essai. Hors du `try` d'en dessous, qui rend la reprise, ou l'abandonne en reprenant la
       * conversation. Coupée sans avoir rien pu faire, elle prend le chemin normal (`peutAvoirAgi`).
       */
      if (item.cutOff && (await peutAvoirAgi(item))) {
        await cutOff(item);
        return "done";
      }
      // Set once the item is understood, so its last failed try can still tell the Bot.
      let abandon: ((reason: string) => Promise<void>) | undefined;
      try {
        const input = resumePayloadSchema.parse(item.payload);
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
    } finally {
      // Escouade (#385) : après `finish` ou `release`, jamais avant.
      if (personne !== undefined) personnesEnCours.delete(personne);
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

/**
 * Escouade (#385) : la boucle de reprise telle que le serveur la lance. `lanes` voies jouent le
 * même passage, chacune à son rythme : une voie repasse `everyMs` après la fin de son passage, et
 * une reprise lente n'arrête que sa voie. Le passage doit être un seul et même
 * `createApprovalResumeTick`, partagé par les voies : c'est lui qui tient les personnes en cours.
 */
export function repeatApprovalResumes(
  tick: () => Promise<void>,
  options: {
    lanes?: number;
    everyMs?: number;
    schedule?: Parameters<typeof repeatAfterEach>[2];
  } = {},
): Repeating {
  const voies = Array.from({ length: options.lanes ?? RESUME_LANES }, () =>
    repeatAfterEach(tick, options.everyMs ?? 2_000, options.schedule),
  );
  return {
    stop: () => {
      for (const voie of voies) voie.stop();
    },
  };
}
