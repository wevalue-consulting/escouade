import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  createTurnRunner,
  isTurnStopped,
  type TurnRunner,
} from "@openbot/toolkit/run-turn";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { RunAssertion } from "../agents/callback-token";
import type { AgentActor } from "../agents/profile-types";
import { inscrireLArret } from "../agents/tour-arrete";
import type { AuditStore } from "../audit";
import type { ChannelStore } from "../channels/routes";
import { reasonWithoutStatement } from "../db/query-failure";
import type { DeliveryScope } from "../delivery/types";
import {
  type EcartDeLaPersonne,
  REPONSE_NON_VERIFIEE,
  reponseNonRepriseParce,
} from "../people/ecart";
import { BUSY_RETRY, type BusyRetry } from "../responsibilities/engine";
import type { ResponsibilityStore } from "../responsibilities/types";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import { failureReason, plainFailure } from "../tasks/state";
import type { WorkItem, WorkQueue } from "../work/queue";
import { runInSourceThread } from "../plugins/group-source";
import { PERSON_QUESTION_RETENTION_MS } from "./purge";
import { resumePersonQuestion } from "./question-resume";
import {
  PERSON_RESPONSE_ATTEMPTS,
  type PersonQuestion,
  personQuestionSchema,
  questionConversationBot,
} from "./questions";
import { ApprovalRefusedError } from "./types";

const responsePayloadSchema = z.object({
  ownerUserId: z.string().min(1),
  // The saved question, initiator included, so the answer resumes the turn that asked.
  question: personQuestionSchema,
  response: z.string().min(1).max(6000),
});
type ResponsePayload = z.infer<typeof responsePayloadSchema>;

/**
 * Escouade (#410) : ce que le collègue IA dit dans la conversation quand il n'a pas pu reprendre la
 * réponse de la personne. Une seule phrase, pour que la liste des tâches la montre en entier comme
 * prochaine étape (`replyTail` garde la dernière phrase). La raison est dite en mots simples
 * (`plainFailure`), jamais l'erreur elle-même, qui reste sur la ligne de la file pour l'exploitant.
 */
export const notPickedUpLine = (reason: string) =>
  `I couldn't pick up your answer (${reason}), so please send it again.`;

/**
 * Escouade (#435) : ce que le collègue IA dit d'une reprise coupée (`cutOff`, plus bas). Le tour
 * coupé a pu agir avant de l'être, et rien ne dit s'il l'a fait : la personne regarde avant de
 * renvoyer sa réponse. Une seule phrase, comme {@link notPickedUpLine}.
 */
export const CUT_OFF_LINE =
  "I was cut off partway through picking up your answer, so some of it may already be done: check before you send it again.";

/** Escouade (#435) : la raison d'une reprise coupée, sur la ligne de la file, pour l'exploitant. */
const CUT_OFF_REASON =
  "The resumed turn was cut off partway through, by a restart or a crash, and is never run again.";

/**
 * Escouade (#435) : combien de temps la boucle tient une réponse qu'elle reprend, sans la
 * renouveler. Le double de l'échéance d'un tour (`TURN_LIMITS.turnTimeoutMs`, 5 minutes, plus
 * `abortGraceMs`, 5 secondes) : après le tour, il ne reste que des écritures en base (la ligne de la
 * conversation, la boîte d'envoi). Un bail passé sur une réponse encore prise est donc celui d'un
 * serveur arrêté pendant la reprise, pas d'un tour encore en cours (`person-response-lease.test.ts`).
 *
 * Escouade (#457) : le minuteur d'un tour ne part qu'après ce qui le précède (l'admission, la
 * conversation, son historique, la construction du collègue IA, ses outils, le verrou), que
 * `turnTimeoutMs` ne borne pas. Le double de l'échéance laisse à ces étapes, des lectures en base
 * ou en mémoire, une marge de près de cinq minutes. Et l'échéance est celle que le lanceur reçoit
 * vraiment : la boucle n'accepte que des lanceurs faits par {@link lanceurDesReprises}, qui ne
 * reçoit pas d'autre échéance que celle par défaut, et le test le vérifie sur le tour qu'il lance.
 */
export const PERSON_RESPONSE_LEASE_MS = 10 * 60_000;

