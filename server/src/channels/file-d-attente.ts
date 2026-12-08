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
} from "@openbot/shared/file-d-attente";
import {
  invalidRequest,
  type PersonError,
  personError,
} from "@openbot/shared/person-messages";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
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
 *   jointes pour toute la file, puisque ses messages partent ensemble en un seul message.
 * - **Une seule prise.** L'onglet prend les messages (« en attente » → « envoyé ») par un passage
 *   conditionnel, puis lance le tour avec l'identifiant du message qui les porte. Deux onglets, deux
 *   balayages ou deux réplicas qui prennent en même temps : un seul obtient les lignes. Le serveur
 *   prend ce que personne n'a pris (`file-d-attente-serveur.ts`).
 * - **Un tour qui échoue les rend** à la file, à leur place. Un tour qui réussit efface leurs lignes.
 *
 * L'état de la file passe par la notification Postgres et la WebSocket des conversations
 * (`events.ts`), au seul propriétaire du fil : l'évènement dit que la file a changé, l'application la
 * relit. Une notification Postgres ne porte pas 8 000 octets, et dix messages en portent davantage.
 */

/** Combien de temps après la fin d'un tour le serveur prend les messages que personne n'a pris. */
export const SERVER_DRAIN_DELAY_MS = 30_000;

/**
 * Au-delà, un « travaille » posé sans « a fini » est celui d'un onglet fermé ou d'un serveur arrêté
 * en plein tour : la file ne l'attend plus. Compté depuis le dernier signe du tour, son début ou la
 * fin de sa dernière exécution, si bien qu'un long tour de l'onglet, fait de plusieurs exécutions,
 * reste « au travail » tant que ses exécutions se suivent. Le double de l'échéance d'un tour sans
 * navigateur, comme une routine en cours (`working.ts`).
 */
export const ABANDONED_TURN_MS = 2 * TURN_LIMITS.turnTimeoutMs;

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
};

type Row = typeof queuedMessages.$inferSelect;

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
    },
  };
}

/**
 * Vrai quand ce fil travaille d'après ce que la base en garde : un tour a commencé et n'a pas fini,
 * et son dernier signe date de moins de {@link ABANDONED_TURN_MS}. Une expression SQL, pour que la
 * lecture de la file et le balayage du serveur posent la même question.
 */
export const travailleEnBase = sql<boolean>`(${channelThreads.turnStartedAt} is not null and greatest(${channelThreads.turnStartedAt}, ${localThreads.updatedAt}) > now() - make_interval(secs => ${ABANDONED_TURN_MS / 1000}))`;

/**
 * Garde en base l'état « travaille » d'un fil : posé au début d'un tour, vidé à sa fin, avec l'heure
 * de la fin. Appelé par chaque signal de tour (`ChannelStore.signalBusy` et `signalChannelBusy`). Un
 * fil qu'aucune conversation ne montre (le fil de brouillon d'un relais) n'a pas de ligne : rien
 * n'est écrit.
 */
