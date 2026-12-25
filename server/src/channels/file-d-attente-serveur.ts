// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { attachmentUrl, classifyAttachment } from "@openbot/shared/attachments";
import {
  type ClaimWire,
  messagesReunis,
  type QueuedAttachmentWire,
} from "@openbot/shared/file-d-attente";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy, ThreadBusyError } from "@openbot/toolkit/lease";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { and, eq, inArray, isNull, not, or, sql } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type { LanceurDesReprises } from "../approvals/person-response-sweep";
import {
  type ApprovalQuestions,
  questionResponseMessage,
} from "../approvals/questions";
import { PERSON_INITIATOR } from "../audit";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelThreads,
  localThreads,
  queuedMessages,
  userRoles,
} from "../db/schema";
import { type EcartDeLaPersonne, SansRole } from "../people/ecart";
import {
  type FileDAttente,
  MAX_SERVER_ATTEMPTS,
  type QueueThread,
  recordTurnState,
  SERVER_DRAIN_DELAY_MS,
  travailleEnBase,
} from "./file-d-attente";
import type { ChannelStore } from "./routes";

/**
 * Escouade (#427, spec 14 §1) : le serveur prend les messages en attente que personne n'a pris.
 *
 * L'onglet ouvert les prend à la fin de son tour. Sans onglet (fermé, rechargé au mauvais moment,
 * ou un tour que le serveur faisait tourner : tâche programmée, relais, reprise après une
 * validation), ce balayage les prend {@link SERVER_DRAIN_DELAY_MS} après la fin du tour, en un seul
 * tour, par la porte d'admission des tours sans navigateur (pause, contrôles, budget, ligne
 * d'utilisation). Le délai laisse à l'onglet le temps de les prendre lui-même, avec son flux et son
 * bouton Arrêter.
 *
 * - **Une seule fois.** La prise est la même que celle de l'onglet : un passage conditionnel
 *   « en attente » → « envoyé ». Deux balayages, sur deux réplicas, ne prennent pas deux fois.
 * - **Fini sur une question** : les messages y répondent, comme la réponse tapée dans la
 *   conversation (`approvals/questions.ts`). Une question posée sous un autre tour (routine, relais)
 *   reprend ce tour par la boucle des réponses ; une question du tour de la personne est close, et
 *   la réponse part comme le tour suivant de la conversation.
 * - **Un tour qui a eu lieu ne repart pas**, quelle qu'en soit l'issue : une validation demandée
 *   (la conversation dit ce qu'elle attend, comme les autres tours sans navigateur), une question,
 *   un arrêt, une échéance, un tour vide, une erreur du modèle. Son message est dans le fil ; les
 *   lignes s'effacent.
 * - **Un tour qui échoue avant d'entrer dans le fil** (refus de la porte d'admission, panne) les
 *   rend à la file, à leur place, avec un essai de plus. Après {@link MAX_SERVER_ATTEMPTS} essais,
 *   le serveur ne reprend plus rien de ce fil, pas même un message arrivé ensuite, pour ne pas le
 *   faire partir avant eux : ils restent affichés, et la personne les envoie ou les retire. Un tour
 *   refusé parce qu'un autre tourne ne compte pas.
 * - **Une personne écartée** (accès retiré, plus de rôle, #645) : rien ne part en son nom. Ses
 *   messages attendent, comme après trois essais.
 * - **Ce qui reste en base.** Une ligne prise dont le message est déjà dans l'historique (l'onglet a
 *   été fermé avant de le dire) s'efface ici. Une ligne prise depuis {@link STALE_CLAIM_MS} sans
 *   que son message soit dans l'historique ni que le fil travaille (l'onglet a été fermé entre la
 *   prise et le tour) revient en attente. Un tour commencé a déjà son message dans l'historique
 *   (`runtime/tour-commence.ts`, #2050) : coupé par un arrêt du serveur, il ne repart pas. Rien ne
 *   revient non plus tant qu'un run de ce processus tourne dans ce fil (un onglet fermé dont le run
 *   continue ici), et la ligne s'efface si ce run a déjà mis son message dans le fil, en mémoire avant
 *   la base.
 * - **Un message lu entre deux pas** (#428, `remiseEntreDeuxPas`) : une fois le tour fini, son texte
 *   est dans l'historique, à sa place, et sa ligne s'efface ici. Lu depuis {@link STALE_CLAIM_MS}
 *   sans être dans l'historique ni que le fil travaille, il revient en attente et part au tour
 *   suivant ; pas tant qu'un run de ce processus tourne dans ce fil.
 * - **Plusieurs tours à la fois.** Un passage lance les tours dus sans attendre leur fin, au plus
 *   {@link MAX_SERVER_TURNS} à la fois par processus : un long tour ne retient pas les autres fils.
 */

