// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { attachmentUrl, classifyAttachment } from "@openbot/shared/attachments";
import {
  type ClaimWire,
  messagesReunis,
  type QueuedAttachmentWire,
} from "@openbot/shared/file-d-attente";
import { and, eq, lt, not, sql } from "drizzle-orm";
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
} from "../db/schema";
import {
  type FileDAttente,
  type QueueThread,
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
 * - **Un tour qui échoue** les rend à la file, à leur place, avec un essai de plus. Après
 *   {@link MAX_SERVER_ATTEMPTS} essais, le serveur ne les reprend plus : ils restent affichés, et la
 *   personne les envoie ou les retire. Un tour refusé parce qu'un autre tourne ne compte pas.
 * - **Ce qui reste en base.** Une ligne prise dont le message est déjà dans l'historique (l'onglet a
 *   été fermé avant de le dire) s'efface ici. Une ligne prise depuis {@link STALE_CLAIM_MS} sans
 *   que son message soit dans l'historique ni que le fil travaille (l'onglet a été fermé entre la
 *   prise et le tour) revient en attente.
 */

/** Combien de fois le serveur essaie un tour avant de laisser la personne décider. */
export const MAX_SERVER_ATTEMPTS = 3;

/** Au-delà, une prise sans tour ni message dans l'historique est celle d'un onglet fermé. */
export const STALE_CLAIM_MS = 2 * 60_000;

/** Le rythme du balayage. Le délai de 30 secondes se compte en base, pas sur ce rythme. */
export const SERVER_DRAIN_EVERY_MS = 10_000;

/** Combien de fils un passage prend au plus : le suivant prend la suite. */
const THREADS_PER_PASS = 20;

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

