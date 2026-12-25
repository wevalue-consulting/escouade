// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@openbot/shared/attachments";
import {
  type ClaimWire,
  MAX_QUEUED_PER_THREAD,
  MAX_QUEUED_TEXT,
  type QueuedAttachmentWire,
  type QueuedMessageWire,
  type QueueWire,
  TAB_TURN_WINDOW_MS,
} from "@openbot/shared/file-d-attente";
import {
  invalidRequest,
  type PersonError,
  personError,
} from "@openbot/shared/person-messages";
import type {
  MessageARemettre,
  RemiseEntreDeuxPas,
} from "@openbot/toolkit/copilotkit/remise";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AgentActor } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  queuedMessages,
  workItems,
} from "../db/schema";
import { CHANNEL_ACTIVITY_TOPIC, type ChannelActivityEvent } from "./events";

/**
 * Escouade (#427, spec 14 §1) : la file des messages qu'une personne écrit à son collègue IA pendant
 * qu'il travaille, gardée sur le serveur.
 *
 * Avant, l'onglet gardait ces messages en mémoire (`app/src/components/channels/composer/queue.ts`) :
 * un rechargement ou un changement de conversation les perdait, un autre appareil ne les voyait pas,
 * et pendant un tour du serveur (tâche programmée, relais, réponse à une question, reprise après une
 * validation) le message partait et le serveur le refusait. Ici, il part tout de suite au serveur,
 * qui le garde jusqu'à la fin du tour :
 *
 * - **La route accepte un message pendant tout tour**, et même sans tour : elle ne demande pas si la
 *   conversation travaille. Un message arrivé au moment où le tour finit n'est donc jamais refusé ;
 *   il part avec la prochaine prise.
 * - **Rangée par fil.** Une ligne appartient au fil de la personne qui l'écrit (`channel_threads`).
 *   La route vérifie que le fil nommé est bien le sien dans cette conversation : un autre membre, ou
 *   une autre personne, reçoit la même réponse qu'une conversation introuvable.
 * - **Les limites** (question 8) : {@link MAX_QUEUED_PER_THREAD} messages en attente par fil,
 *   {@link MAX_QUEUED_TEXT} caractères par message, et {@link MAX_ATTACHMENTS_PER_MESSAGE} pièces
 *   jointes pour toute la file, puisque ses messages partent ensemble en un seul message. L'ajout ne
 *   compte que ce qui attend : une prise rendue à la file peut les faire dépasser, et la prise
 *   suivante n'emporte alors que ce qu'un message porte, le reste au tour d'après.
 * - **Une seule prise.** L'onglet prend les messages (« en attente » → « envoyé ») par un passage
 *   conditionnel, puis lance le tour avec l'identifiant du message qui les porte. Deux onglets, deux
 *   balayages ou deux réplicas qui prennent en même temps : un seul obtient les lignes. Le serveur
 *   prend ce que personne n'a pris (`file-d-attente-serveur.ts`).
 * - **Un tour qui échoue avant que leur message entre dans le fil les rend** à la file, à leur
 *   place. Un tour qui a eu lieu (réussi, ou fini sur une validation, une question, un arrêt, une
 *   erreur) efface leurs lignes : leur message est dans l'historique, il ne repart pas.
 * - **« Travaille » est une échéance par tour** (`channel_threads.working_turns`, et la plus lointaine
 *   dans `working_until`) : un onglet fermé en plein tour ne retient la file que le temps de sa
 *   fenêtre, pas jusqu'à l'échéance d'un tour ; et un tour n'efface que la sienne, si bien qu'un tour
 *   refusé par le verrou, ou l'onglet qui finit le sien, ne libère pas la file d'un autre tour.
 *
 * L'état de la file passe par la notification Postgres et la WebSocket des conversations
 * (`events.ts`), au seul propriétaire du fil : l'évènement dit que la file a changé, l'application la
 * relit. Une notification Postgres ne porte pas 8 000 octets, et dix messages en portent davantage.
 *
 * Escouade (#428, spec 14 §2) : pendant le tour, un collègue IA intégré lit la file entre deux pas
 * (`remiseEntreDeuxPas`, `toolkit/src/copilotkit/remise.ts`). Un message qu'il a lu passe à « lu » :
 * il est dans la conversation, à sa place, et l'application pose 👀 dessus. Sa ligne s'efface une
 * fois le tour fini et son texte dans l'historique (`file-d-attente-serveur.ts`, `tidy`).
 */

/** Combien de temps après la fin d'un tour le serveur prend les messages que personne n'a pris. */
export const SERVER_DRAIN_DELAY_MS = 30_000;

/**
 * L'échéance de l'état « travaille » posé par un tour du serveur : au-delà, un « travaille » sans
 * « a fini » est celui d'un serveur arrêté en plein tour, et la file ne l'attend plus. Le double de
 * l'échéance d'un tour sans navigateur, comme une routine en cours (`working.ts`). Le tour d'un
 * onglet a une fenêtre bien plus courte, que son battement repousse ({@link TAB_TURN_WINDOW_MS}) :
 * un onglet fermé ou rechargé en plein tour ne retient la file que deux minutes.
 */
export const ABANDONED_TURN_MS = 2 * TURN_LIMITS.turnTimeoutMs;

/**
 * Combien de fois le serveur essaie un tour avant de laisser la personne décider. Une prise que
 * l'onglet rend après un envoi raté est posée à ce nombre d'emblée : c'est la personne qui relance,
 * pas le serveur (`release`).
 */
export const MAX_SERVER_ATTEMPTS = 3;

/**
 * Escouade (#2116) : le genre des messages déjà reçus, dans `work_items`. Une page remet au retour du
 * réseau ce qui a été écrit hors ligne, et recommence tant qu'elle n'a pas la réponse : la première
 * remise a pu arriver, et sa réponse se perdre. La ligne de la file ne suffit pas à le dire, car elle
 * s'efface dès que le message est parti. L'identifiant reste donc ici, sans aucun mot du message, le
 * temps de {@link RECEIVED_KEPT_MS}. Une ligne déjà finie : aucun balayage ne la prend.
 */