/** Au-delà, une prise sans tour ni message dans l'historique est celle d'un onglet fermé. */
export const STALE_CLAIM_MS = 2 * 60_000;

/** Le rythme du balayage. Le délai de 30 secondes se compte en base, pas sur ce rythme. */
export const SERVER_DRAIN_EVERY_MS = 10_000;

/** Combien de fils un passage prend au plus : le suivant prend la suite. */
const THREADS_PER_PASS = 20;

/** Combien de tours de la file un processus fait tourner à la fois. */
export const MAX_SERVER_TURNS = 4;

/** Le contenu du message d'une prise, tel que l'onglet l'aurait envoyé (`toMessageContent`). */
export type TurnContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | {
          type: "image" | "document";
          source: { type: "url"; value: string };
          metadata: { attachmentId: string; filename: string };
        }
    >;

export function turnContent(
  text: string,
  files: readonly QueuedAttachmentWire[],
): TurnContent {
  if (files.length === 0) return text;
  const parts = files.map((file) => ({
    type:
      classifyAttachment(file.mimeType) === "image"
        ? ("image" as const)
        : ("document" as const),
    source: { type: "url" as const, value: attachmentUrl(file.id) },
    metadata: { attachmentId: file.id, filename: file.name },
  }));
  return text ? [{ type: "text" as const, text }, ...parts] : parts;
}

type QueueTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Le tour qu'une prise du serveur lance : le message de la personne, sous l'identifiant de la prise. */
export type QueueTurn = {
  ownerUserId: string;
  channelId: string;
  threadId: string;
  agentId: string;
  messageId: string;
  /** Vérifie la prise et inscrit ce tour dans la transaction de son activité. */
  reserve: (tx: QueueTransaction, name: string) => Promise<void>;
  /** Avant la validation de l'activité puis juste avant le lanceur. */
  checkAccess: (tx?: QueueTransaction) => Promise<void>;
  /** Durée pendant laquelle le tour de cette prise reste protégé après le commit. */
  remainingMs: (name: string) => Promise<number>;
  /** Les mots, pour la ligne de la conversation et l'instruction du tour. */
  text: string;
  content: TurnContent;
  signal?: AbortSignal;
};

/**
 * Le tour d'une prise du serveur, comme celui d'un message arrivé par la messagerie (`index.ts`,
 * `deliveryRouter`) : la ligne de la conversation, l'état « travaille » posé puis vidé quoi qu'il
 * arrive, et le tour de la personne lancé par le lanceur des reprises, dont la porte d'admission
 * est celle des tours sans navigateur (`serverTurnAdmission` : pause, contrôles, budget, ligne
 * d'utilisation). Un refus de la porte lève : la prise revient en file.
 *
 * S'ARRÊTER POUR LA PERSONNE N'EST PAS ÉCHOUER, comme pour les autres tours sans navigateur
 * (`routines/runner.ts`, `delivery/router.ts`, `approvals/person-response-sweep.ts`) : un tour allé
 * jusqu'à une action à valider a eu lieu, la carte attend la personne. La conversation dit ce qu'elle
 * attend, et le tour rend la main sans erreur.
 */