/** Le tour qu'une prise du serveur lance : le message de la personne, sous l'identifiant de la prise. */
export type QueueTurn = {
  ownerUserId: string;
  channelId: string;
  threadId: string;
  agentId: string;
  messageId: string;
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
 */
export function queueTurn(deps: {
  channels: Pick<ChannelStore, "recordActivity" | "signalBusy">;
  actorFor: (userId: string) => Promise<AgentActor>;
  runner: LanceurDesReprises;
}): (turn: QueueTurn) => Promise<void> {
  return async (turn) => {
    const actor = await deps.actorFor(turn.ownerUserId);
    await deps.channels.recordActivity(
      actor,
      turn.channelId,
      { text: turn.text, agentId: null, at: new Date() },
      { id: `queue-input:${turn.messageId}` },
    );
    await deps.channels.signalBusy(turn.threadId, true);
    try {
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
        ...(turn.signal ? { signal: turn.signal } : {}),
      });
      if (result.replyText)
        await deps.channels.recordActivity(
          actor,
          turn.channelId,
          { text: result.replyText, agentId: turn.agentId, at: new Date() },
          { id: `queue-reply:${turn.messageId}` },
        );
    } finally {
      await deps.channels.signalBusy(turn.threadId, false);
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
  /** Le collègue IA de la conversation, quand elle en a un seul. */
  agentOf: (channelId: string) => Promise<string | null>;
  openQuestion: (thread: QueueThread) => Promise<OpenQuestion | null>;
  /**
   * Répond à la question avec ces mots. `"resumed"` : la boucle des réponses reprend le tour qui
   * l'a posée. `"here"` : la question est close, la réponse part comme le tour suivant de la
   * conversation. Lève quand la réponse est refusée (trop longue, déjà répondue) : les messages
   * partent alors comme un tour ordinaire.
   */
  answer: (
    thread: QueueThread,
    question: OpenQuestion,
    text: string,
  ) => Promise<"resumed" | "here">;
  runTurn: (turn: QueueTurn) => Promise<void>;
  log?: (entry: Record<string, unknown>) => void;
};

/**
 * Le collègue IA d'une conversation qui n'en a qu'un. Une conversation devenue de groupe depuis
 * (deux collègues IA ou plus) n'en a pas : ses messages restent en file, affichés, et la personne
 * les retire ou les renvoie. Un collègue IA externe est un collègue IA comme un autre : il reçoit
 * les messages après son tour, par le même tour.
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
    answer: async (thread, question, text) =>
      "continueHere" in
      (await questions.respond(thread.userId, question.id, text, {
        inConversation: true,
      }))
        ? "here"
        : "resumed",
  };
}

/** Le message dont l'identifiant est déjà dans l'historique enregistré du fil. */
const inHistory = sql`exists (select 1 from ${localThreads} where ${localThreads.id} = ${queuedMessages.threadId} and ${localThreads.messages} @> jsonb_build_array(jsonb_build_object('id', ${queuedMessages.messageId})))`;

/** Le fil de la ligne travaille, d'après la base. */
const threadWorking = sql`exists (select 1 from ${channelThreads} left join ${localThreads} on ${localThreads.id} = ${channelThreads.threadId} where ${channelThreads.threadId} = ${queuedMessages.threadId} and ${travailleEnBase})`;

const isBusy = (error: unknown) =>
  error instanceof Error && error.name === "ThreadBusyError";

export function createFileServeur(deps: FileServeurDeps) {
  const { database, file } = deps;
  const log = deps.log ?? ((entry) => console.error(JSON.stringify(entry)));

  /** Ce qui reste d'un onglet fermé : effacé quand c'est parti, rendu quand ça n'est jamais parti. */
  const tidy = async (): Promise<void> => {
    await database
      .delete(queuedMessages)
      .where(and(eq(queuedMessages.state, "sent"), inHistory));
    await database
      .update(queuedMessages)
      .set({ state: "pending", messageId: null, claimedAt: null })
      .where(
        and(
          eq(queuedMessages.state, "sent"),
          sql`${queuedMessages.claimedAt} < now() - make_interval(secs => ${STALE_CLAIM_MS / 1000})`,
          not(inHistory),
          not(threadWorking),
        ),
      );
  };

  /**
   * Les fils dont des messages attendent, qui ne travaillent pas, dont le tour a fini depuis
   * {@link SERVER_DRAIN_DELAY_MS}, et dont le premier message attend depuis autant.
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
      .leftJoin(localThreads, eq(localThreads.id, channelThreads.threadId))
      .where(
        and(
          eq(queuedMessages.state, "pending"),
          lt(queuedMessages.serverAttempts, MAX_SERVER_ATTEMPTS),
          not(travailleEnBase),
        ),
      )
      .groupBy(
        queuedMessages.threadId,
        queuedMessages.channelId,
        queuedMessages.userId,
        channelThreads.turnEndedAt,
      )
      .having(
        sql`greatest(coalesce(${channelThreads.turnEndedAt}, '-infinity'::timestamptz), min(${queuedMessages.createdAt})) < now() - make_interval(secs => ${SERVER_DRAIN_DELAY_MS / 1000})`,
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
    // Une réponse est faite de mots seuls, comme dans la conversation (`channel-chat.tsx`).
    if (joined.attachments.length === 0 && joined.commandIds.length === 0) {
      const question = await deps.openQuestion(thread);
      if (question) {
        const answered = await deps
          .answer(thread, question, joined.text)
          .catch(() => null);
        if (answered === "resumed") return;
        if (answered === "here")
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
      text: joined.text,
      content: turnContent(said, joined.attachments),
      ...(signal ? { signal } : {}),
    });
  };

  return {
    tidy,
    due,

    /** Un passage : le ménage, puis chaque fil dû, un par un. Rend le nombre de prises parties. */
    async pass(signal?: AbortSignal): Promise<number> {
      await tidy();
      let sent = 0;
      for (const thread of await due()) {
        if (signal?.aborted) break;
        if (deps.running(thread.threadId)) continue;
        const agentId = await deps.agentOf(thread.channelId);
        if (!agentId) continue;
        const claimed = await file.take(
          thread,
          lt(queuedMessages.serverAttempts, MAX_SERVER_ATTEMPTS),
        );
        if (!claimed) continue;
        await file.announce(thread);
        try {
          await deliver(thread, agentId, claimed, signal);
          await file.drop(thread, claimed.messageId);
          sent += 1;
        } catch (error) {
          await file.giveBack(thread, claimed.messageId, !isBusy(error));
          log({
            type: "queue-server-turn-failed",
            threadId: thread.threadId,
            error: error instanceof Error ? error.name : "UnknownError",
          });
        }
      }
      return sent;
    },
  };
}