export const QUEUE_RECEIVED_KIND = "queue.received";
/** Au-delà, une page restée ouverte pourrait remettre deux fois le même message. */
export const RECEIVED_KEPT_MS = 7 * 24 * 60 * 60_000;

/** Les compétences d'un message : autant que le menu `/` peut en poser, avec de la marge. */
const MAX_COMMANDS = 20;
const MAX_COMMAND_LENGTH = 200;

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Un refus de la file, que la route rend tel quel. */
export class QueueRefusedError extends Error {
  constructor(
    readonly body: PersonError,
    readonly status: 400 | 404 | 409,
  ) {
    super(body.error);
    this.name = "QueueRefusedError";
  }
}

/**
 * Escouade (#2116) : ce message est déjà arrivé, et sa ligne n'est plus là : il est parti, ou la
 * personne l'a retiré. Pas un refus : la page qui le remet n'a plus rien à faire.
 */
export class AlreadyGoneError extends Error {}

const notFound = () =>
  new QueueRefusedError(personError("conversation.not_found"), 404);

/** Le fil d'une personne dans une conversation : ce qui range la file. */
export type QueueThread = {
  channelId: string;
  threadId: string;
  userId: string;
};

/** Ce qu'une personne envoie pour le mettre en attente. */
export type QueueInput = {
  threadId: string;
  text: string;
  commandIds: string[];
  attachmentIds: string[];
  /** Escouade (#2116) : tiré par la page, le même à chaque remise. Absent, la base en donne un. */
  id?: string;
};

type Row = typeof queuedMessages.$inferSelect;

// #1113 : le clic vaut pour les lignes affichées. Vérifier la même liste sous
// verrou à la prise, y compris si un autre onglet affiche encore une ancienne file.
function confirmationFor(
  waiting: readonly Pick<Row, "id" | "requiresConfirmation">[],
) {
  return waiting.some((row) => row.requiresConfirmation)
    ? waiting.map((row) => row.id).join(",")
    : undefined;
}

/**
 * Lit et valide le corps d'un ajout. Rend l'entrée, ou le refus à rendre tel quel. Pur, pour que la
 * route et ses tests partagent la même règle.
 */
export function parseQueueInput(
  body: unknown,
): { ok: true; value: QueueInput } | { ok: false; error: QueueRefusedError } {
  const invalid = (sentence: string) => ({
    ok: false as const,
    error: new QueueRefusedError(invalidRequest(sentence), 400),
  });
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return invalid("A queued message must be a JSON object.");
  const input = body as Record<string, unknown>;
  if (typeof input.threadId !== "string" || !input.threadId.trim())
    return invalid("A queued message names the thread it is for.");
  const { id } = input;
  if (id !== undefined && (typeof id !== "string" || !UUID_SHAPE.test(id)))
    return invalid("A queued message's id must be a UUID.");
  const text = input.text ?? "";
  if (typeof text !== "string")
    return invalid("A queued message's text must be a string.");
  if (text.length > MAX_QUEUED_TEXT)
    return {
      ok: false,
      error: new QueueRefusedError(
        personError("queue.too_long", { limit: MAX_QUEUED_TEXT }),
        400,
      ),
    };
  const commandIds = input.commandIds ?? [];
  if (
    !Array.isArray(commandIds) ||
    commandIds.length > MAX_COMMANDS ||
    !commandIds.every(
      (id) =>
        typeof id === "string" &&
        id.length > 0 &&
        id.length <= MAX_COMMAND_LENGTH,
    )
  )
    return invalid("A queued message's skills must be a short list of names.");
  const attachmentIds = input.attachmentIds ?? [];
  if (
    !Array.isArray(attachmentIds) ||
    !attachmentIds.every((id) => typeof id === "string" && UUID_SHAPE.test(id))
  )
    return invalid("A queued message's attachments must be attachment ids.");
  if (attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE)
    return {
      ok: false,
      error: new QueueRefusedError(
        personError("queue.attachment_limit", {
          limit: MAX_ATTACHMENTS_PER_MESSAGE,
        }),
        409,
      ),
    };
  if (new Set(attachmentIds).size !== attachmentIds.length)
    return invalid("A queued message names each attachment once.");
  if (!text.trim() && attachmentIds.length === 0)
    return invalid("A queued message needs words or an attachment.");
  return {
    ok: true,
    value: {
      threadId: input.threadId,
      text,
      commandIds: commandIds as string[],
      attachmentIds: attachmentIds as string[],
      ...(id === undefined ? {} : { id: id.toLowerCase() }),
    },
  };
}

/**
 * Vrai quand ce fil travaille d'après ce que la base en garde : un tour a commencé, n'a pas fini, et
 * son échéance n'est pas passée. Faux, et jamais nul, sans tour : la condition se nie sans perdre
 * de ligne. Une expression SQL sur `channel_threads`, pour que la lecture de la file, les prises et
 * le balayage du serveur posent la même question.
 */
export const travailleEnBase = sql<boolean>`(${channelThreads.workingUntil} is not null and ${channelThreads.workingUntil} > now())`;

/**
 * La clé du tour d'un onglet dans `working_turns` : l'identifiant que l'onglet tire au début de son
 * tour et redit à chaque signal (`POST /busy`, `POST /queue/alive`), sous un préfixe que les tours
 * du serveur n'ont pas. Un onglet d'une version précédente n'en envoie pas : tous ses tours partagent
 * alors une seule clé, comme avant.
 */
export function tabTurnKey(turn: unknown): string {
  return typeof turn === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(turn)
    ? `onglet:${turn}`
    : "onglet";
}

/**
 * Les messages, pris dans l'ordre, qui tiennent dans un seul message : {@link MAX_QUEUED_PER_THREAD}
 * au plus, et {@link MAX_ATTACHMENTS_PER_MESSAGE} pièces jointes pour eux tous, ce que les lecteurs
 * de documents lisent en une exécution. L'ajout tient ces limites pour ce qui attend ; une prise
 * rendue à la file (`giveBack`) peut les dépasser, et le reste part alors au tour suivant. Le premier
 * part toujours : l'ajout l'a déjà tenu dans les limites d'un message.
 */