export function queueTurn(deps: {
  channels: Pick<ChannelStore, "recordActivity" | "signalBusy">;
  /**
   * Retire ce tour de l'état « travaille » du fil sans rien annoncer (`forgetTurn`), pour un tour
   * refusé par le verrou : le point « au travail » est celui de l'autre tour (#512).
   */
  forgetTurn: (threadId: string, turn: string) => Promise<void>;
  actorFor: (userId: string) => Promise<AgentActor>;
  runner: LanceurDesReprises;
}): (turn: QueueTurn) => Promise<void> {
  return async (turn) => {
    const actor = await deps.actorFor(turn.ownerUserId).catch((error) => {
      if (error instanceof SansRole) throw new OwnerExcluded();
      throw new OwnerUnchecked("queue-owner-unchecked", { cause: error });
    });
    if (actor.id !== turn.ownerUserId) throw new LostClaim();
    const busyTurn = `file:${turn.messageId}`;
    let reserved = false;
    await deps.channels.recordActivity(
      actor,
      turn.channelId,
      { text: turn.text, agentId: null, at: new Date() },
      {
        id: `queue-input:${turn.messageId}`,
        startTurn: {
          threadId: turn.threadId,
          checkAccess: turn.checkAccess,
          reserve: async (tx) => {
            await turn.reserve(tx, busyTurn);
            reserved = true;
          },
        },
      },
    );
    // Un adaptateur d'activité qui omettrait la réservation ne peut rien lancer.
    if (!reserved) throw new LostClaim();
    // L'activité peut avoir duré plus longtemps que le tour inscrit. Relire
    // après le commit et déduire aussi le temps de l'aller-retour en base.
    // Si la fenêtre ne suffit plus, laisser le ménage reprendre la prise
    // comme après une interruption, sans toucher au tour de son successeur.
    const before = performance.now();
    const remaining = await turn.remainingMs(busyTurn);
    // LanceurDesReprises impose les limites du toolkit (5 min puis 5 s
    // pour l'arrêt). Son minuteur ne couvre pas l'admission ni la préparation.
    // Borner aussi ces étapes : le lanceur vérifie le signal immédiatement
    // avant le run (#665), même si une attente n'a pas pu être interrompue.
    const budget = Math.floor(
      remaining - (performance.now() - before) - TURN_LIMITS.abortGraceMs,
    );
    if (!(budget > TURN_LIMITS.turnTimeoutMs)) throw new LostClaim();
    const deadline = AbortSignal.timeout(budget);
    let refused = false;
    try {
      await turn.checkAccess();
      deadline.throwIfAborted();
      const result = await deps.runner({
        ownerUserId: turn.ownerUserId,
        routineId: `queue:${turn.messageId}`,
        runId: crypto.randomUUID(),
        agentId: turn.agentId,
        threadId: turn.threadId,
        instruction: turn.text,
        userMessage: {
          id: turn.messageId,
          role: "user",
          content: turn.content,
        },
        initiator: PERSON_INITIATOR,
        signal: turn.signal
          ? AbortSignal.any([turn.signal, deadline])
          : deadline,
      });
      if (result.replyText)
        await deps.channels.recordActivity(
          actor,
          turn.channelId,
          { text: result.replyText, agentId: turn.agentId, at: new Date() },
          { id: `queue-reply:${turn.messageId}` },
        );
    } catch (error) {
      refused = isThreadBusy(error);
      if (!(error instanceof HeadlessToolSuspension)) throw error;
      await deps.channels.recordActivity(
        actor,
        turn.channelId,
        { text: error.message, agentId: turn.agentId, at: new Date() },
        { id: `queue-waiting:${turn.messageId}` },
      );
    } finally {
      // Refusé par le verrou, la conversation est à un autre tour : son point reste allumé.
      if (refused) await deps.forgetTurn(turn.threadId, busyTurn);
      else await deps.channels.signalBusy(turn.threadId, false, busyTurn);
    }
  };
}

/** La question qui attend la personne dans ce fil, telle que sa boîte la liste. */
export type OpenQuestion = { id: string; question: string };