/** Escouade (#457) : un lanceur fait par {@link lanceurDesReprises}, et par rien d'autre. */
declare const echeanceParDefaut: unique symbol;
export type LanceurDesReprises = TurnRunner & {
  readonly [echeanceParDefaut]: true;
};

/**
 * Escouade (#457) : le lanceur des tours que la boucle des réponses reprend, celui d'une question
 * posée dans une conversation et celui d'une question d'objectif (`index.ts`). Ni échéance ni délai
 * d'arrêt : ceux de `TURN_LIMITS`, que {@link PERSON_RESPONSE_LEASE_MS} double. Avant, rien ne
 * tenait ce lien : un `turnTimeoutMs` passé un jour au lanceur dans `index.ts` aurait laissé un tour
 * encore en cours dépasser le bail, et la personne aurait lu qu'il avait été coupé, puis sa réponse.
 */
export function lanceurDesReprises(
  options: Omit<
    Parameters<typeof createTurnRunner>[0],
    "turnTimeoutMs" | "abortGraceMs"
  >,
): LanceurDesReprises {
  return runInSourceThread(createTurnRunner(options)) as LanceurDesReprises;
}

/** Ce qu'une reprise dit de son travail, comme les autres tours du serveur (`delivery/turn.ts`). */
export type SignauxDeReprise = {
  channels: Pick<ChannelStore, "signalBusy">;
  /** Retire ce tour de l'état « travaille » du fil sans rien annoncer (`forgetTurn`). */
  forgetTurn: (threadId: string, turn: string) => Promise<void>;
};

/**
 * Escouade (#1901) : une reprise (après une validation, une réponse, une connexion ou une aide) dit
 * « travaille » à son début et « a fini » à sa fin, comme une livraison, une tâche ou une tâche
 * programmée. Avant, elle n'en disait rien : un message écrit juste avant sa fin restait « En
 * attente » jusqu'à la relecture périodique de l'onglet, 15 secondes plus tard, et une autre
 * réplique lisait la conversation libre pendant qu'elle tournait.
 *
 * Seulement autour des reprises : une livraison, une tâche et la file des messages passent par le
 * même lanceur et annoncent déjà leur tour. Un signal perdu ne fait jamais échouer la reprise : la
 * file retombe sur la relecture périodique.
 */
export function repriseAnnoncee(
  lanceur: LanceurDesReprises,
  { channels, forgetTurn }: SignauxDeReprise,
): LanceurDesReprises {
  const annoncee: TurnRunner = async (input) => {
    const tour = `reprise:${randomUUID()}`;
    await channels.signalBusy(input.threadId, true, tour).catch(() => {});
    let refusee = false;
    try {
      return await lanceur(input);
    } catch (error) {
      refusee = isThreadBusy(error);
      throw error;
    } finally {
      // Refusée par le verrou, la conversation est à un autre tour : son point reste allumé (#512).
      await (refusee
        ? forgetTurn(input.threadId, tour)
        : channels.signalBusy(input.threadId, false, tour)
      ).catch(() => {});
    }
  };
  return annoncee as LanceurDesReprises;
}

/**
 * Escouade (#435) : ce que la boucle prend. Une réponse à reprendre, sous son nombre d'essais ; ou
 * une reprise coupée : prise à son dernier essai et jamais rendue (`claimed_by` encore posé), son
 * bail passé. Une réponse rendue après un échec n'a plus de `claimed_by` : elle n'est pas prise de
 * nouveau, et la personne n'est pas prévenue deux fois. Une reprise coupée depuis plus de
 * {@link PERSON_QUESTION_RETENTION_MS} part avec la purge, sans avis, comme une réponse arrêtée de
 * cet âge (#410).
 */
const TO_CARRY_ON = sql`(
  "work_items"."attempts" < ${PERSON_RESPONSE_ATTEMPTS}
  or (
    "work_items"."attempts" = ${PERSON_RESPONSE_ATTEMPTS}
    and "work_items"."claimed_by" is not null
    and "work_items"."updated_at" > now() - make_interval(secs => ${PERSON_QUESTION_RETENTION_MS / 1000})
  )
  or (
    "work_items"."payload"->>'deadlineNotice' = 'true'
    and ("work_items"."attempts" = ${PERSON_RESPONSE_ATTEMPTS}
      or "work_items"."created_at" > now() - make_interval(secs => ${PERSON_QUESTION_RETENTION_MS / 1000}))
  )
)`;