export function oneMessage(
  rows: readonly { id: string; attachmentIds: readonly string[] }[],
): string[] {
  const ids: string[] = [];
  let files = 0;
  for (const row of rows) {
    if (ids.length >= MAX_QUEUED_PER_THREAD) break;
    if (
      ids.length > 0 &&
      files + row.attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE
    )
      break;
    ids.push(row.id);
    files += row.attachmentIds.length;
  }
  return ids;
}

/**
 * Retire `turn` de l'état « travaille » du fil, sans rien annoncer : pour un tour refusé par le
 * verrou, qui ne dit pas « a fini » pour ne pas éteindre le point « au travail » de l'autre tour
 * (#512), mais dont l'inscription ne doit pas retenir la file jusqu'à son échéance.
 */
export function forgetTurn(
  database: Pick<Database, "update">,
  threadId: string,
  turn: string,
): Promise<void> {
  return recordTurnState(database, threadId, false, turn);
}

/** Les autres tours inscrits sur ce fil dont l'échéance n'est pas passée, `turn` mis à part. */
const otherTurns = (turn: string) =>
  sql`(select coalesce(jsonb_object_agg(tour.key, tour.value), '{}'::jsonb) from jsonb_each_text(${channelThreads.workingTurns}) as tour where tour.key <> ${turn}::text and tour.value::timestamptz > now())`;

/** La plus lointaine de leurs échéances, ou rien. */
const otherTurnsUntil = (turn: string) =>
  sql`(select max(tour.value::timestamptz) from jsonb_each_text(${channelThreads.workingTurns}) as tour where tour.key <> ${turn}::text and tour.value::timestamptz > now())`;

/**
 * Garde en base l'état « travaille » d'un fil, **tour par tour** : `turn` s'inscrit au début du tour
 * pour `windowMs` (une échéance déjà plus lointaine est gardée), et se retire à la fin, avec l'heure
 * de la fin. `working_until` est réécrit avec : la plus lointaine des échéances qui restent.
 *
 * - **Un tour ne retire que la sienne.** Un tour refusé par le verrou du fil, parce qu'un autre
 *   tourne, dit « a fini » sans rien libérer ; l'onglet qui finit son tour ne libère pas celui du
 *   serveur, ni l'inverse.
 * - Appelé par chaque signal de tour : `ChannelStore.signalBusy` pour un tour du serveur
 *   ({@link ABANDONED_TURN_MS}), `signalChannelBusy` pour celui d'un onglet
 *   ({@link TAB_TURN_WINDOW_MS}), que son battement repousse ou rétablit (`alive`).
 * - Une échéance passée ne compte plus, et s'efface à l'écriture suivante : un tour qui ne dit
 *   jamais « a fini » (onglet fermé, serveur arrêté) ne retient le fil que jusqu'à elle.
 * - Un fil qu'aucune conversation ne montre (le fil de brouillon d'un relais) n'a pas de ligne : rien
 *   n'est écrit.
 */
export async function recordTurnState(
  database: Pick<Database, "update">,
  threadId: string,
  busy: boolean,
  turn: string,
  windowMs: number = ABANDONED_TURN_MS,
): Promise<void> {
  const until = sql`greatest(coalesce((${channelThreads.workingTurns} ->> ${turn}::text)::timestamptz, now()), statement_timestamp() + make_interval(secs => ${windowMs / 1000}))`;
  await database
    .update(channelThreads)
    .set(
      busy
        ? {
            workingTurns: sql`${otherTurns(turn)} || jsonb_build_object(${turn}::text, ${until})`,
            workingUntil: sql`greatest(${otherTurnsUntil(turn)}, ${until})`,
          }
        : {
            workingTurns: otherTurns(turn),
            workingUntil: otherTurnsUntil(turn),
            turnEndedAt: sql`now()`,
          },
    )
    .where(eq(channelThreads.threadId, threadId));
}