export type FileServeurDeps = {
  database: Database;
  file: FileDAttente;
  /** Vrai quand une exécution tourne dans ce fil, dans ce processus. */
  running: (threadId: string) => boolean;
  /**
   * Escouade (#2151) : vrai quand le dernier tour du fil n'est qu'en mémoire. La ligne d'un message
   * qu'il porte est alors sa seule trace en base : elle reste jusqu'à ce que le tour soit écrit.
   */
  enRetard?: (threadId: string) => boolean;
  /** Le collègue IA de la conversation, quand elle en a un seul. */
  agentOf: (channelId: string) => Promise<string | null>;
  openQuestion: (thread: QueueThread) => Promise<OpenQuestion | null>;
  /**
   * Répond à la question avec ces mots. `"resumed"` : la boucle des réponses reprend le tour qui
   * l'a posée. `"here"` : la question est close, la réponse part comme le tour suivant de la
   * conversation. En cas de refus ou d'accusé perdu, seule la personne peut renvoyer les
   * messages encore en file.
   */
  answer: (
    thread: QueueThread,
    question: OpenQuestion,
    text: string,
    queueMessageId: string,
  ) => Promise<"resumed" | "here">;
  runTurn: (turn: QueueTurn) => Promise<void>;
  /**
   * La personne écartée (#645), lue en base avant chaque prise, comme avant chaque passage d'une
   * tâche programmée. Exigée, pour que le câblage ne puisse pas l'oublier.
   */
  ecart: EcartDeLaPersonne;
  log?: (entry: Record<string, unknown>) => void;
};

/**
 * Le collègue IA d'une conversation qui n'en a qu'un. Une conversation devenue de groupe depuis
 * (deux collègues IA ou plus) n'en a pas : le serveur n'envoie pas ses messages, qui restent en
 * base, retenus pour la personne, et partent avec la conversation quand elle est supprimée. L'écran
 * d'une conversation de groupe (`group-chat.tsx`) a sa propre file et ne les montre pas. Un collègue
 * IA externe est un collègue IA comme un autre : il reçoit les messages après son tour, par le même
 * tour.
 */
export function channelBotOf(database: Database) {
  return async (channelId: string): Promise<string | null> => {
    const bots = await database
      .select({ agentId: channelAgents.agentId })
      .from(channelAgents)
      .where(eq(channelAgents.channelId, channelId))
      .limit(2);
    return bots.length === 1 ? (bots[0]?.agentId ?? null) : null;
  };
}

/**
 * La question ouverte d'un fil, et la réponse que les messages y font, par la boîte des questions
 * de la personne (`approvals/questions.ts`), comme une réponse tapée dans la conversation
 * (`inConversation`).
 */
export function answersFromQueue(
  questions: Pick<ApprovalQuestions, "list" | "respond">,
): Pick<FileServeurDeps, "openQuestion" | "answer"> {
  return {
    openQuestion: async (thread) => {
      const found = (await questions.list(thread.userId)).find(
        (question) =>
          question.channelId === thread.channelId &&
          question.threadId === thread.threadId,
      );
      return found ? { id: found.id, question: found.question } : null;
    },
    answer: async (thread, question, text, queueMessageId) =>
      "continueHere" in
      (await questions.respond(thread.userId, question.id, text, {
        inConversation: true,
        queueMessageId,
        queueSource: "server",
      }))
        ? "here"
        : "resumed",
  };
}

/** Le message dont l'identifiant est déjà dans l'historique enregistré du fil. */
const historyId = sql`coalesce(${queuedMessages.answerMessageId}, ${queuedMessages.messageId})`;
const inHistory = sql`exists (select 1 from ${localThreads} where ${localThreads.id} = ${queuedMessages.threadId} and ${localThreads.messages} @> jsonb_build_array(jsonb_build_object('id', ${historyId})))`;

/** Le fil de la ligne travaille, d'après la base. */
const threadWorking = sql`exists (select 1 from ${channelThreads} where ${channelThreads.threadId} = ${queuedMessages.threadId} and ${travailleEnBase})`;