export async function recordTurnState(
  database: Pick<Database, "update">,
  threadId: string,
  busy: boolean,
): Promise<void> {
  await database
    .update(channelThreads)
    .set(
      busy
        ? { turnStartedAt: sql`now()` }
        : { turnStartedAt: null, turnEndedAt: sql`now()` },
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

/** Le même ordre partout : celui d'arrivée, l'identifiant départageant deux lignes de la même heure. */
function inOrder(rows: readonly Row[]): Row[] {
  return [...rows].sort(
    (left, right) =>
      left.createdAt.getTime() - right.createdAt.getTime() ||
      left.id.localeCompare(right.id),
  );
}

export type FileDAttenteDeps = {
  database: Database;
  /**
   * Vrai quand une exécution tourne en ce moment dans ce fil, dans ce processus : le verrou d'un tour
   * du serveur, ou le run du navigateur dans le store du runtime. La base ne le sait pas : le verrou
   * est en mémoire (spec 12). Absent, la base seule répond.
   */
  running?: (threadId: string) => boolean;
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
      .leftJoin(localThreads, eq(localThreads.id, channelThreads.threadId))
      .where(eq(channelThreads.threadId, threadId))
      .limit(1);
    return row?.working === true;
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
   * nouvel identifiant de message. Le passage est conditionnel : de deux prises qui se croisent, la
   * seconde attend la première, relit l'état, et ne prend rien. `extra` restreint ce que le serveur
   * prend (les messages qu'il n'a pas déjà essayé trop de fois).
   */
  const take = async (
    thread: QueueThread,
    extra?: ReturnType<typeof sql>,
  ): Promise<ClaimWire | null> => {
    const messageId = crypto.randomUUID();
    const taken = await database
      .update(queuedMessages)
      .set({ state: "sent", messageId, claimedAt: sql`now()` })
      .where(
        and(
          eq(queuedMessages.threadId, thread.threadId),
          eq(queuedMessages.state, "pending"),
          ...(extra ? [extra] : []),
        ),
      )
      .returning();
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
   * d'arrivée ne change pas. `counted` : un essai du serveur de plus, pour qu'un tour qui échoue
   * toujours ne soit pas relancé sans fin (`file-d-attente-serveur.ts`).
   */
  const giveBack = async (
    thread: QueueThread,
    messageId: string,
    counted = false,
  ): Promise<void> => {
    const back = await database
      .update(queuedMessages)
      .set({
        state: "pending",
        messageId: null,
        claimedAt: null,
        ...(counted
          ? { serverAttempts: sql`${queuedMessages.serverAttempts} + 1` }
          : {}),
      })
      .where(
        and(
          eq(queuedMessages.threadId, thread.threadId),
          eq(queuedMessages.messageId, messageId),
          eq(queuedMessages.state, "sent"),
        ),
      )
      .returning({ id: queuedMessages.id });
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

  return {
    threadOf,
    working,
    announce,
    take,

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
        .orderBy(asc(queuedMessages.createdAt), asc(queuedMessages.id));
      const files = await filesFor(rows);
      return {
        messages: rows.map((row) => wire(row, files)),
        working: await working(thread.threadId),
      };
    },

    /**
     * Met un message en attente dans le fil de cette personne, à la suite. Refusé quand le fil nommé
     * n'est pas le sien dans cette conversation, que la conversation est une conversation de groupe
     * (elle a sa propre file, `group.ts`), ou qu'une limite est atteinte.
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
            threadId: thread.threadId,
            channelId,
            userId: actorId,
            text: input.text,
            commandIds: input.commandIds,
            attachmentIds: input.attachmentIds,
            // Après le verrou : l'ordre est celui dans lequel le serveur a accepté les messages.
            createdAt: sql`clock_timestamp()`,
          })
          .returning();
        if (!inserted) throw new Error("The queued message was not written.");
        return inserted;
      });
      await announce(thread);
      return wire(row, await filesFor([row]));
    },

    /**
     * Retire un message tant qu'il attend. Sa ligne s'efface, et les pièces jointes qu'il portait
     * avec elle : rien d'autre ne les nomme. Un message déjà pris pour un tour (ou lu, #428) ne se
     * retire plus.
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
      await database.transaction(async (tx) => {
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
          throw still
            ? new QueueRefusedError(personError("queue.already_sent"), 409)
            : new QueueRefusedError(personError("queue.not_found"), 404);
        }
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
      });
      await announce(thread);
    },

    /**
     * L'onglet prend les messages en attente de son fil pour le tour qui suit la fin du sien. Rien
     * quand il n'y a rien à prendre, ou que le fil travaille encore : une exécution tourne, ici ou
     * sur un autre réplica, ou un tour n'a pas fini entre deux exécutions. L'onglet reprend quand
     * l'évènement « a fini » lui fait relire la file.
     */
    async claim(actorId: string, channelId: string): Promise<ClaimWire | null> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      if (await working(thread.threadId)) return null;
      const claimed = await take(thread);
      if (claimed) await announce(thread);
      return claimed;
    },

    /** Le tour qui portait ces messages a échoué : ils reviennent en attente, à leur place. */
    async release(
      actorId: string,
      channelId: string,
      messageId: string,
    ): Promise<void> {
      const thread = await threadOf(actorId, channelId);
      if (!thread) throw notFound();
      await giveBack(thread, messageId);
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
 * - `POST` : met un message en attente (`threadId`, `text`, `commandIds`, `attachmentIds`) ;
 * - `DELETE /:id` : **Retirer**, tant que le message attend ;
 * - `POST /claim` : l'onglet prend les messages en attente pour le tour suivant ;
 * - `POST /release` et `POST /settle` (`messageId`) : ce tour a échoué, ou réussi.
 */
export function createFileDAttenteRoutes(
  file: FileDAttente,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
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

  routes.get("/:channelId/queue", async (context) =>
    context.json(
      await file.list(context.var.actor.id, context.req.param("channelId")),
    ),
  );

  routes.post("/:channelId/queue", async (context) => {
    const parsed = parseQueueInput(await context.req.json().catch(() => null));
    if (!parsed.ok) throw parsed.error;
    return context.json(
      {
        message: await file.add(
          context.var.actor.id,
          context.req.param("channelId"),
          parsed.value,
        ),
      },
      201,
    );
  });

  routes.post("/:channelId/queue/claim", async (context) =>
    context.json({
      claimed: await file.claim(
        context.var.actor.id,
        context.req.param("channelId"),
      ),
    }),
  );

  routes.post("/:channelId/queue/release", async (context) => {
    await file.release(
      context.var.actor.id,
      context.req.param("channelId"),
      await messageIdOf(context),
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