function wire(
  row: Row,
  files: ReadonlyMap<string, QueuedAttachmentWire>,
): QueuedMessageWire {
  return {
    id: row.id,
    text: row.text,
    commandIds: row.commandIds,
    attachments: row.attachmentIds.flatMap((id) => {
      const file = files.get(id);
      return file ? [file] : [];
    }),
    state: row.state,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Le même ordre partout : celui d'arrivée (`arrival`), que la base donne à l'ajout. Pas l'heure :
 * relue en JavaScript, elle perd ses microsecondes, et deux messages de la même milliseconde se
 * rangeaient par leur identifiant, tiré au hasard.
 */
function inOrder(rows: readonly Row[]): Row[] {
  return [...rows].sort((left, right) => left.arrival - right.arrival);
}

export type FileDAttenteDeps = {
  database: Pick<
    Database,
    "select" | "execute" | "update" | "delete" | "transaction"
  >;
  /**
   * Vrai quand une exécution tourne en ce moment dans ce fil, dans ce processus : le verrou d'un tour
   * du serveur, ou le run du navigateur dans le store du runtime. La base ne le sait pas : le verrou
   * est en mémoire (spec 12). Absent, la base seule répond.
   */
  running?: (threadId: string) => boolean;
  /**
   * Vrai quand ce message est déjà dans le fil tel que ce processus le tient en mémoire : un run fini
   * y est avant que son instantané soit écrit en base (`PostgresAgentRunner.peekThread`). Absent,
   * la base seule répond.
   */
  inMemory?: (threadId: string, messageId: string) => boolean;
};

export type FileDAttente = ReturnType<typeof createFileDAttente>;

export function createFileDAttente(deps: FileDAttenteDeps) {
  const { database } = deps;
  const running = deps.running ?? (() => false);

  /**
   * Le fil de cette personne dans cette conversation, si elle en est membre et que la conversation
   * existe encore. Sinon rien, sans dire lequel des deux : l'appartenance ne se sonde pas.
   */
  const threadOf = async (
    actorId: string,
    channelId: string,
  ): Promise<QueueThread | null> => {
    const [found] = await database
      .select({ threadId: channelThreads.threadId })
      .from(channelThreads)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelThreads.channelId),
          isNull(channels.deletedAt),
        ),
      )
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channelThreads.channelId),
          eq(channelMemberships.userId, channelThreads.userId),
        ),
      )
      .where(
        and(
          eq(channelThreads.channelId, channelId),
          eq(channelThreads.userId, actorId),
        ),
      )
      .limit(1);
    return found
      ? { channelId, threadId: found.threadId, userId: actorId }
      : null;
  };

  const filesFor = async (
    rows: readonly Row[],
  ): Promise<Map<string, QueuedAttachmentWire>> => {
    const ids = [...new Set(rows.flatMap((row) => row.attachmentIds))];
    if (ids.length === 0) return new Map();
    const found = await database
      .select({
        id: attachments.id,
        name: attachments.name,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
      })
      .from(attachments)
      .where(inArray(attachments.id, ids));
    return new Map(found.map((file) => [file.id, file]));
  };

  const working = async (threadId: string): Promise<boolean> => {
    if (running(threadId)) return true;
    const [row] = await database
      .select({ working: travailleEnBase })
      .from(channelThreads)
      .where(eq(channelThreads.threadId, threadId))
      .limit(1);
    return row?.working === true;
  };

  /**
   * Le message d'une prise est entré dans le fil : son tour a eu lieu, quelle qu'en soit l'issue (une
   * réponse, une validation demandée, une question, un arrêt, une échéance, une erreur du modèle). Il
   * ne repart donc pas : ses lignes s'effacent. Lu dans la mémoire de ce processus, puis en base.
   */
  const delivered = async (
    thread: QueueThread,
    messageId: string,
  ): Promise<boolean> => {
    // #1124 : la réponse reprise dans l'onglet garde l'identifiant de la question
    // dans le fil. L'accusé, lui, désigne toujours la prise. Une restitution
    // enlève ce lien avant qu'une nouvelle prise puisse porter les mêmes mots.
    const [claim] = await database
      .select({ answer: queuedMessages.answerMessageId })
      .from(queuedMessages)
      .where(
        and(
          eq(queuedMessages.userId, thread.userId),
          eq(queuedMessages.threadId, thread.threadId),
          eq(queuedMessages.channelId, thread.channelId),
          eq(queuedMessages.state, "sent"),
          eq(queuedMessages.messageId, messageId),
        ),
      )
      .limit(1);
    const historyId = claim?.answer ?? messageId;
    if (deps.inMemory?.(thread.threadId, historyId)) return true;
    const [found] = await database
      .select({ id: localThreads.id })
      .from(localThreads)
      .where(
        and(
          eq(localThreads.id, thread.threadId),
          sql`${localThreads.messages} @> jsonb_build_array(jsonb_build_object('id', ${historyId}::text))`,
        ),
      )
      .limit(1);
    return found !== undefined;
  };

  /** Dit au propriétaire du fil, sur ses onglets et ses appareils, que sa file a changé. */
  const announce = async (thread: QueueThread): Promise<void> => {
    const event: ChannelActivityEvent = {
      channelId: thread.channelId,
      memberIds: [thread.userId],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      queue: true,
    };
    await database
      .execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      )
      .catch(() => undefined);
  };

  /**
   * Prend les messages en attente d'un fil, dans l'ordre : « en attente » → « envoyé », sous un
   * nouvel identifiant de message. Rien quand le fil travaille.
   *
   * - **Le fil relu au moment de prendre**, ligne de `channel_threads` verrouillée : un tour qui
   *   commence (`recordTurnState` écrit cette ligne) attend la prise, ou la prise le voit. Un tour
   *   parti entre la décision de prendre et la prise, sur ce réplica ou un autre, n'est donc pas
   *   doublé par un second.
   * - **Une seule prise** : le passage est conditionnel, de deux prises qui se croisent la seconde
   *   ne trouve plus rien « en attente ».
   * - **`server` : tout ou rien.** Le serveur ne prend rien d'un fil dont un message attend la
   *   personne (essais épuisés, ou rendu par l'onglet après un envoi raté) : il ne fait pas partir
   *   un message plus récent avant lui.
   * - **Ce qui tient dans un message** ({@link oneMessage}) : une prise rendue peut laisser plus de
   *   dix messages, ou plus de huit pièces jointes, en attente ; le reste part au tour suivant.
   */
  const take = async (
    thread: QueueThread,
    options: { server?: boolean; confirmation?: string } = {},
  ): Promise<ClaimWire | null> => {
    const messageId = crypto.randomUUID();
    const taken = await database.transaction(async (tx) => {
      const [state] = await tx
        .select({ working: travailleEnBase })
        .from(channelThreads)
        .where(eq(channelThreads.threadId, thread.threadId))
        .for("update");
      if (!state || state.working) return [];
      // Relu après le verrou : un ajout attend la fin de la prise (clé étrangère sur ce fil).
      const waiting = await tx
        .select({
          id: queuedMessages.id,
          attachmentIds: queuedMessages.attachmentIds,
          serverAttempts: queuedMessages.serverAttempts,
          requiresConfirmation: queuedMessages.requiresConfirmation,
        })
        .from(queuedMessages)
        .where(
          and(
            eq(queuedMessages.threadId, thread.threadId),
            eq(queuedMessages.state, "pending"),
          ),
        )
        .orderBy(asc(queuedMessages.arrival));
      if (
        options.server &&
        waiting.some((row) => row.serverAttempts >= MAX_SERVER_ATTEMPTS)
      )
        return [];
      if (confirmationFor(waiting) !== options.confirmation) return [];
      const ids = oneMessage(waiting);
      if (ids.length === 0) return [];
      return tx
        .update(queuedMessages)
        .set({ state: "sent", messageId, claimedAt: sql`now()` })
        .where(
          and(
            inArray(queuedMessages.id, ids),
            eq(queuedMessages.state, "pending"),
          ),
        )
        .returning();
    });
    if (taken.length === 0) return null;
    const ordered = inOrder(taken);
    const files = await filesFor(ordered);
    return {
      messageId,
      messages: ordered.map((row) => wire(row, files)),
    };
  };

  /**
   * Rend à la file les messages d'une prise dont le tour n'a pas eu lieu, à leur place : leur heure
   * d'arrivée ne change pas.
   *
   * - `"counted"` : un essai du serveur de plus, pour qu'un tour qui échoue toujours ne soit pas
   *   relancé sans fin (`file-d-attente-serveur.ts`) ;
   * - `"held"` : ils attendent la personne, et le serveur ne les reprend plus (`release`) ;
   * - `"same"` : rien ne change, un refus parce qu'un autre tour tournait.
   */
  const giveBack = async (
    thread: QueueThread,
    messageId: string,
    attempts: "same" | "counted" | "held" = "same",
    onlyIf?: SQL,
  ): Promise<void> => {
    const restore = (connection: Pick<Database, "update">) =>
      connection
        .update(queuedMessages)
        .set({
          state: "pending",
          messageId: null,
          answerMessageId: null,
          claimedAt: null,
          ...(attempts === "counted"
            ? { serverAttempts: sql`${queuedMessages.serverAttempts} + 1` }
            : attempts === "held"
              ? {
                  serverAttempts: sql`greatest(${queuedMessages.serverAttempts}, ${MAX_SERVER_ATTEMPTS})`,
                }
              : {}),
        })
        .where(
          and(
            eq(queuedMessages.threadId, thread.threadId),
            eq(queuedMessages.messageId, messageId),
            eq(queuedMessages.state, "sent"),
            onlyIf,
          ),
        )
        .returning({ id: queuedMessages.id });
    // #1139 : le balayage a pu choisir cette prise avant le départ du tour.
    // Verrouiller le fil avant ses lignes, comme take et reserveQueuedTurn.
    // En READ COMMITTED, l'UPDATE suivant relit l'état du fil après l'attente,
    // même si la prise renouvelée a déjà expiré au moment du commit.
    const back = onlyIf
      ? await database.transaction(
          async (tx) => {
            await tx
              .select({ threadId: channelThreads.threadId })
              .from(channelThreads)
              .where(eq(channelThreads.threadId, thread.threadId))
              .for("no key update");
            return restore(tx);
          },
          { isolationLevel: "read committed" },
        )
      : await restore(database);
    if (back.length > 0) await announce(thread);
  };

  /** Efface les lignes d'une prise dont le message est parti. */
  const drop = async (
    thread: QueueThread,
    messageId: string,
  ): Promise<void> => {
    await database
      .delete(queuedMessages)
      .where(
        and(
          eq(queuedMessages.threadId, thread.threadId),
          eq(queuedMessages.messageId, messageId),
          eq(queuedMessages.state, "sent"),
        ),
      );
  };

  /**
   * Le tour d'une prise a fini sur une erreur. Entré dans le fil, son message ne repart pas : les
   * lignes s'effacent, et la conversation dit déjà ce qui s'est passé. Sinon, elles reviennent en
   * file, `attempts` disant ce que le serveur pourra en faire ({@link giveBack}).
   */
  const afterFailure = async (
    thread: QueueThread,
    messageId: string,
    attempts: "same" | "counted" | "held",
    onlyIf?: SQL,
  ): Promise<"dropped" | "back"> => {
    if (await delivered(thread, messageId)) {
      await drop(thread, messageId);
      await announce(thread);
      return "dropped";
    }
    await giveBack(thread, messageId, attempts, onlyIf);
    return "back";
  };

  /**
   * Ce qui attend dans ce fil attend désormais la personne : le serveur ne le prend plus (une
   * personne écartée, une conversation devenue de groupe). Elle le voit, l'envoie ou le retire.
   */
  const holdForPerson = async (thread: QueueThread): Promise<void> => {
    await database
      .update(queuedMessages)
      .set({
        serverAttempts: sql`greatest(${queuedMessages.serverAttempts}, ${MAX_SERVER_ATTEMPTS})`,
      })
      .where(
        and(
          eq(queuedMessages.threadId, thread.threadId),
          eq(queuedMessages.state, "pending"),
        ),
      );
  };

  /**
   * Escouade (#428, spec 14 §2) : ce que le collègue IA de la conversation lit entre deux pas, dans le
   * fil de cette personne, pour ses exécutions à elle (`BuiltInAgentHooks.remise`).
   *
   * - **Ce qui peut être remis** : les messages en attente, dans l'ordre d'arrivée, jusqu'au premier
   *   qui doit attendre la fin du tour, exclu, et tous ceux qui le suivent avec lui. Attendent la fin
   *   du tour : un message qui porte une pièce jointe (question 1) ou une compétence choisie avec `/`
   *   (le choix d'une compétence se fait au début d'une exécution), un message sans mots, et un
   *   message qui attend la personne (essais épuisés, personne écartée, conversation devenue de
   *   groupe : `holdForPerson`).
   * - **Rien en conversation de groupe** (question 6) : la conversation du fil ne doit pas avoir
   *   plus d'un collègue IA, relu à chaque lecture, comme `add` le refuse.
   * - **Seulement les messages de cette personne**, dans ce fil : le fil d'un sous-agent ou d'un relais
   *   en brouillon n'a pas de file, et rien n'y est remis.
   * - **« Lu »** : le passage est conditionnel, « en attente » → « lu », sous l'identifiant de la ligne,
   *   qui est aussi celui du message dans la conversation. Un message lu ne se retire plus, et aucune
   *   prise ne le reprend. **Rendre** le remet en attente, à sa place : l'exécution qui l'a lu s'est
   *   arrêtée, ou le fournisseur a refusé l'appel.
   */
  const remiseEntreDeuxPas = (actorId: string): RemiseEntreDeuxPas => {
    const deCettePersonne = (fil: string) =>
      and(eq(queuedMessages.threadId, fil), eq(queuedMessages.userId, actorId));
    /** La conversation de ce fil, pour dire à la personne que sa file a changé. */
    const annoncer = async (fil: string) => {
      const [found] = await database
        .select({ channelId: channelThreads.channelId })
        .from(channelThreads)
        .where(
          and(
            eq(channelThreads.threadId, fil),
            eq(channelThreads.userId, actorId),
          ),
        )
        .limit(1);
      if (found)
        await announce({
          channelId: found.channelId,
          threadId: fil,
          userId: actorId,
        });
    };
    return {
      async aRemettre(fil) {
        const enAttente = await database
          .select({
            id: queuedMessages.id,
            text: queuedMessages.text,
            commandIds: queuedMessages.commandIds,
            attachmentIds: queuedMessages.attachmentIds,
            serverAttempts: queuedMessages.serverAttempts,
            requiresConfirmation: queuedMessages.requiresConfirmation,
          })
          .from(queuedMessages)
          .where(
            and(
              deCettePersonne(fil),
              eq(queuedMessages.state, "pending"),
              sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${queuedMessages.channelId}) <= 1`,
            ),
          )
          .orderBy(asc(queuedMessages.arrival));
        const remettre: MessageARemettre[] = [];
        for (const message of enAttente) {
          if (
            message.attachmentIds.length > 0 ||
            message.commandIds.length > 0 ||
            message.requiresConfirmation ||
            message.serverAttempts >= MAX_SERVER_ATTEMPTS ||
            !message.text.trim()
          )
            break;
          remettre.push({ id: message.id, text: message.text });
        }
        return remettre;
      },
      async prendre(fil, ids) {
        if (ids.length === 0) return [];
        const lus = await database
          .update(queuedMessages)
          .set({
            state: "read",
            messageId: sql`${queuedMessages.id}::text`,
            claimedAt: sql`now()`,
          })
          .where(
            and(
              deCettePersonne(fil),
              inArray(queuedMessages.id, [...ids]),
              eq(queuedMessages.requiresConfirmation, false),
              eq(queuedMessages.state, "pending"),
            ),
          )
          .returning({ id: queuedMessages.id });
        const passes = new Set(lus.map((message) => message.id));
        return ids.filter((id) => passes.has(id));
      },
      remis: (fil) => annoncer(fil),
      async rendre(fil, ids) {
        if (ids.length === 0) return;
        const rendus = await database
          .update(queuedMessages)
          .set({ state: "pending", messageId: null, claimedAt: null })
          .where(
            and(
              deCettePersonne(fil),
              inArray(queuedMessages.id, [...ids]),
              eq(queuedMessages.state, "read"),
              sql`${queuedMessages.messageId} = ${queuedMessages.id}::text`,
            ),
          )
          .returning({ id: queuedMessages.id });
        if (rendus.length > 0) await annoncer(fil);
      },
    };
  };

  return {
    threadOf,
    working,
    announce,
    take,
    delivered,
    afterFailure,
    holdForPerson,
    remiseEntreDeuxPas,

    /** La file de cette personne dans cette conversation : ce qui attend encore, dans l'ordre. */
    async list(actorId: string, channelId: string): Promise<QueueWire> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      const rows = await database
        .select()
        .from(queuedMessages)
        .where(
          and(
            eq(queuedMessages.threadId, thread.threadId),
            inArray(queuedMessages.state, ["pending", "read"]),
          ),
        )
        .orderBy(asc(queuedMessages.arrival));
      const files = await filesFor(rows);
      const confirmation = confirmationFor(
        rows.filter((row) => row.state === "pending"),
      );
      return {
        ...(confirmation && { confirmation }),
        messages: rows.map((row) => wire(row, files)),
        working: await working(thread.threadId),
      };
    },

    /**
     * Met un message en attente dans le fil de cette personne, à la suite. Refusé quand le fil nommé
     * n'est pas le sien dans cette conversation, que la conversation est une conversation de groupe
     * (elle a sa propre file, `group.ts`), ou qu'une limite est atteinte.
     *
     * Escouade (#2116) : un identifiant déjà reçu pour ce fil n'ajoute rien. Rend sa ligne, dans
     * l'état où elle est, ou lève {@link AlreadyGoneError} quand elle n'est plus là.
     */
    async add(
      actorId: string,
      channelId: string,
      input: QueueInput,
    ): Promise<QueuedMessageWire> {
      const thread = await threadOf(actorId, channelId);
      // Le fil d'un autre membre, ou une conversation dont la personne n'est pas : la même réponse.
      if (!thread || thread.threadId !== input.threadId) throw notFound();
      const [bots] = await database
        .select({ count: count() })
        .from(channelAgents)
        .where(eq(channelAgents.channelId, channelId));
      if ((bots?.count ?? 0) > 1)
        throw new QueueRefusedError(
          invalidRequest("A group conversation has its own queue."),
          400,
        );

      const row = await database.transaction(async (tx) => {
        // Un ajout à la fois par fil, pour que la limite et l'ordre tiennent entre deux onglets.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`queued_messages:${thread.threadId}`}))`,
        );
        if (input.id !== undefined) {
          // Avant les limites : une file pleine ne fait pas refuser ce qui y est déjà. Un refus plus
          // bas défait cette ligne avec le reste.
          const [first] = await tx
            .insert(workItems)
            .values({
              kind: QUEUE_RECEIVED_KIND,
              key: `${thread.threadId}:${input.id}`,
              finishedAt: sql`now()`,
            })
            .onConflictDoNothing()
            .returning({ key: workItems.key });
          if (!first) {
            const [known] = await tx
              .select()
              .from(queuedMessages)
              .where(
                and(
                  eq(queuedMessages.id, input.id),
                  eq(queuedMessages.threadId, thread.threadId),
                ),
              )
              .limit(1);
            if (!known) throw new AlreadyGoneError();
            return known;
          }
        }
        const waiting = await tx
          .select({ attachmentIds: queuedMessages.attachmentIds })
          .from(queuedMessages)
          .where(
            and(
              eq(queuedMessages.threadId, thread.threadId),
              eq(queuedMessages.state, "pending"),
            ),
          );
        if (waiting.length >= MAX_QUEUED_PER_THREAD)
          throw new QueueRefusedError(
            personError("queue.full", { limit: MAX_QUEUED_PER_THREAD }),
            409,
          );
        const carried = waiting.reduce(
          (total, message) => total + message.attachmentIds.length,
          0,
        );
        if (carried + input.attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE)
          throw new QueueRefusedError(
            personError("queue.attachment_limit", {
              limit: MAX_ATTACHMENTS_PER_MESSAGE,
            }),
            409,
          );
        if (input.attachmentIds.length > 0) {
          /*
           * Les pièces jointes de cette personne, déposées dans cette conversation et pas encore
           * envoyées, qu'aucun autre message de la file ne porte déjà. Une pièce jointe d'un autre,
           * ou déjà envoyée, ne se glisse pas dans la file.
           */
          const owned = await tx
            .select({ id: attachments.id })
            .from(attachments)
            .where(
              and(
                inArray(attachments.id, input.attachmentIds),
                eq(attachments.uploadedBy, actorId),
                eq(attachments.channelId, channelId),
                isNull(attachments.attachedAt),
                sql`not exists (select 1 from ${queuedMessages} where ${queuedMessages.threadId} = ${thread.threadId} and ${queuedMessages.attachmentIds} @> jsonb_build_array(${attachments.id}::text))`,
              ),
            );
          if (owned.length !== input.attachmentIds.length)
            throw new QueueRefusedError(
              personError("attachment.not_found"),
              404,
            );
        }
        const [inserted] = await tx
          .insert(queuedMessages)
          .values({
            ...(input.id === undefined ? {} : { id: input.id }),
            threadId: thread.threadId,
            channelId,
            userId: actorId,
            text: input.text,
            commandIds: input.commandIds,
            attachmentIds: input.attachmentIds,
            // Après le verrou : l'ordre est celui dans lequel le serveur a accepté les messages.
            createdAt: sql`clock_timestamp()`,
          })
          .onConflictDoNothing()
          .returning();
        // Un identifiant déjà pris dans un autre fil : une page ne tire jamais deux fois le même.
        if (!inserted)
          throw new QueueRefusedError(
            invalidRequest("This message id is already taken."),
            400,
          );
        return inserted;
      });
      await announce(thread);
      return wire(row, await filesFor([row]));
    },

    /**
     * Retire un message tant qu'il attend. Sa ligne s'efface, et les pièces jointes qu'il portait
     * avec elle : rien d'autre ne les nomme. Un message déjà pris pour un tour (ou lu, #428) ne se
     * retire plus.
     *
     * Escouade (#2116) : LE RETRAIT SE REDEMANDE, ET TIENT CONTRE UNE REMISE EN RETARD. La page qui a
     * remis un message sans avoir la réponse demande son retrait jusqu'à ce qu'on lui réponde. L'identifiant
     * retiré est gardé, même jamais reçu : la remise qui arrive après n'ajoute rien, et le même retrait
     * répond pareil. Reçu puis disparu sans avoir été retiré, le message est parti : c'est dit.
     */
    async remove(
      actorId: string,
      channelId: string,
      id: string,
    ): Promise<void> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      if (!UUID_SHAPE.test(id))
        throw new QueueRefusedError(personError("queue.not_found"), 404);
      const outcome = await database.transaction(async (tx) => {
        // Le verrou de l'ajout : une remise du même message passe avant, ou après et le trouve retiré.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`queued_messages:${thread.threadId}`}))`,
        );
        const received = {
          kind: QUEUE_RECEIVED_KIND,
          key: `${thread.threadId}:${id.toLowerCase()}`,
        };
        const withdrawn = { payload: { withdrawn: true } };
        const [deleted] = await tx
          .delete(queuedMessages)
          .where(
            and(
              eq(queuedMessages.id, id),
              eq(queuedMessages.threadId, thread.threadId),
              eq(queuedMessages.state, "pending"),
            ),
          )
          .returning({ attachmentIds: queuedMessages.attachmentIds });
        if (!deleted) {
          const [still] = await tx
            .select({ state: queuedMessages.state })
            .from(queuedMessages)
            .where(
              and(
                eq(queuedMessages.id, id),
                eq(queuedMessages.threadId, thread.threadId),
              ),
            )
            .limit(1);
          if (still) return "sent";
          const [first] = await tx
            .insert(workItems)
            .values({ ...received, ...withdrawn, finishedAt: sql`now()` })
            .onConflictDoNothing()
            .returning({ key: workItems.key });
          if (first) return "unknown";
          const [known] = await tx
            .select({ payload: workItems.payload })
            .from(workItems)
            .where(
              and(
                eq(workItems.kind, received.kind),
                eq(workItems.key, received.key),
              ),
            );
          return (known?.payload as { withdrawn?: unknown } | undefined)
            ?.withdrawn === true
            ? "withdrawn"
            : "sent";
        }
        await tx
          .insert(workItems)
          .values({ ...received, ...withdrawn, finishedAt: sql`now()` })
          .onConflictDoUpdate({
            target: [workItems.kind, workItems.key],
            set: withdrawn,
          });
        if (deleted.attachmentIds.length > 0)
          await tx
            .delete(attachments)
            .where(
              and(
                inArray(attachments.id, deleted.attachmentIds),
                eq(attachments.uploadedBy, actorId),
                isNull(attachments.attachedAt),
              ),
            );
        return "withdrawn";
      });
      if (outcome === "sent")
        throw new QueueRefusedError(personError("queue.already_sent"), 409);
      if (outcome === "unknown")
        throw new QueueRefusedError(personError("queue.not_found"), 404);
      await announce(thread);
    },

    /**
     * L'onglet prend les messages en attente de son fil pour le tour qui suit la fin du sien. Rien
     * quand il n'y a rien à prendre, ou que le fil travaille encore : une exécution tourne, ici ou
     * sur un autre réplica, ou un tour n'a pas fini entre deux exécutions (relu au moment de
     * prendre, `take`). L'onglet reprend quand l'évènement « a fini » lui fait relire la file.
     */
    async claim(
      actorId: string,
      channelId: string,
      confirmation?: string,
    ): Promise<ClaimWire | null> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      if (running(thread.threadId)) return null;
      const claimed = await take(thread, {
        ...(confirmation && { confirmation }),
      });
      if (claimed) await announce(thread);
      return claimed;
    },

    /**
     * Le tour qui portait ces messages a échoué dans l'onglet. Entré dans le fil (le run a commencé,
     * puis a échoué), son message y est déjà : les lignes s'effacent. Sinon ils reviennent en
     * attente, à leur place, et attendent la personne : le serveur ne les reprend pas, c'est elle
     * qui relance en écrivant de nouveau, ou en rouvrant la conversation.
     */
    async release(
      actorId: string,
      channelId: string,
      messageId: string,
    ): Promise<void> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      await afterFailure(thread, messageId, "held");
    },

    /**
     * Le battement du tour d'un onglet : tant que l'onglet le redit, son tour reste « au travail »
     * ({@link TAB_TURN_WINDOW_MS}). Il repousse l'échéance de ce tour, et la rétablit si elle n'y
     * est plus : un onglet encore en plein tour retrouve sa place au battement suivant, quoi qu'il
     * soit arrivé à la sienne. L'onglet n'envoie pas de battement après son « a fini » : ses signaux
     * partent l'un après l'autre (`tabTurnSignals`, `app/.../composer/server-queue.ts`).
     */
    async alive(
      actorId: string,
      channelId: string,
      turn: string,
    ): Promise<void> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      await recordTurnState(
        database,
        thread.threadId,
        true,
        turn,
        TAB_TURN_WINDOW_MS,
      );
    },

    /**
     * Le tour qui portait ces messages a réussi : leur texte est dans l'historique, leurs lignes
     * s'effacent. Le balayage du serveur fait de même pour un onglet fermé avant de le dire.
     */
    async settle(
      actorId: string,
      channelId: string,
      messageId: string,
    ): Promise<void> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      await drop(thread, messageId);
    },

    giveBack,
    drop,
  };
}