const logged = (type: string) => (error: unknown) =>
  console.error(
    JSON.stringify({
      type,
      error: reasonWithoutStatement(error),
      timestamp: new Date().toISOString(),
    }),
  );

/**
 * One pass of the person-response loop: claim a person's answer to a Bot's question, check the
 * question still belongs where it was asked, resume the turn that asked it, and post the reply
 * back to the channel the question came from.
 *
 * Moved out of index.ts verbatim. `notify` is taken as a function because index.ts assigns
 * delivery after this loop is created: the loop reads it when it runs, never when it is built.
 *
 * Escouade (#410) : une réponse est reprise une fois ({@link PERSON_RESPONSE_ATTEMPTS}), et ce qui
 * arrête son tour n'est pas toujours un échec :
 * - le tour s'arrête sur une autre validation ou une autre question : la réponse est reprise, la
 *   conversation dit ce qu'elle attend, et la demande ouverte reprendra la suite ;
 * - la conversation est occupée par un autre tour : rien n'a tourné, la réponse attend sans
 *   compter d'essai ;
 * - le tour a tourné, puis son annonce échoue : la réponse est reprise quand même ;
 * - le tour échoue : la réponse s'arrête, et la personne l'apprend dans la conversation, et là où
 *   elle a pu répondre (Slack, téléphone).
 * Avant, chacun de ces cas laissait la réponse en file à son unique essai, jamais finie : sa tâche
 * se lisait « au travail » pour toujours, et personne n'était prévenu.
 *
 * Escouade (#435) : et le serveur s'arrête pendant le tour repris (un redémarrage) : la reprise
 * coupée n'est jamais refaite, et la personne l'apprend de même, au premier passage d'une boucle
 * après la fin de son bail (`cutOff`). Avant, elle restait prise, et personne n'était prévenu.
 */