/** La prise ou la lecture entre deux pas date de plus de {@link STALE_CLAIM_MS}. */
const staleClaim = sql`${queuedMessages.claimedAt} < now() - make_interval(secs => ${STALE_CLAIM_MS / 1000})`;

function sentClaim(thread: QueueThread, messageId: string) {
  return and(
    eq(queuedMessages.threadId, thread.threadId),
    eq(queuedMessages.channelId, thread.channelId),
    eq(queuedMessages.userId, thread.userId),
    eq(queuedMessages.messageId, messageId),
    eq(queuedMessages.state, "sent"),
  );
}

/** Le ménage respecte working_until. Vérifier aussi l'échéance du tour précis :
 * un autre tour peut garder le fil au travail après l'expiration du nôtre. */
export async function remainingTurnMs(
  database: Database,
  thread: QueueThread,
  messageId: string,
  name: string,
): Promise<number> {
  const until = sql`(${channelThreads.workingTurns} ->> ${name}::text)::timestamptz`;
  const [row] = await database
    .select({
      ms: sql`extract(epoch from (least(${channelThreads.workingUntil}, ${until}) - statement_timestamp())) * 1000`.mapWith(
        Number,
      ),
    })
    .from(channelThreads)
    .innerJoin(
      queuedMessages,
      eq(queuedMessages.threadId, channelThreads.threadId),
    )
    .where(
      and(
        sentClaim(thread, messageId),
        sql`${channelThreads.workingUntil} is not null`,
        sql`${until} is not null`,
        not(inHistory),
      ),
    )
    .limit(1);
  return row?.ms ?? 0;
}

/** Abandonne le départ sans consommer ni rendre la prise. */
export class LostClaim extends Error {}

class OwnerExcluded extends Error {}
class OwnerUnchecked extends Error {}

async function checkOwner(
  ecart: EcartDeLaPersonne,
  userId: string,
  tx?: QueueTransaction,
) {
  const reason = await ecart(userId, tx).catch((error) => {
    throw new OwnerUnchecked("queue-owner-unchecked", { cause: error });
  });
  if (reason) throw new OwnerExcluded(reason);
}

/**
 * #1139 : après la résolution de la personne, dans la transaction de son activité.
 * Même ordre que take : le fil, puis toutes les lignes de la prise. NO KEY
 * UPDATE laisse la restitution vérifier ses clés étrangères sur le fil. L'UPDATE
 * suivant lit une heure fraîche après les éventuelles attentes des deux verrous.
 * Le balayage reprend le verrou du fil avant restitution : il voit ce tour
 * même si la prise renouvelée a expiré avant la validation de la transaction.
 */
export async function reserveQueuedTurn(
  tx: QueueTransaction,
  thread: QueueThread,
  claimed: ClaimWire,
  answering: boolean,
  busyTurn: string,
) {
  const [state] = await tx
    .select({ working: travailleEnBase })
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.threadId, thread.threadId),
        eq(channelThreads.channelId, thread.channelId),
        eq(channelThreads.userId, thread.userId),
      ),
    )
    .for("no key update");
  if (!state) throw new LostClaim();
  const claim = sentClaim(thread, claimed.messageId);
  const rows = await tx
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(claim)
    .orderBy(queuedMessages.arrival)
    .for("update");
  if (
    !rows.length ||
    rows.length !== claimed.messages.length ||
    rows.some(({ id }, i) => id !== claimed.messages[i]?.id)
  )
    throw new LostClaim();

  // #1144 : attendre tout changement de rôle en cours avant de dater le
  // renouvellement. Garder les rôles jusqu'à la validation de l'activité,
  // où checkAccess relit la personne après les éventuelles attentes.
  await tx
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, thread.userId))
    .for("share");

  const renewed = await tx
    .update(queuedMessages)
    .set({ claimedAt: sql`statement_timestamp()` })
    .where(
      and(
        claim,
        answering
          ? eq(queuedMessages.answerMessageId, claimed.messageId)
          : isNull(queuedMessages.answerMessageId),
        sql`${queuedMessages.claimedAt} >= statement_timestamp() - make_interval(secs => ${STALE_CLAIM_MS / 1000})`,
        not(inHistory),
      ),
    )
    .returning({ id: queuedMessages.id });
  if (renewed.length !== rows.length) throw new LostClaim();
  if (state.working) throw new ThreadBusyError(thread.threadId);
  await recordTurnState(tx, thread.threadId, true, busyTurn);
}