/**
 * Les routes de la file, sous `/api/channels/:channelId/queue` :
 *
 * - `GET` : la file de la personne dans cette conversation, et si le serveur la sait au travail ;
 * - `POST` : met un message en attente (`threadId`, `text`, `commandIds`, `attachmentIds`, et `id`
 *   quand la page peut le remettre une seconde fois) ;
 * - `DELETE /:id` : **Retirer**, tant que le message attend ;
 * - `POST /claim` : l'onglet prend les messages en attente pour le tour suivant ;
 * - `POST /release` et `POST /settle` (`messageId`) : ce tour a échoué, ou réussi ;
 * - `POST /alive` : le battement du tour de l'onglet.
 */
export function createFileDAttenteRoutes(
  file: FileDAttente,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /**
   * Escouade (#505) : la personne vient d'écrire dans cette conversation. Un message mis en attente
   * est le sien, écrit dans ce sujet : il en fait son sujet en cours (`markCurrentSubject`), même
   * si c'est le serveur qui l'enverra plus tard. Ne fait jamais échouer la mise en attente.
   */
  personWrote?: (actor: AgentActor, channelId: string) => Promise<unknown>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("/:channelId/queue", requireUser);
  routes.use("/:channelId/queue/*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof QueueRefusedError)
      return context.json(error.body, error.status);
    console.error(
      JSON.stringify({
        type: "queue-route-error",
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    return context.json(personError("queue.failed"), 500);
  });

  const messageIdOf = async (context: {
    req: { json: () => Promise<unknown> };
  }): Promise<string> => {
    const body = (await context.req.json().catch(() => null)) as {
      messageId?: unknown;
    } | null;
    if (typeof body?.messageId !== "string" || !body.messageId.trim())
      throw new QueueRefusedError(
        invalidRequest("Name the message that carried the queue."),
        400,
      );
    return body.messageId;
  };

  /** Le tour que l'onglet nomme dans le corps de la requête (`turn`), s'il en nomme un. */
  const turnOf = async (context: {
    req: { json: () => Promise<unknown> };
  }): Promise<unknown> => {
    const body = (await context.req.json().catch(() => null)) as {
      turn?: unknown;
    } | null;
    return body?.turn;
  };

  routes.get("/:channelId/queue", async (context) =>
    context.json(
      await file.list(context.var.actor.id, context.req.param("channelId")),
    ),
  );

  routes.post("/:channelId/queue", async (context) => {
    const parsed = parseQueueInput(await context.req.json().catch(() => null));
    if (!parsed.ok) throw parsed.error;
    const channelId = context.req.param("channelId");
    const message = await file
      .add(context.var.actor.id, channelId, parsed.value)
      .catch((error) => {
        if (error instanceof AlreadyGoneError) return null;
        throw error;
      });
    if (!message) return context.json({ message });
    await personWrote?.(context.var.actor, channelId).catch((error) =>
      console.error(
        JSON.stringify({
          type: "current-subject-write-failed",
          after: "queue-add",
          channelId,
          error: String(error),
        }),
      ),
    );
    return context.json({ message }, 201);
  });

  routes.post("/:channelId/queue/claim", async (context) => {
    const body = await context.req
      .json<{ confirmation?: unknown }>()
      .catch(() => null);
    return context.json({
      claimed: await file.claim(
        context.var.actor.id,
        context.req.param("channelId"),
        typeof body?.confirmation === "string" ? body.confirmation : undefined,
      ),
    });
  });

  routes.post("/:channelId/queue/release", async (context) => {
    await file.release(
      context.var.actor.id,
      context.req.param("channelId"),
      await messageIdOf(context),
    );
    return context.body(null, 204);
  });

  routes.post("/:channelId/queue/alive", async (context) => {
    await file.alive(
      context.var.actor.id,
      context.req.param("channelId"),
      tabTurnKey(await turnOf(context)),
    );
    return context.body(null, 204);
  });

  routes.post("/:channelId/queue/settle", async (context) => {
    await file.settle(
      context.var.actor.id,
      context.req.param("channelId"),
      await messageIdOf(context),
    );
    return context.body(null, 204);
  });

  routes.delete("/:channelId/queue/:id", async (context) => {
    await file.remove(
      context.var.actor.id,
      context.req.param("channelId"),
      context.req.param("id"),
    );
    return context.body(null, 204);
  });

  return routes;
}