export function createPersonResponseTick(deps: {
  recordDeadlineLine: (line: DeadlineLine) => Promise<void>;
  approvalQueue: WorkQueue;
  personResponseOwner: string;
  authoriseQuestion: (question: PersonQuestion) => Promise<unknown>;
  /** Escouade (#457) : fait par {@link lanceurDesReprises}, pour que le bail tienne. */
  approvalContinuationRunner: LanceurDesReprises;
  responsibilityStore: ResponsibilityStore;
  responsibilityAnswerTurn: (
    ...input: Parameters<
      NonNullable<
        Parameters<typeof resumePersonQuestion>[0]["responsibilityTurn"]
      >
    >
  ) => LanceurDesReprises;
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string } | null | undefined>;
  channelStore: ChannelStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  notify: (
    scope: DeliveryScope,
    input: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  /**
   * Escouade (#410) : combien de temps une réponse attend une conversation occupée, comme le run
   * d'un objectif. `BUSY_RETRY` sauf en test.
   */
  busyRetry?: BusyRetry;
  /** Escouade (#603) : où s'écrit la ligne d'un tour arrêté (`agent.turn_stopped`). */
  auditStore: AuditStore;
  /**
   * Escouade (#663) : la personne qui a répondu est-elle écartée, lu en base avant chaque reprise
   * (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
   */
  ecart: EcartDeLaPersonne;
}): () => Promise<void> {
  const {
    approvalQueue,
    personResponseOwner,
    authoriseQuestion,
    approvalContinuationRunner,
    responsibilityStore,
    responsibilityAnswerTurn,
    sourceForCoordinationRun,
    channelStore,
    actorFor,
  } = deps;
  const busyRetry = deps.busyRetry ?? BUSY_RETRY;
  const ours = (item: WorkItem) => ({
    kind: item.kind,
    key: item.key,
    owner: personResponseOwner,
  });

  /**
   * A line in the conversation the question came from, in the Bot's name, and, for what the person
   * needs to hear wherever they are, the same line in Slack, SMS or the phone.
   */
  const say = async (
    payload: ResponsePayload,
    line: { id: string; text: string },
    elsewhere: boolean,
  ) => {
    const agentId = questionConversationBot(payload.question);
    const source = await sourceForCoordinationRun({
      ...payload.question,
      botId: agentId,
      depth: 0,
    });
    if (!source) return;
    await channelStore.recordActivity(
      await actorFor(payload.ownerUserId),
      source.channelId,
      { text: line.text, agentId, at: new Date() },
      { id: line.id },
    );
    if (elsewhere)
      await deps.notify(
        {
          ownerUserId: payload.ownerUserId,
          channelId: source.channelId,
          agentId,
          threadId: payload.question.threadId,
        },
        { ...line, kind: "reply" },
      );
  };

  // L'unique tour a atteint son délai. La file ne porte plus que cet avis, avec le même
  // identifiant si l'écriture a abouti juste avant une coupure.
  const announceDeadline = async (item: WorkItem) => {
    const payload = responsePayloadSchema.parse(item.payload);
    const line = {
      id: `person-response:${item.key}:deadline`,
      text: "J'ai reçu votre réponse. Le délai a expiré avant que je termine. Certaines actions ont pu aboutir.",
    };
    try {
      await deps.recordDeadlineLine({
        ownerUserId: payload.ownerUserId,
        threadId: payload.question.threadId,
        agentId: questionConversationBot(payload.question),
        ...line,
      });
    } catch (error) {
      if (error instanceof ThreadNotFoundError) {
        if (
          await approvalQueue.finish({
            ...ours(item),
            reason:
              "La conversation est introuvable. L'avis de délai est abandonné.",
          })
        ) {
          console.warn(
            JSON.stringify({
              type: "person-response-deadline-thread-gone",
              timestamp: new Date().toISOString(),
            }),
          );
        }
        return;
      }
      await approvalQueue.release({ ...ours(item), delayMs: 60_000 });
      throw error;
    }
    if (await approvalQueue.finish(ours(item)))
      await say(payload, line, false).catch(
        logged("person-response-notice-error"),
      );
  };

  /** The answer, resumed as the same kind of turn that asked. */
  const carryOn = async (item: WorkItem) => {
    const payload = responsePayloadSchema.parse(item.payload);
    if (payload.ownerUserId !== payload.question.actorId)
      throw new ApprovalRefusedError(
        "The saved question owner does not match.",
      );
    await authoriseQuestion(payload.question);
    const outcome = await resumePersonQuestion({
      ownerUserId: payload.ownerUserId,
      question: payload.question,
      response: payload.response,
      messageId: `person-response:${item.key}`,
      runTurn: approvalContinuationRunner,
      responsibilities: responsibilityStore,
      responsibilityTurn: responsibilityAnswerTurn,
    });
    return { payload, replyText: outcome.replyText };
  };

  /** Escouade (#410) : la réponse n'a pas été reprise jusqu'au bout. Rethrows a real failure. */
  const notCarriedOn = async (item: WorkItem, error: unknown) => {
    const parsed = responsePayloadSchema.safeParse(item.payload);
    const payload = parsed.success ? parsed.data : undefined;
    // Escouade (#435) : avec le code d'un refus du verrou, que `plainFailure` reconnaît.
    const reason = failureReason(error);
    /*
     * S'ARRÊTER POUR LA PERSONNE N'EST PAS ÉCHOUER. Le tour repris est allé jusqu'à une autre action
     * à valider, ou une autre question : la demande ouverte attend la personne, et c'est elle qui
     * reprendra la suite. La réponse est donc reprise : finie, et la conversation dit ce qu'elle
     * attend, comme à la reprise d'une validation (`resume-sweep.ts`) et au tour d'une tâche
     * (`tasks/turn.ts`). Prise pour un échec, elle restait en file, et sa tâche « au travail » même
     * une fois la demande tranchée.
     */
    if (error instanceof HeadlessToolSuspension && payload) {
      await say(
        payload,
        { id: `person-response:${item.key}:waiting`, text: error.message },
        false,
      ).catch(logged("person-response-waiting-error"));
      if (!(await approvalQueue.finish(ours(item))))
        throw new Error(
          "The question response lease was lost before completion.",
        );
      return;
    }
    // Un tour arrêté ne repart pas. La personne connaît son propre Stop, le délai est annoncé.
    if (isTurnStopped(error) && payload) {
      const closed =
        error.stoppedBy === "deadline"
          ? await approvalQueue.release({
              ...ours(item),
              delayMs: 0,
              payload: { deadlineNotice: true },
            })
          : await approvalQueue.finish(ours(item));
      if (!closed)
        throw new Error(
          "The question response lease was lost before completion.",
        );
      await inscrireLArret(deps.auditStore, {
        error,
        ownerUserId: payload.ownerUserId,
        agentId: questionConversationBot(payload.question),
        threadId: payload.question.threadId,
        work: "question_response",
        ref: item.key,
      });
      return;
    }
    /*
     * UNE CONVERSATION OCCUPÉE N'EST PAS UN ÉCHEC. Un autre tour tenait la conversation : le verrou
     * est pris avant que rien ne tourne, donc rien n'a tourné. La réponse est rendue sans essai
     * compté, après une attente qui double, comme le run d'un objectif (`responsibilities/engine.ts`)
     * et un relais (`agents/handoff-runner.ts`). Au bout de ses attentes, c'est un échec, dit à la
     * personne comme les autres.
     */
    if (isThreadBusy(error)) {
      const waited = Number(item.payload.busyRetries ?? 0);
      const tries = Number.isFinite(waited) ? waited : 0;
      if (tries < busyRetry.tries) {
        if (
          !(await approvalQueue.release({
            ...ours(item),
            delayMs: Math.min(busyRetry.firstMs * 2 ** tries, busyRetry.maxMs),
            reason,
            uncounted: true,
            payload: { busyRetries: tries + 1 },
          }))
        )
          throw new Error(
            "The question response lease was lost before it could wait.",
          );
        return;
      }
    }
    /*
     * L'ÉCHEC, DIT À LA PERSONNE. Rendue avec sa raison (`last_error`, pour l'exploitant), la réponse
     * reste à son unique essai : aucune prise ne la reprend, l'état des tâches ne la lit plus, et la
     * purge la retire sept jours plus tard (`PERSON_RESPONSE_ATTEMPTS`). Rendue d'abord, pour que ce
     * qui est dit ensuite ne puisse pas la laisser prise. Puis le collègue IA le dit, dans la
     * conversation et là où la personne a pu répondre : sans quoi elle attendait sa réponse sans fin.
     */
    await approvalQueue.release({ ...ours(item), delayMs: 0, reason });
    if (payload)
      await say(
        payload,
        {
          id: `person-response:${item.key}:failed`,
          text: notPickedUpLine(plainFailure(reason)),
        },
        true,
      ).catch(logged("person-response-notice-error"));
    throw error;
  };

  /*
   * Escouade (#435) : UNE REPRISE COUPÉE N'EST JAMAIS REFAITE. Le serveur s'est arrêté pendant le
   * tour repris (un redémarrage, une panne) : la réponse est restée prise, à son dernier essai, son
   * bail passé. Le tour a pu agir avant d'être coupé (envoyer, écrire), et rien ne dit s'il l'a
   * fait : le refaire pourrait refaire ce qu'il a fait. La personne l'apprend donc, dans la
   * conversation et là où elle a pu répondre, comme d'un échec (même identifiant, `:failed`).
   *
   * Rendue d'abord, comme un échec, et comptée : la file dit qu'elle a été remise deux fois, dont une
   * pour cet avis, et rien ne la prend plus (`TO_CARRY_ON`). L'état des tâches ne la lit plus au
   * travail, et la purge la retire sept jours plus tard. Deux réplicas ne la prennent jamais
   * ensemble (`claim`) : l'avis part une fois. Un serveur arrêté entre les deux ne le redit pas.
   */
  const cutOff = async (item: WorkItem) => {
    if (
      !(await approvalQueue.release({
        ...ours(item),
        delayMs: 0,
        reason: CUT_OFF_REASON,
      }))
    )
      throw new Error(
        "The question response lease was lost before the cut-off notice.",
      );
    console.warn(
      JSON.stringify({
        type: "person-response-cut-off",
        timestamp: new Date().toISOString(),
      }),
    );
    const parsed = responsePayloadSchema.safeParse(item.payload);
    if (!parsed.success) return;
    /*
     * Escouade (#663, revue de la PR 676) : RIEN N'EST DIT AU NOM D'UNE PERSONNE ÉCARTÉE. L'avis
     * s'écrit dans la conversation de la question, en son nom ; dans un groupe, dans l'aperçu que
     * tous les membres lisent. Retirée, ou sans rôle : la réponse est rendue comme pour tout le
     * monde, avec sa raison sur la ligne de la file, et rien n'est dit, comme pour la reprise coupée
     * d'une validation (`resume-sweep.ts`). Une vérification qui n'a pas pu lire n'est pas une
     * réponse. Sans vérification, aucun avis ne part.
     */
    let ecartee: Awaited<ReturnType<EcartDeLaPersonne>> = null;
    try {
      ecartee = await deps.ecart(parsed.data.ownerUserId);
    } catch (error) {
      logged("person-response-owner-unchecked")(error);
      return;
    }
    if (ecartee) return;
    await say(
      parsed.data,
      { id: `person-response:${item.key}:failed`, text: CUT_OFF_LINE },
      true,
    ).catch(logged("person-response-notice-error"));
  };

  /*
   * Escouade (#663) : LA RÉPONSE D'UNE PERSONNE ÉCARTÉE N'EST PAS REPRISE. Elle a répondu, puis son
   * accès a été retiré, ou elle n'a plus de rôle, avant que la boucle passe. Le tour repris agirait
   * en son nom : il ne part pas. La réponse est finie, sans essai compté, avec sa raison sur la
   * ligne de la file, et rien n'est dit : ni dans la conversation, ni hors de l'écran, où les canaux
   * de remise la refusent. Lu avant `authoriseQuestion`, qui lit le rôle par `actorFor` et lève sans
   * rôle : la réponse aurait été lue en échec, et la personne prévenue.
   *
   * Une panne n'est pas une réponse : la réponse est rendue sans essai compté, sans rien dire, et
   * la boucle la reprend plus tard, où la vérification relit.
   *
   * Vrai quand la réponse a été prise en charge : rien d'autre n'est à faire.
   */
  const ecarteeSansReprise = async (item: WorkItem): Promise<boolean> => {
    const parsed = responsePayloadSchema.safeParse(item.payload);
    // Illisible, la réponse prend le chemin d'avant, qui la refuse (`carryOn`).
    if (!parsed.success) return false;
    let ecartee: Awaited<ReturnType<EcartDeLaPersonne>>;
    try {
      ecartee = await deps.ecart(parsed.data.ownerUserId);
    } catch (error) {
      logged("person-response-owner-unchecked")(error);
      if (
        !(await approvalQueue.release({
          ...ours(item),
          delayMs: 60_000,
          reason: REPONSE_NON_VERIFIEE,
          uncounted: true,
        }))
      )
        throw new Error(
          "The question response lease was lost before it could wait.",
        );
      return true;
    }
    if (!ecartee) return false;
    if (
      !(await approvalQueue.finish({
        ...ours(item),
        reason: reponseNonRepriseParce(ecartee),
      }))
    )
      throw new Error(
        "The question response lease was lost before completion.",
      );
    return true;
  };

  return async () => {
    try {
      const [item] = await approvalQueue.claim({
        kind: "person.response",
        owner: personResponseOwner,
        leaseMs: PERSON_RESPONSE_LEASE_MS,
        limit: 1,
        // TO_CARRY_ON limite les tours et les reprises coupées. Un avis seul peut être repris.
        maxAttempts: Number.POSITIVE_INFINITY,
        only: TO_CARRY_ON,
      });
      if (!item) return;
      if (item.payload.deadlineNotice === true) {
        await announceDeadline(item);
        return;
      }
      // Prise une fois de plus que son nombre d'essais : c'est une reprise coupée, jamais refaite.
      if (item.attempts > PERSON_RESPONSE_ATTEMPTS) {
        await cutOff(item);
        return;
      }
      // Escouade (#663) : une personne écartée, aucun tour en son nom.
      if (await ecarteeSansReprise(item)) return;
      let carried: Awaited<ReturnType<typeof carryOn>>;
      try {
        carried = await carryOn(item);
      } catch (error) {
        await notCarriedOn(item, error);
        return;
      }
      /*
       * Escouade (#410) : le tour a tourné, la réponse est reprise. Ce qui suit ne fait que
       * l'annoncer : une annonce en échec est notée au journal, et la réponse est finie quand même.
       * Rendue, elle restait en file à son unique essai, et sa tâche « au travail ».
       */
      if (carried.replyText)
        await say(
          carried.payload,
          { id: `person-response:${item.key}`, text: carried.replyText },
          true,
        ).catch(logged("person-response-announce-error"));
      if (!(await approvalQueue.finish(ours(item))))
        throw new Error(
          "The question response lease was lost before completion.",
        );
    } catch (error) {
      logged("person-response-error")(error);
    }
  };
}