export function createFileServeur(deps: FileServeurDeps) {
  const { database, file } = deps;
  const log = deps.log ?? ((entry) => console.error(JSON.stringify(entry)));
  const occupe = (threadId: string) =>
    deps.running(threadId) || deps.enRetard?.(threadId) === true;
  /** Les tours de la file que ce processus fait tourner, par fil. */
  const turns = new Map<string, Promise<void>>();

  /** Ce qui reste d'un onglet fermé : effacé quand c'est parti, rendu quand ça n'est jamais parti. */
  const tidy = async (): Promise<void> => {
    await database
      .delete(queuedMessages)
      .where(and(eq(queuedMessages.state, "sent"), inHistory));
    // #1131, #1139 : la prise peut être prolongée ou le fil se mettre au
    // travail. giveBack revérifie ces conditions après avoir verrouillé le fil.
    const abandoned = and(staleClaim, not(inHistory), not(threadWorking));
    const stale = await database
      .selectDistinct({
        threadId: queuedMessages.threadId,
        channelId: queuedMessages.channelId,
        userId: queuedMessages.userId,
        messageId: queuedMessages.messageId,
      })
      .from(queuedMessages)
      .where(and(eq(queuedMessages.state, "sent"), abandoned));
    for (const { messageId, ...thread } of stale) {
      // Un run de ce processus la porte peut-être encore : il l'écrira dans le fil en finissant.
      if (!messageId || occupe(thread.threadId)) continue;
      // Effacée si son message est déjà dans le fil, sinon rendue à sa place ; l'onglet encore
      // ouvert, sur cet appareil ou un autre, la revoit (`announce`).
      await file.afterFailure(thread, messageId, "same", abandoned);
    }
    await tidyRead();
  };

  /**
   * Escouade (#428) : les messages lus entre deux pas, une fois le tour fini. Dans l'historique, la
   * ligne s'efface (et 👀 avec elle). Absente de l'historique depuis {@link STALE_CLAIM_MS} (le
   * serveur arrêté en plein tour, avant d'écrire l'exécution), elle revient en attente, à sa place.
   * Ni l'un ni l'autre tant que le fil travaille, ou qu'un run de ce processus y tourne.
   */
  const tidyRead = async (): Promise<void> => {
    const lus = await database
      .select({
        id: queuedMessages.id,
        threadId: queuedMessages.threadId,
        channelId: queuedMessages.channelId,
        userId: queuedMessages.userId,
        written: sql<boolean>`${inHistory}`,
      })
      .from(queuedMessages)
      .where(
        and(
          eq(queuedMessages.state, "read"),
          not(threadWorking),
          or(inHistory, staleClaim),
        ),
      );
    const byThread = new Map<
      string,
      { thread: QueueThread; written: string[]; lost: string[] }
    >();
    for (const { id, written, ...thread } of lus) {
      const entry = byThread.get(thread.threadId) ?? {
        thread,
        written: [],
        lost: [],
      };
      (written ? entry.written : entry.lost).push(id);
      byThread.set(thread.threadId, entry);
    }
    for (const { thread, written, lost: absent } of byThread.values()) {
      // Un run de ce processus tourne encore dans ce fil : son tour n'est pas fini.
      if (occupe(thread.threadId)) continue;
      // Fini, son message dans la mémoire du runner mais pas encore en base : il est parti.
      const lost: string[] = [];
      for (const id of absent)
        ((await file.delivered(thread, id)) ? written : lost).push(id);
      if (written.length > 0)
        await database
          .delete(queuedMessages)
          .where(
            and(
              inArray(queuedMessages.id, written),
              eq(queuedMessages.state, "read"),
            ),
          );
      if (lost.length > 0)
        await database
          .update(queuedMessages)
          .set({ state: "pending", messageId: null, claimedAt: null })
          .where(
            and(
              inArray(queuedMessages.id, lost),
              eq(queuedMessages.state, "read"),
            ),
          );
      await file.announce(thread);
    }
  };

  /**
   * Les fils dont des messages attendent, qui ne travaillent pas, dont le tour a fini (ou dont
   * l'échéance est passée) depuis {@link SERVER_DRAIN_DELAY_MS}, dont le premier message attend
   * depuis autant, et dont aucun message n'attend la personne.
   */
  const due = async (): Promise<QueueThread[]> =>
    database
      .select({
        threadId: queuedMessages.threadId,
        channelId: queuedMessages.channelId,
        userId: queuedMessages.userId,
      })
      .from(queuedMessages)
      .innerJoin(
        channelThreads,
        eq(channelThreads.threadId, queuedMessages.threadId),
      )
      .where(and(eq(queuedMessages.state, "pending"), not(travailleEnBase)))
      .groupBy(
        queuedMessages.threadId,
        queuedMessages.channelId,
        queuedMessages.userId,
        channelThreads.turnEndedAt,
        channelThreads.workingUntil,
      )
      .having(
        and(
          sql`not bool_or(${queuedMessages.requiresConfirmation})`,
          sql`max(${queuedMessages.serverAttempts}) < ${MAX_SERVER_ATTEMPTS}`,
          sql`greatest(coalesce(${channelThreads.turnEndedAt}, '-infinity'::timestamptz), coalesce(${channelThreads.workingUntil}, '-infinity'::timestamptz), min(${queuedMessages.createdAt})) < now() - make_interval(secs => ${SERVER_DRAIN_DELAY_MS / 1000})`,
        ),
      )
      .orderBy(sql`min(${queuedMessages.createdAt})`)
      .limit(THREADS_PER_PASS);

  /** Fait partir une prise : réponse à la question qui attend, ou tour ordinaire. */
  const deliver = async (
    thread: QueueThread,
    agentId: string,
    claimed: ClaimWire,
    signal?: AbortSignal,
  ): Promise<void> => {
    const joined = messagesReunis(claimed.messages);
    let said = joined.text;
    let answering = false;
    // Une réponse est faite de mots seuls, comme dans la conversation (`channel-chat.tsx`).
    if (joined.attachments.length === 0 && joined.commandIds.length === 0) {
      const question = await deps.openQuestion(thread);
      if (question) {
        // #1131 : un refus, même suivi d'un arrêt avant restitution, ne doit
        // jamais transformer une réponse en tour ordinaire. Le balayage et
        // les onglets attendront la personne si la prise revient en file.
        const claim = sentClaim(thread, claimed.messageId);
        const [held] = await database
          .update(queuedMessages)
          .set({ requiresConfirmation: true })
          .where(and(claim, isNull(queuedMessages.answerMessageId)))
          .returning({ id: queuedMessages.id });
        if (!held) return;
        await checkOwner(deps.ecart, thread.userId);
        const answered = await deps.answer(
          thread,
          question,
          joined.text,
          claimed.messageId,
        );
        if (answered === "resumed") return;
        // Éviter la résolution de la personne si la prise est déjà perdue.
        // Seul le départ sous verrou peut prolonger la prise.
        const [active] = await database
          .select({ id: queuedMessages.id })
          .from(queuedMessages)
          .where(
            and(
              claim,
              eq(queuedMessages.answerMessageId, claimed.messageId),
              not(staleClaim),
            ),
          )
          .limit(1);
        if (!active) return;
        answering = true;
        said = questionResponseMessage(
          question,
          joined.text,
          claimed.messageId,
        ).content;
      }
    }
    await deps.runTurn({
      ownerUserId: thread.userId,
      channelId: thread.channelId,
      threadId: thread.threadId,
      agentId,
      messageId: claimed.messageId,
      reserve: (tx, name) =>
        reserveQueuedTurn(tx, thread, claimed, answering, name),
      checkAccess: (tx) => checkOwner(deps.ecart, thread.userId, tx),
      remainingMs: (name) =>
        remainingTurnMs(database, thread, claimed.messageId, name),
      text: joined.text,
      content: turnContent(said, joined.attachments),
      ...(signal ? { signal } : {}),
    });
    // La boucle des réponses consomme elle-même sa prise dans respond.
    await file.drop(thread, claimed.messageId);
  };

  /**
   * Le tour d'une prise, jusqu'au bout. Parti : les lignes s'effacent. Une erreur : entré dans le
   * fil, son message ne repart pas ; sinon la prise revient en file, avec un essai de plus, sauf
   * quand un autre tour tournait (`isThreadBusy`).
   */
  const carry = async (
    thread: QueueThread,
    agentId: string,
    claimed: ClaimWire,
    signal?: AbortSignal,
  ): Promise<void> => {
    try {
      await deliver(thread, agentId, claimed, signal);
    } catch (error) {
      if (error instanceof LostClaim) return;
      if (error instanceof OwnerExcluded || error instanceof OwnerUnchecked) {
        const excluded = error instanceof OwnerExcluded;
        await file.afterFailure(
          thread,
          claimed.messageId,
          excluded ? "held" : "same",
        );
        if (!excluded)
          log({ type: "queue-owner-unchecked", threadId: thread.threadId });
        return;
      }
      const after = await file.afterFailure(
        thread,
        claimed.messageId,
        isThreadBusy(error) ? "same" : "counted",
      );
      log({
        type: "queue-server-turn-failed",
        threadId: thread.threadId,
        error: error instanceof Error ? error.name : "UnknownError",
        messages: after,
      });
    }
  };

  return {
    tidy,
    due,

    /**
     * Un passage : le ménage, puis chaque fil dû, tant que ce processus a de la place pour un tour.
     * Les tours partent sans que le passage les attende ({@link MAX_SERVER_TURNS}). Rend le nombre
     * de prises lancées. `signal` : l'arrêt du serveur, qui arrête aussi les tours en cours.
     */
    async pass(signal?: AbortSignal): Promise<number> {
      await tidy();
      let started = 0;
      for (const thread of await due()) {
        if (signal?.aborted || turns.size >= MAX_SERVER_TURNS) break;
        if (turns.has(thread.threadId) || deps.running(thread.threadId))
          continue;
        let ecartee: Awaited<ReturnType<EcartDeLaPersonne>>;
        try {
          ecartee = await deps.ecart(thread.userId);
        } catch (error) {
          // Une vérification illisible ne laisse rien partir ; le passage suivant relit.
          log({
            type: "queue-owner-unchecked",
            threadId: thread.threadId,
            error: error instanceof Error ? error.name : "UnknownError",
          });
          continue;
        }
        const agentId = ecartee ? null : await deps.agentOf(thread.channelId);
        if (!agentId) {
          // Écartée, ou une conversation devenue de groupe : ils attendent la personne.
          await file.holdForPerson(thread);
          continue;
        }
        const claimed = await file.take(thread, { server: true });
        if (!claimed) continue;
        await file.announce(thread);
        const turn = carry(thread, agentId, claimed, signal)
          .catch((error) =>
            log({
              type: "queue-server-turn-unsettled",
              threadId: thread.threadId,
              error: error instanceof Error ? error.name : "UnknownError",
            }),
          )
          .finally(() => turns.delete(thread.threadId));
        turns.set(thread.threadId, turn);
        started += 1;
      }
      return started;
    },

    /** Attend la fin des tours lancés. Pour les tests et l'arrêt. */
    async idle(): Promise<void> {
      while (turns.size > 0) await Promise.allSettled([...turns.values()]);
    },
  };
}
