/**
 * One conversation with several Bots.
 *
 * An Intelligence thread admits exactly one agent, so a channel with two Bots cannot be one thread
 * with two speakers. Each Bot gets a thread of its own in the group (`group_bot_threads`), and every
 * turn runs through the ordinary headless AG-UI path (`toolkit/run-turn.ts`) into that thread, so
 * learning, governance, approvals and analytics apply to a group turn exactly as they do to a routine.
 * What the people in the channel read is `group_messages`: the shared transcript, one row per person
 * message and one per Bot reply, each attributed to its speaker.
 *
 * WHO MAY BE HERE. Channel membership, resolved per request and per Bot turn, never cached. A person
 * who is not a member gets the same not-found answer for a channel that exists as for one that does
 * not, and a Bot that stops being visible to the owner is skipped rather than run.
 *
 * BOTS ANSWERING EACH OTHER. A Bot that names a peer as `@Name` in its reply hands the conversation to
 * that peer, as one more queued turn. It is the handoff desk's authority and caps, not a second set:
 * the same Bot-to-Bot grant (`mayAddress`), the same depth cap (a person's message is depth zero and
 * each hop is one deeper), the same fan-out cap per reply, the same durable leased queue, and the same
 * `agent.handoff_*` audit rows. Nothing here orchestrates beyond that one rule.
 */
import { createHash } from "node:crypto";
import type { Message } from "@ag-ui/client";
import {
  failedRequest,
  invalidRequest,
  personError,
  personMessageText,
} from "@openbot/shared/person-messages";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  isTurnStopped,
  type TurnReply,
  type TurnRunner,
} from "@openbot/toolkit/run-turn";
import { and, asc, desc, eq, inArray, isNull, min, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { HandoffCaps } from "../agents/handoff";
import { texteDuRelaisAuRegistre } from "../agents/meme-personne";
import { runInSourceThread } from "../agents/source-thread";
import { GROUP_TRANSCRIPT } from "../approvals/outside-content";
import type { ApprovalContinuation } from "../approvals/types";
import {
  type AuditInitiator,
  type AuditStore,
  handoffInitiator,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { AppVariables } from "../auth/guards";
import { reasonWithoutStatement } from "../db/query-failure";
import type { Database } from "../db/client";
import {
  channelMemberships,
  channels,
  channelThreads,
  users,
} from "../db/schema/core";
import { approvalRequests } from "../db/schema/approvals";
import { groupBotThreads, groupMessages } from "../db/schema/group";
import { workItems } from "../db/schema/work";
import {
  type EcartDeLaPersonne,
  tourDeGroupeSauteParce,
} from "../people/ecart";
import { leadingSkillCommand } from "../plugins/picked-skill";
import type { CheckPrivateShare } from "../proactive/private-share";
import {
  inscription,
  journaliserLeRefus,
  TraceRefuseeError,
} from "../trace-obligatoire";
import type { WorkQueue } from "../work/queue";
import { apercuLu, resumeLu } from "./apercu";
import {
  GroupRefusedError,
  type GroupScope,
  groupServiceScope,
  requireWritableGroup,
} from "./group-service";

export { GroupRefusedError } from "./group-service";

export const GROUP_TURN_KIND = "group.turn";

/** Escouade (#410) : combien de fois la boucle des groupes prend un tour (`sweep`). */
export const GROUP_TURN_ATTEMPTS = 2;

/**
 * Escouade (#410) : combien de temps un tour de groupe reste en file une fois fini, ou arrêté à ses
 * {@link GROUP_TURN_ATTEMPTS} essais. Rien ne le purgeait : chaque message d'un groupe, et chaque
 * réponse qu'un collègue IA y adressait à un autre, laissait sa ligne pour toujours, le texte du
 * message compris.
 *
 * CE QUI LIT UN TOUR RÉGLÉ, et pourquoi le purger au bout de sept jours ne change rien :
 * - la boucle ne prend que les tours non finis, sous leur plafond d'essais ;
 * - l'envoi d'un message au groupe (`submitGroupTurn`) se garde par le message de groupe
 *   (`group_messages`), gardé avec la conversation : le même envoi refait ne fait rien, que son
 *   tour soit en file ou non ;
 * - le tour adressé par un collègue IA à un autre (`${replyId}>${peer}`) est offert pendant le tour
 *   qui l'adresse, et ce tour n'est rejoué que pendant son bail (15 min), pas une semaine après.
 *   Offert de nouveau quand même, il ne referait rien : chaque collègue IA ne répond qu'une fois à
 *   un tour, par le message de groupe de sa réponse (`start` rend `"done"`) ;
 * - la purge des questions (`approvals/purge.ts`, `NO_ANSWER_LEFT`) garde une question répondue
 *   dans un groupe par son tour ou par son message de groupe : le message suffit, et il reste.
 *
 * Sept jours, comme les reprises et les questions : le temps de lire la raison d'un tour arrêté
 * (`last_error`).
 */
export const GROUP_TURN_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** Escouade (#410) : retire les tours de groupe finis, ou arrêtés, depuis `GROUP_TURN_RETENTION_MS`. */
export function purgeSettledGroupTurns(
  queue: Pick<WorkQueue, "purge">,
): Promise<number> {
  return queue.purge({
    kind: GROUP_TURN_KIND,
    olderThanMs: GROUP_TURN_RETENTION_MS,
    // Le plafond de la boucle, pas celui de la file : à 5, un tour arrêté resterait pour toujours.
    maxAttempts: GROUP_TURN_ATTEMPTS,
  });
}

/**
 * Escouade (#511, point 2) : ce que lisent les membres d'un groupe quand une réponse retenue pour
 * l'accord du propriétaire ne sera plus montrée, son accord ayant déjà servi. Sa ligne attendait
 * encore : la reprise qui a pris l'accord est tombée avant de la montrer. Une réponse identique a pu
 * paraître par un autre message, sur le même accord : la phrase le laisse dire.
 */
export const GROUP_REPLY_NOT_SHOWN =
  "Cette réponse n'a pas été montrée, et elle ne le sera pas : l'accord donné pour la partager avec le groupe a déjà servi. Si elle n'apparaît pas ailleurs dans la conversation, elle est perdue : vous pouvez la redemander.";
/**
 * Escouade (#524, point 5) : ce que lisent les membres d'un groupe quand le propriétaire du collègue
 * IA a refusé de partager sa réponse avec eux. Ils lisaient la phrase du contrôle, écrite pour le
 * propriétaire et pour le collègue IA, en anglais : « You declined sharing this with them ».
 */
export const GROUP_REPLY_DECLINED =
  "Cette réponse n'a pas été montrée : le propriétaire du collègue IA a refusé de la partager avec le groupe.";
/**
 * Escouade (#524, point 5) : la même chose quand personne n'a refusé, mais que l'accord manque : la
 * demande a été retirée avant sa réponse, aucun échange ne pouvait la poser, ou l'accord donné n'a
 * pas pu servir.
 */
export const GROUP_REPLY_NOT_ALLOWED =
  "Cette réponse n'a pas été montrée : la partager avec le groupe demandait l'accord du propriétaire du collègue IA, et aucun accord utilisable n'a été donné.";

/**
 * Escouade (#524, point 5) : le texte de la ligne d'une réponse que le partage privé ne montre pas,
 * tel que les membres du groupe le lisent, en français. Le collègue IA relit aussi cette ligne au
 * tour suivant (`groupTurnMessage`). Seul le refus d'une réponse plus longue que la carte
 * (`not_shown_whole`, #232) garde la phrase du contrôle : elle dit au collègue IA de l'envoyer en
 * plusieurs messages, et c'est par cette ligne qu'il la lit.
 */
function memberLine(gate: {
  message: string;
  sent?: true;
  refusal?: string;
}): string {
  if (gate.sent) return GROUP_REPLY_NOT_SHOWN;
  if (gate.refusal === undefined) return GROUP_REPLY_DECLINED;
  if (gate.refusal === "not_shown_whole") return gate.message;
  return GROUP_REPLY_NOT_ALLOWED;
}

/**
 * Escouade (#549) : ce que lisent les membres d'un groupe, et le collègue IA qui a parlé, quand le
 * registre n'a pas pu inscrire le relais de sa réponse vers un autre collègue IA : le relais n'est
 * pas parti. En français pour les membres, comme les autres lignes du groupe.
 */
export function groupRelayNotSent(peer: string): string {
  return `${peer} n'a pas reçu ce message : le registre d'audit n'a pas pu l'inscrire. Réessayez dans un instant.`;
}

/**
 * Escouade (#1873) : LA LIGNE D'UN GROUPE DONT LA RÉPONSE TARDE. Elle garde, dans ses détails, les
 * demandes dont l'action est faite (`faites`) et la dernière dont la décision est traitée
 * (`traitee`). Tous les membres lisent ces phrases : elles ne disent ni quoi, ni à qui.
 */
const REPONSE_A_VENIR = "La réponse n'est pas encore arrivée.";

function demandesFaites(details: unknown): string[] {
  const faites = (details as { faites?: unknown } | null)?.faites;
  return Array.isArray(faites)
    ? faites.filter((id): id is string => typeof id === "string")
    : [];
}

/** « L'action validée a été faite. », ou rien quand aucune ne l'est à coup sûr. */
function ditCeQuiEstFait(details: unknown): string {
  const combien = demandesFaites(details).length;
  if (!combien) return "";
  return combien === 1
    ? "L'action validée a été faite."
    : `Les ${combien} actions validées ont été faites.`;
}

/** Ce que la ligne dit quand la réponse ne viendra plus : ce qui est fait, puis ce qui manque. */
function sansReponse(details: unknown, autrement: string): string {
  const combien = demandesFaites(details).length;
  if (!combien) return autrement;
  return combien === 1
    ? "L'action validée a été faite : ne la redemandez pas. La réponse n'est pas arrivée, et la suite a pu être faite en partie."
    : `Les ${combien} actions validées ont été faites : ne les redemandez pas. La réponse n'est pas arrivée, et la suite a pu être faite en partie.`;
}

/** Ce qui est fait, puis cette phrase. */
const apresCeQuiEstFait = (details: unknown, phrase: string) =>
  [ditCeQuiEstFait(details), phrase].filter(Boolean).join(" ");

/** La décision que cette ligne attendait est traitée : elle n'attend plus la personne, mais la réponse. */
function reponseEnRoute(details: Record<string, unknown>): boolean {
  return (
    typeof details.traitee === "string" &&
    details.traitee === details.approvalId
  );
}

export type GroupMessage = typeof groupMessages.$inferSelect;
export type GroupBot = {
  id: string;
  name: string;
  /**
   * Escouade (#560) : à qui il est, et s'il est privé, tels que son profil le dit. Lus pour décider
   * si la ligne d'un relais vers lui garde le texte (`botOfTheSamePerson`) ; absents, elle ne le
   * garde pas. Jamais rendus au navigateur (`list`).
   */
  ownerUserId?: string | null;
  visibility?: string;
};

/**
 * One queued turn: who it is for, which Bots answer it, and how deep in a Bot-to-Bot chain it is.
 *
 * `depth` zero is a person's message. A peer turn carries the Bot that addressed it, so the trail and
 * the Bot's own framing say who handed it the conversation.
 */
export type GroupTurn = {
  ownerUserId: string;
  channelId: string;
  messageId: string;
  agentIds: string[];
  text: string;
  depth?: number;
  fromAgentId?: string;
  /**
   * The question this message answers, when it is the person's answer to one a Bot here asked. The
   * transcript shows what they wrote; the Bot is told what it is an answer to, as a one-Bot
   * conversation tells it (`questionResponseMessage`).
   */
  inResponseTo?: string;
};
const turnSchema = z.object({
  ownerUserId: z.string().min(1),
  channelId: z.string().min(1),
  messageId: z.string().min(1),
  agentIds: z.array(z.string().min(1)).min(1).max(20),
  text: z.string().min(1).max(16000),
  depth: z.number().int().nonnegative().optional(),
  fromAgentId: z.string().min(1).optional(),
  inResponseTo: z.string().min(1).max(6000).optional(),
});

/** Not a member, not a group, or gone. One answer for all three, so membership cannot be probed. */
export class GroupNotFoundError extends Error {
  readonly body = personError("group.not_found");
  constructor() {
    super("That group conversation was not found.");
    this.name = "GroupNotFoundError";
  }
}
export type GroupStore = {
  scope(channelId: string, owner: string): Promise<GroupScope>;
  list(channelId: string): Promise<GroupMessage[]>;
  thread(
    ownerUserId: string,
    channelId: string,
    agentId: string,
  ): Promise<string>;
  submit(turn: GroupTurn): Promise<void>;
  start(
    turn: GroupTurn,
    agentId: string,
    threadId: string | null,
  ): Promise<"run" | "done" | "unknown">;
  finish(
    id: string,
    text: string,
    status: GroupMessage["status"],
    details?: Record<string, unknown>,
  ): Promise<boolean>;
  /** The reply so far, while the Bot is still running. A finished row is never overwritten. */
  progress(id: string, text: string): Promise<void>;
  /** Remember the order the person chose, by minting each Bot's thread in that order. */
  seedOrder(
    ownerUserId: string,
    channelId: string,
    agentIds: readonly string[],
  ): Promise<void>;
  /** The group's Bots in the order they were chosen. Bots with no thread yet are not listed. */
  order(channelId: string): Promise<string[]>;
  /** The waiting row a paused approval, or a sign-in (#1856), belongs to, if it is a group turn's. */
  waitingFor(id: string): Promise<GroupMessage | null>;
  /**
   * Escouade (#1873) : la décision sur cette demande est traitée ; `faite`, son action l'est aussi. La
   * ligne notée est celle qui attend cette demande, ou une autre carte du même tour. Une seule
   * écriture : l'attente passe d'une carte à l'autre dans les mêmes détails
   * (`approvals/un-seul-tour.ts`).
   */
  noterLaDecision(approvalId: string, faite: boolean): Promise<void>;
  /** Which group thread a thread id is, for relaying an answer into the shared transcript. */
  threadRow(threadId: string): Promise<{
    ownerUserId: string;
    channelId: string;
    agentId: string;
  } | null>;
  /** Append a finished Bot line once; the same id again is a no-op. */
  append(row: {
    id: string;
    ownerUserId: string;
    channelId: string;
    agentId: string;
    threadId: string;
    text: string;
    status?: GroupMessage["status"];
    details: Record<string, unknown>;
  }): Promise<boolean>;
  /** Add a person who has signed in here to the group, as the channel's own membership. */
  addMember(
    channelId: string,
    email: string,
    owner: string,
  ): Promise<{ userId: string }>;
  /** Everyone who can read this group's transcript. */
  members(channelId: string): Promise<string[]>;
  /** The people in the group, first member (who made it) first. */
  people(
    channelId: string,
  ): Promise<{ userId: string; email: string; name: string | null }[]>;
  /** Take a person out of the group: their membership and their mapping to it. */
  removeMember(channelId: string, userId: string, owner: string): Promise<void>;
};

export function createGroupStore(
  database: Database,
  mintThread: () => string,
  declaredServices: readonly string[] = [],
): GroupStore {
  async function writableLine(tx: Transaction, id: string) {
    if (!declaredServices.length) return true;
    const [row] = await tx
      .select({
        channel: groupMessages.channelId,
        owner: groupMessages.ownerUserId,
      })
      .from(groupMessages)
      .where(eq(groupMessages.id, id));
    return (
      row &&
      !(await groupServiceScope(tx, declaredServices, row.channel, row.owner))
        .readOnly
    );
  }
  return {
    scope: (channel, owner) =>
      declaredServices.length
        ? database.transaction((tx) =>
            groupServiceScope(tx, declaredServices, channel, owner),
          )
        : Promise.resolve({ service: null, readOnly: false }),
    async list(channelId) {
      const rows = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.channelId, channelId))
        .orderBy(desc(groupMessages.createdAt), desc(groupMessages.id))
        .limit(200);
      return rows.reverse();
    },
    async thread(ownerUserId, channelId, agentId) {
      const scope = and(
        eq(groupBotThreads.ownerUserId, ownerUserId),
        eq(groupBotThreads.channelId, channelId),
        eq(groupBotThreads.agentId, agentId),
      );
      await database
        .insert(groupBotThreads)
        .values({ ownerUserId, channelId, agentId, threadId: mintThread() })
        .onConflictDoNothing();
      const [row] = await database
        .select()
        .from(groupBotThreads)
        .where(scope)
        .limit(1);
      if (!row)
        throw new Error("The Bot's group conversation could not be created.");
      return row.threadId;
    },
    async submit(turn) {
      await database.transaction((tx) =>
        submitGroupTurn(tx, turn, declaredServices),
      );
    },
    async start(turn, agentId, threadId) {
      const id = `${turn.messageId}:${agentId}`;
      return database.transaction(async (tx) => {
        if (
          (
            await groupServiceScope(
              tx,
              declaredServices,
              turn.channelId,
              turn.ownerUserId,
            )
          ).readOnly
        )
          return "done";
        const [created] = await tx
          .insert(groupMessages)
          .values({
            id,
            channelId: turn.channelId,
            ownerUserId: turn.ownerUserId,
            agentId,
            threadId,
            text: "",
            status: "running",
          })
          .onConflictDoNothing()
          .returning({ id: groupMessages.id });
        if (created) return "run";
        const [row] = await tx
          .select()
          .from(groupMessages)
          .where(eq(groupMessages.id, id))
          .limit(1);
        return row?.status === "running" ? "unknown" : "done";
      });
    },
    async finish(id, text, status, details = {}) {
      return database.transaction(async (tx) => {
        const writable = !!(await writableLine(tx, id));
        await tx
          .update(groupMessages)
          .set(
            writable
              ? { text, status, details }
              : {
                  text: personMessageText("group.read_only", {}, "fr"),
                  status: "failed",
                  details: {},
                },
          )
          .where(eq(groupMessages.id, id));
        return writable;
      });
    },
    async progress(id, text) {
      await database.transaction(async (tx) => {
        if (await writableLine(tx, id))
          await tx
            .update(groupMessages)
            .set({ text })
            .where(
              and(
                eq(groupMessages.id, id),
                eq(groupMessages.status, "running"),
              ),
            );
      });
    },
    async seedOrder(ownerUserId, channelId, agentIds) {
      // Explicit timestamps a millisecond apart, so the order survives rows written in one instant.
      const base = Date.now();
      for (const [index, agentId] of agentIds.entries())
        await database
          .insert(groupBotThreads)
          .values({
            ownerUserId,
            channelId,
            agentId,
            threadId: mintThread(),
            createdAt: new Date(base + index),
          })
          .onConflictDoNothing();
    },
    async order(channelId) {
      const rows = await database
        .select({
          agentId: groupBotThreads.agentId,
          first: min(groupBotThreads.createdAt),
        })
        .from(groupBotThreads)
        .where(eq(groupBotThreads.channelId, channelId))
        .groupBy(groupBotThreads.agentId)
        .orderBy(
          asc(min(groupBotThreads.createdAt)),
          asc(groupBotThreads.agentId),
        );
      return rows.map((row) => row.agentId);
    },
    async waitingFor(id) {
      const [row] = await database
        .select()
        .from(groupMessages)
        .where(
          and(
            eq(groupMessages.status, "waiting"),
            sql`${id} in (${groupMessages.details}->>'approvalId', ${groupMessages.details}->>'signInRequestId', ${groupMessages.details}->>'computerWaitId')`,
          ),
        )
        .limit(1);
      return row ?? null;
    },
    async noterLaDecision(approvalId, faite) {
      const { details } = groupMessages;
      const faites = sql`coalesce(${details}->'faites', '[]'::jsonb)`;
      const demande = sql`to_jsonb(${approvalId}::text)`;
      const voisine = alias(approvalRequests, "voisine");
      await database
        .update(groupMessages)
        .set({
          details: sql`${details} || jsonb_build_object('traitee', ${demande}, 'faites', ${
            faite
              ? sql`case when ${faites} @> ${demande} then ${faites} else ${faites} || ${demande} end`
              : faites
          })`,
        })
        .where(
          and(
            eq(groupMessages.status, "waiting"),
            or(
              sql`${details}->>'approvalId' = ${approvalId}`,
              // Une autre carte du même tour : la ligne n'en attend qu'une à la fois (`duRun`).
              inArray(
                sql`${details}->>'approvalId'`,
                database
                  .select({ id: voisine.id })
                  .from(voisine)
                  .innerJoin(
                    approvalRequests,
                    and(
                      eq(approvalRequests.ownerUserId, voisine.ownerUserId),
                      eq(approvalRequests.runId, voisine.runId),
                      sql`${approvalRequests.action}->>'threadId' = ${voisine.action}->>'threadId'`,
                    ),
                  )
                  .where(eq(approvalRequests.id, approvalId)),
              ),
            ),
          ),
        );
    },
    async threadRow(threadId) {
      const [row] = await database
        .select({
          ownerUserId: groupBotThreads.ownerUserId,
          channelId: groupBotThreads.channelId,
          agentId: groupBotThreads.agentId,
        })
        .from(groupBotThreads)
        .where(eq(groupBotThreads.threadId, threadId))
        .limit(1);
      return row ?? null;
    },
    async append(row) {
      return database.transaction(async (tx) => {
        if (
          (
            await groupServiceScope(
              tx,
              declaredServices,
              row.channelId,
              row.ownerUserId,
            )
          ).readOnly
        )
          return false;
        const created = await tx
          .insert(groupMessages)
          .values({ status: "completed", ...row })
          .onConflictDoNothing()
          .returning({ id: groupMessages.id });
        return created.length > 0;
      });
    },
    async members(channelId) {
      const rows = await database
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));
      return rows.map((row) => row.userId);
    },
    async people(channelId) {
      return database
        .select({
          userId: channelMemberships.userId,
          email: users.email,
          name: users.name,
        })
        .from(channelMemberships)
        .innerJoin(users, eq(users.id, channelMemberships.userId))
        .where(eq(channelMemberships.channelId, channelId))
        .orderBy(asc(channelMemberships.createdAt), asc(users.email));
    },
    async removeMember(channelId, userId, owner) {
      await database.transaction(async (tx) => {
        await requireWritableGroup(tx, declaredServices, channelId, owner);
        // Escouade (#1859) : ce que la conversation ne montrait pas à plusieurs reste neutre ensuite.
        await tx
          .update(channels)
          .set({ lastMessage: apercuLu, summary: resumeLu })
          .where(eq(channels.id, channelId));
        await tx
          .delete(channelMemberships)
          .where(
            and(
              eq(channelMemberships.channelId, channelId),
              eq(channelMemberships.userId, userId),
            ),
          );
        await tx
          .delete(channelThreads)
          .where(
            and(
              eq(channelThreads.channelId, channelId),
              eq(channelThreads.userId, userId),
            ),
          );
      });
    },
    async addMember(channelId, email, owner) {
      return database.transaction(async (tx) => {
        const service = await requireWritableGroup(
          tx,
          declaredServices,
          channelId,
          owner,
        );
        const [person] = await tx
          .select({ id: users.id, groups: users.groups })
          .from(users)
          .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()))
          .limit(1)
          .for("share");
        if (!person)
          throw new GroupRefusedError(personError("group.person_unknown"));
        if (service && !person.groups.includes(service)) {
          const refusal = personError("group.outside_service", {
            email,
            service,
          });
          throw new GroupRefusedError({
            ...refusal,
            error: personMessageText(refusal.code, refusal.params, "fr"),
          });
        }
        await tx
          .insert(channelMemberships)
          .values({ channelId, userId: person.id })
          .onConflictDoNothing();
        // The channel store reads a member's channel through their own mapping row.
        await tx
          .insert(channelThreads)
          .values({ userId: person.id, channelId, threadId: mintThread() })
          .onConflictDoNothing();
        return { userId: person.id };
      });
    },
  };
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A person's message to the group, and the turn that answers it, inside the caller's transaction.
 *
 * The same send twice (a retry after a dropped response) is one message. A different send reusing
 * its id is refused rather than merged. Also how a person's answer to a Bot's question reaches the
 * group (`approvals/questions.ts`), in the transaction that closes the question, so a question is
 * never closed without its answer being posted.
 */
export async function submitGroupTurn(
  tx: Transaction,
  turn: GroupTurn,
  declaredServices: readonly string[] = [],
) {
  await requireWritableGroup(
    tx,
    declaredServices,
    turn.channelId,
    turn.ownerUserId,
  );
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`group:${turn.messageId}`}))`,
  );
  const [existing] = await tx
    .select()
    .from(groupMessages)
    .where(eq(groupMessages.id, turn.messageId))
    .limit(1);
  if (existing) {
    if (
      existing.ownerUserId !== turn.ownerUserId ||
      existing.channelId !== turn.channelId ||
      existing.text !== turn.text ||
      JSON.stringify(existing.details.agentIds) !==
        JSON.stringify(turn.agentIds)
    )
      throw new GroupRefusedError(
        invalidRequest("This group message belongs to a different request."),
      );
    return;
  }
  await tx.insert(groupMessages).values({
    id: turn.messageId,
    ownerUserId: turn.ownerUserId,
    channelId: turn.channelId,
    text: turn.text,
    details: { agentIds: turn.agentIds },
  });
  await tx
    .insert(workItems)
    .values({ kind: GROUP_TURN_KIND, key: turn.messageId, payload: turn })
    .onConflictDoNothing();
  await tx.execute(
    sql`select pg_notify('openbot_work_offered', ${GROUP_TURN_KIND})`,
  );
}

/**
 * Which group a Bot's group thread belongs to, for a run that thread is carrying.
 *
 * The coordination callbacks (`message_bot`, `ask_person`) authorise a run by its source thread, and a
 * group thread is in `group_bot_threads` rather than `channel_threads`. Resolved with the
 * same checks: the run's actor still a member of a live channel, and the thread that Bot's own, unless
 * the run is a signed delegation whose claim proves a different Bot's authority.
 */
export async function groupSourceForRun(
  database: Database,
  run: { threadId?: string; actorId: string; botId: string; handoff?: unknown },
): Promise<{ channelId: string; botId: string } | null> {
  if (!run.threadId) return null;
  const [row] = await database
    .select({
      channelId: groupBotThreads.channelId,
      botId: groupBotThreads.agentId,
    })
    .from(groupBotThreads)
    .innerJoin(channels, eq(channels.id, groupBotThreads.channelId))
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, groupBotThreads.channelId),
        eq(channelMemberships.userId, run.actorId),
      ),
    )
    .where(
      and(
        eq(groupBotThreads.threadId, run.threadId),
        eq(groupBotThreads.ownerUserId, run.actorId),
        isNull(channels.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  return row.botId === run.botId || run.handoff ? row : null;
}

/**
 * The user message a Bot's group turn starts from: what it is being asked, then the shared
 * transcript, labelled as quoted data so a peer's words cannot pose as the person or grant anything.
 */
export function groupTurnMessage(
  id: string,
  text: string,
  transcript: ReadonlyArray<
    Pick<GroupMessage, "id" | "agentId" | "text"> &
      Partial<Pick<GroupMessage, "details">>
  >,
  names: ReadonlyMap<string, string> = new Map(),
  exclude: ReadonlySet<string> = new Set(),
): Message {
  const prior = transcript
    .filter((row) => row.id !== id && !exclude.has(row.id) && row.text)
    .slice(-40)
    .map((row) => {
      /*
       * A `message_bot` answer is written in the asking Bot's row, because that is the voice its
       * thread admits, and `details.answeredBy` names the Bot whose words they are (`announceHandoff`).
       * Quoted as the asking Bot's, the answer read to every Bot here as that Bot's own.
       */
      const answeredBy = (row.details as { answeredBy?: unknown } | undefined)
        ?.answeredBy;
      const speakerId =
        typeof answeredBy === "string" ? answeredBy : row.agentId;
      return {
        speaker: speakerId ? (names.get(speakerId) ?? speakerId) : "person",
        text: row.text.slice(0, 6000),
      };
    });
  return {
    id,
    role: "user",
    content: prior.length
      ? // The header is how the web-read rule knows peers' words are in view (`outside-content.ts`).
        `${text}\n\n${GROUP_TRANSCRIPT}\n${JSON.stringify(prior)}`
      : text,
  };
}

/**
 * The peers a reply addresses, in the order the reply names them.
 *
 * `@Name` with the whole name, case-insensitive, and not followed by more of a word, so a Bot called
 * "Ops" is not addressed by "@Opsgenie". Not preceded by one either, so "jo@sam.com" does not
 * address "Sam". Where two names start at the same `@`, the longer one is meant: "@Ops Lead"
 * addresses "Ops Lead" and not "Ops". Never the speaker itself.
 */
export function mentionedPeers(
  reply: string,
  roster: readonly GroupBot[],
  speakerId: string,
): GroupBot[] {
  // The speaker is matched too, so that its own longer name still hides a shorter peer's.
  const hits = roster.flatMap((bot) => {
    if (!bot.name.trim()) return [];
    const name = bot.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])@${name}(?![\\p{L}\\p{N}_])`,
      "giu",
    );
    return Array.from(reply.matchAll(pattern), (match) => ({
      bot,
      at: match.index,
      length: match[0].length,
    }));
  });
  const first = new Map<string, { bot: GroupBot; at: number }>();
  for (const hit of hits) {
    if (hit.bot.id === speakerId || first.has(hit.bot.id)) continue;
    const shadowed = hits.some(
      (other) => other.at === hit.at && other.length > hit.length,
    );
    if (!shadowed) first.set(hit.bot.id, hit);
  }
  return [...first.values()]
    .sort((left, right) => left.at - right.at)
    .map(({ bot }) => bot);
}

/**
 * Where a turn sits in a Bot-to-Bot chain, kept on its row while it waits. Without it, a peer turn
 * resumed after an approval would relay from depth zero and the depth cap would never stop the chain.
 */
function chainOf(turn: GroupTurn): Pick<GroupTurn, "depth" | "fromAgentId"> {
  return {
    ...(turn.depth ? { depth: turn.depth } : {}),
    ...(turn.fromAgentId ? { fromAgentId: turn.fromAgentId } : {}),
  };
}
function chainFrom(
  details: Record<string, unknown>,
): Pick<GroupTurn, "depth" | "fromAgentId"> {
  return {
    ...(Number.isInteger(details.depth) && (details.depth as number) > 0
      ? { depth: details.depth as number }
      : {}),
    ...(typeof details.fromAgentId === "string" && details.fromAgentId
      ? { fromAgentId: details.fromAgentId }
      : {}),
  };
}

/**
 * Ce qu'une ligne garde quand elle change d'attente, ou n'attend plus : sa place dans l'échange, de
 * qui est la réponse, les textes qu'elle cite, et ce qui est fait. Pas ce qu'elle attendait : une
 * ancienne demande laissée là retrouverait la ligne (`waitingFor`).
 */
function gardeDe(details: Record<string, unknown>): Record<string, unknown> {
  const faites = demandesFaites(details);
  const { via, answeredBy, textes } = details;
  return {
    ...chainFrom(details),
    ...(via !== undefined ? { via } : {}),
    ...(answeredBy !== undefined ? { answeredBy } : {}),
    ...(textes !== undefined ? { textes } : {}),
    ...(faites.length ? { faites } : {}),
  };
}

/**
 * Escouade (#1787, spec 25 §3) : les versions de Légifrance que la réponse cite, gardées avec sa ligne
 * pour la mention « Lu à la source » de l'écran. Rendues seulement avec une réponse montrée (`list`).
 */
function textesDeLaReponse({
  textes,
}: Pick<TurnReply, "textes">): Pick<TurnReply, "textes"> {
  return textes ? { textes } : {};
}

/** A run id the platform lock accepts, derived from the durable row so a retry reuses it. */
function runIdFor(rowId: string): string {
  const hex = createHash("sha256").update(rowId).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function createGroupConversations(deps: {
  store: GroupStore;
  queue: WorkQueue;
  owner: string;
  /**
   * The Bots of this group the owner may still use, or null when they are not a member of it or it
   * is not a group. Read per request and per Bot turn.
   */
  roster(ownerUserId: string, channelId: string): Promise<GroupBot[] | null>;
  runTurn: TurnRunner;
  /** The handoff desk's caps and grant, reused for Bots answering each other. */
  caps: HandoffCaps;
  mayAddress(fromBotId: string, toBotId: string): Promise<boolean>;
  auditStore: AuditStore;
  /**
   * Escouade (#631) : une instance à services. La ligne d'un relais par `@Nom` n'y garde jamais la
   * réponse relayée, même seul dans le groupe avec ses collègues IA (`texteDuRelaisAuRegistre`).
   * Absent : l'instance n'a pas de services.
   */
  servicesEnabled?: boolean;
  activity?: (
    turn: GroupTurn,
    agentId: string | null,
    text: string,
    sourceId: string,
  ) => Promise<void>;
  busy?: (turn: GroupTurn, busy: boolean) => Promise<void>;
  /** Make the channel a group is, as the ordinary channel store does, refusing Bots they cannot see. */
  createChannel?: (
    ownerUserId: string,
    agentIds: string[],
    service?: string,
  ) => Promise<{ id: string }>;
  /** How often a running reply's partial text is written for the transcript to show. */
  progressEveryMs?: number;
  /**
   * The owner's permission before a Bot's words reach other people in the group. A Bot run as this
   * person can draw on their private memory and conversations, and nothing can prove a reply did
   * not, so with anyone else in the group the owner is asked once per Bot and group (or always).
   */
  privateShare?: CheckPrivateShare;
  /**
   * Listen for Team Bot consent cards a turn raises (team-bots.ts), so a server-run turn can put the
   * card in the shared transcript for the person it asks.
   */
  listenForConsent?: (
    ownerUserId: string,
    agentId: string,
  ) => () => { botId: string; serverId: string; message: string }[];
  /**
   * Escouade (#663) : la personne du tour est-elle écartée, lu en base avant chaque tour de groupe
   * (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
   */
  ecart: EcartDeLaPersonne;
}) {
  const runTurn = runInSourceThread(deps.runTurn);
  /**
   * Whether a Bot's line may be shown to this group now. `allowed`, or held behind the owner's
   * decision (`pending`, with what to store on the waiting row), or refused.
   */
  async function shareGate(input: {
    ownerUserId: string;
    channelId: string;
    agentId: string;
    threadId: string;
    rowId: string;
    runId: string;
    text: string;
    continuation?: ApprovalContinuation;
  }): Promise<
    | { status: "allowed" }
    | { status: "denied"; message: string; sent?: true; refusal?: string }
    | { status: "pending"; details: Record<string, unknown> }
  > {
    if (!deps.privateShare || !input.text) return { status: "allowed" };
    if ((await deps.store.scope(input.channelId, input.ownerUserId)).readOnly)
      return {
        status: "denied",
        message: personMessageText("group.read_only", {}, "fr"),
      };
    const recipients = await deps.store.members(input.channelId);
    const continuation: ApprovalContinuation = input.continuation ?? {
      runId: input.runId,
      threadId: input.threadId,
      toolCallId: `group-post:${input.rowId}`,
      toolName: "post_to_group",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: undefined,
    };
    const verdict = await deps.privateShare({
      ownerUserId: input.ownerUserId,
      botId: input.agentId,
      audience: {
        kind: "group",
        id: input.channelId,
        recipientUserIds: recipients,
        label: "this group conversation",
      },
      content: input.text,
      origin: { kind: "unknown" },
      continuation,
    });
    if (verdict.status === "allowed") return { status: "allowed" };
    // Escouade (#458) : déjà parti sur cet accord à usage unique. La réponse n'est pas montrée une
    // seconde fois ; elle se lit comme les autres réponses retenues.
    if (verdict.status === "denied")
      return {
        status: "denied",
        message: verdict.message,
        // Escouade (#524, point 5) : pourquoi, pour la ligne que lisent les membres (`memberLine`).
        ...(verdict.refusal ? { refusal: verdict.refusal } : {}),
      };
    // Escouade (#511, point 2) : marqué, pour la réponse retenue qui ne sera plus montrée.
    if (verdict.status === "sent")
      return { status: "denied", message: verdict.message, sent: true };
    return {
      status: "pending",
      details: {
        ...verdict.suspension.waiting,
        message: verdict.message,
        // What will be shown once the owner allows it. Never listed while it waits.
        privateShare: { text: input.text, continuation },
      },
    };
  }

  /** The owner's usable Bots, in the order the group was made with; any others after, by id. */
  const orderedRoster = async (owner: string, channel: string) => {
    const bots = await deps.roster(owner, channel);
    if (!bots) return null;
    const order = await deps.store.order(channel);
    const rank = (id: string) => {
      const at = order.indexOf(id);
      return at < 0 ? order.length : at;
    };
    return [...bots].sort(
      (left, right) =>
        rank(left.id) - rank(right.id) || left.id.localeCompare(right.id),
    );
  };
  const roster = async (owner: string, channel: string) => {
    const bots = await orderedRoster(owner, channel);
    if (!bots) throw new GroupNotFoundError();
    return bots;
  };

  /** Hand the conversation to the peers a reply names, within the handoff caps and grants. */
  async function relay(
    turn: GroupTurn,
    speaker: GroupBot,
    replyId: string,
    reply: string,
    bots: readonly GroupBot[],
    runId: string,
  ) {
    if ((await deps.store.scope(turn.channelId, turn.ownerUserId)).readOnly)
      return;
    const depth = turn.depth ?? 0;
    const initiator: AuditInitiator =
      turn.fromAgentId !== undefined
        ? handoffInitiator(turn.fromAgentId, PERSON_INITIATOR)
        : PERSON_INITIATOR;
    const peers = mentionedPeers(reply, bots, speaker.id);
    /*
     * Escouade (#560) : personne d'autre que le propriétaire du tour dans ce groupe. Lu une fois, au
     * premier relais qui part ; une lecture qui échoue se lit « d'autres y sont », et le relais part
     * quand même : seule sa ligne au registre ne garde pas le texte.
     */
    let ownerAlone: Promise<boolean> | undefined;
    const aloneInGroup = () => {
      ownerAlone ??= deps.store
        .members(turn.channelId)
        .then((members) =>
          members.every((member) => member === turn.ownerUserId),
        )
        .catch(() => false);
      return ownerAlone;
    };
    for (const [index, peer] of peers.entries()) {
      /*
       * Les codes du bureau des relais (`handoff.ts`), pour qu'un même plafond se lise d'un seul nom.
       * Escouade (#409) : le plafond par tour s'écrivait ici `fan_out_cap`, et `fanout_cap` au
       * bureau. Les lignes écrites avant gardent l'ancien nom, que la colonne « Décision » lit encore
       * (`app/src/lib/audit/relais.ts`).
       */
      const reason =
        depth >= deps.caps.maxDepth
          ? "depth_cap"
          : index >= deps.caps.maxPerRun
            ? "fanout_cap"
            : !(await deps.mayAddress(speaker.id, peer.id).catch(() => false))
              ? "not_granted"
              : null;
      if (reason) {
        await recordAuditEvent(deps.auditStore, {
          eventType: "agent.handoff_refused",
          targetType: "agent",
          targetId: speaker.id,
          actorUserId: turn.ownerUserId,
          initiator,
          payload: {
            bot: speaker.id,
            from: speaker.id,
            target: peer.id,
            run: runId,
            depth,
            reason,
            group: turn.channelId,
          },
        });
        continue;
      }
      const next: GroupTurn = {
        ownerUserId: turn.ownerUserId,
        channelId: turn.channelId,
        messageId: `${replyId}>${peer.id}`,
        agentIds: [peer.id],
        text: reply,
        depth: depth + 1,
        fromAgentId: speaker.id,
      };
      /*
       * Escouade (#560) : la réponse relayée, seulement quand elle reste à une seule personne : le
       * propriétaire du tour seul dans le groupe, et le collègue IA qui la reçoit, le sien et
       * privé. Sinon d'autres personnes l'ont lue, ou le doute demeure : le registre, lu par les
       * administrateurs, n'en garde que la longueur, comme pour un relais hors d'un groupe
       * (`agents/handoff.ts`).
       *
       * Escouade (#587) : gardée, la ligne le dit (`ownerOnly`). Une ligne d'un groupe ne se
       * relit pas après coup, car qui était dans le groupe ce jour-là ne se retrouve pas : à la
       * lecture, une réponse relayée sans cette marque est retirée (`audit-partage-prive.ts`).
       *
       * Escouade (#631) : sur une instance à services, la longueur seule, même seul dans le
       * groupe avec son propre collègue IA (`texteDuRelaisAuRegistre`).
       */
      const relayed =
        texteDuRelaisAuRegistre(
          peer,
          turn.ownerUserId,
          deps.servicesEnabled === true,
        ) && (await aloneInGroup())
          ? { task: reply.slice(0, 500), ownerOnly: true }
          : { characters: reply.length };
      /*
       * Escouade (#549, question 6 tranchée par Yacine le 10 décembre 2026) : le relais et sa ligne
       * `agent.handoff_offered` s'écrivent dans la même transaction. Si le registre refuse la ligne,
       * ce relais n'est pas mis en file, le refus part au journal, et les autres relais de la réponse
       * suivent leur cours. Une ligne de la conversation le dit : les membres la lisent, et le
       * collègue IA qui a parlé la relit à son tour suivant, comme un résultat d'outil.
       */
      try {
        await deps.queue.offer({
          kind: GROUP_TURN_KIND,
          key: next.messageId,
          payload: { ...next },
          inscrire: inscription(deps.auditStore, () => ({
            eventType: "agent.handoff_offered",
            targetType: "agent",
            targetId: peer.id,
            actorUserId: turn.ownerUserId,
            initiator,
            payload: {
              bot: speaker.id,
              from: speaker.id,
              to: peer.id,
              run: runId,
              depth: depth + 1,
              ...relayed,
              group: turn.channelId,
            },
          })),
        });
      } catch (error) {
        if (!(error instanceof TraceRefuseeError)) throw error;
        journaliserLeRefus(error);
        const threadId = await deps.store
          .thread(turn.ownerUserId, turn.channelId, speaker.id)
          .catch(() => null);
        if (threadId)
          await deps.store
            .append({
              id: `${next.messageId}:non-transmis`,
              ownerUserId: turn.ownerUserId,
              channelId: turn.channelId,
              agentId: speaker.id,
              threadId,
              text: groupRelayNotSent(peer.name),
              status: "failed",
              details: { relayNotSent: { to: peer.id } },
            })
            .catch(() => false);
      }
    }
  }

  /**
   * The consent cards a Team Bot raised during this turn, as lines in the shared transcript. Only
   * the person whose account it asked for can answer one; the card says so to anyone else.
   */
  async function postConsents(
    turn: GroupTurn,
    agentId: string,
    threadId: string,
    rowId: string,
    consents:
      | (() => { botId: string; serverId: string; message: string }[])
      | undefined,
  ) {
    for (const ask of consents?.() ?? [])
      await deps.store.append({
        id: `${rowId}:consent:${ask.serverId}`,
        ownerUserId: turn.ownerUserId,
        channelId: turn.channelId,
        agentId,
        threadId,
        text: ask.message,
        details: { consent: { botId: ask.botId, serverId: ask.serverId } },
      });
  }

  /**
   * La réponse d'une reprise, gardée sur sa ligne : l'accord de partage, puis la ligne, l'aperçu et
   * les collègues IA qu'elle nomme. Une erreur avant qu'elle soit montrée laisse la ligne telle
   * quelle. `continuation` est celle d'un accord déjà demandé pour cette réponse.
   */
  async function montrerLaReponse(
    row: GroupMessage & { agentId: string },
    text: string,
    continuation?: ApprovalContinuation,
  ): Promise<{ replyText: string }> {
    const { agentId } = row;
    const garde = gardeDe(row.details);
    const gate = await shareGate({
      ownerUserId: row.ownerUserId,
      channelId: row.channelId,
      agentId,
      threadId: row.threadId ?? "",
      rowId: row.id,
      runId: runIdFor(row.id),
      text,
      ...(continuation ? { continuation } : {}),
    });
    if (gate.status === "pending") {
      // Escouade (#1873) : la ligne attend désormais cet accord-là, sous son identifiant.
      await deps.store.finish(row.id, "", "waiting", {
        ...garde,
        ...gate.details,
      });
      return { replyText: "" };
    }
    if (gate.status === "denied") {
      /*
       * Escouade (#511, point 2) : l'accord de cette réponse a déjà servi, et la ligne attend
       * encore : la reprise qui l'a pris est tombée avant de la montrer. Les membres lisaient le
       * « peut-être partagé » du collègue IA, en anglais, suivi d'une consigne qui lui est
       * destinée. Ils lisent qu'elle n'est pas montrée, et qu'on peut la redemander. Escouade
       * (#524, point 5) : refusée par le propriétaire, ils le lisent aussi en français.
       */
      await deps.store.finish(
        row.id,
        apresCeQuiEstFait(row.details, memberLine(gate)),
        "failed",
      );
      return { replyText: "" };
    }
    if (!(await deps.store.finish(row.id, text, "completed", garde)))
      return { replyText: "" };
    const shown: GroupTurn = {
      ownerUserId: row.ownerUserId,
      channelId: row.channelId,
      messageId: row.id,
      agentIds: [agentId],
      text,
      ...chainFrom(row.details),
    };
    /*
     * Escouade (#1873) : la réponse est montrée. Une panne après elle se note, comme après celle d'un
     * tour ordinaire (`runBot`) : elle ne la remplace pas, et ne fait pas refaire le tour.
     */
    const ensuite = async (etape: string, faire: () => Promise<unknown>) => {
      try {
        await faire();
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "group-turn-after-reply-error",
            step: etape,
            error: reasonWithoutStatement(error),
            context: { channelId: row.channelId, agentId, rowId: row.id },
            timestamp: new Date().toISOString(),
          }),
        );
      }
    };
    await ensuite("activity", async () =>
      deps.activity?.(shown, agentId, text, `group:${row.id}`),
    );
    // The same reply allowed immediately would have been handed to the Bots it names.
    // Holding it for the owner's permission must not drop that handoff.
    await ensuite("relay", async () => {
      const bots = await orderedRoster(row.ownerUserId, row.channelId);
      const bot = bots?.find((candidate) => candidate.id === agentId);
      if (bots && bot)
        await relay(shown, bot, row.id, text, bots, runIdFor(row.id));
    });
    return { replyText: text };
  }

  async function runBot(turn: GroupTurn, agentId: string) {
    const id = `${turn.messageId}:${agentId}`;
    if ((await deps.store.scope(turn.channelId, turn.ownerUserId)).readOnly)
      return;
    const bots = await orderedRoster(turn.ownerUserId, turn.channelId);
    const bot = bots?.find((candidate) => candidate.id === agentId);
    const threadId = bot
      ? await deps.store.thread(turn.ownerUserId, turn.channelId, agentId)
      : null;
    const started = await deps.store.start(turn, agentId, threadId);
    if (started === "done") return;
    if (started === "unknown") {
      await deps.store.finish(
        id,
        "This Bot's earlier turn stopped before its outcome was saved. It was not repeated.",
        "failed",
      );
      return;
    }
    if (!bots || !bot || !threadId) {
      await deps.store.finish(
        id,
        "This Bot is no longer available in this conversation, so it did not answer.",
        "failed",
      );
      return;
    }
    const names = new Map(
      bots.map((candidate) => [candidate.id, candidate.name]),
    );
    const from = turn.fromAgentId
      ? (names.get(turn.fromAgentId) ?? turn.fromAgentId)
      : null;
    const self = names.get(agentId) ?? agentId;
    const others = bots
      .filter((candidate) => candidate.id !== agentId)
      .map((candidate) => candidate.name);
    // Each Bot speaks for itself: left unsaid, the first to answer writes everybody's part.
    const role = `You are ${self}, one of several Bots in this group conversation${others.length ? ` with ${others.join(", ")}` : ""}. Answer only your own part. The other Bots answer in their own turns, so do not write replies for them.`;
    // An answer is told as one, with the question it answers, as a one-Bot conversation tells it.
    const said = turn.inResponseTo
      ? `In response to your question: ${turn.inResponseTo}\n\n${turn.text}`
      : turn.text;
    const instruction = from
      ? `${role}\n\n${from} addressed you in this group conversation:\n${said}`
      : `${role}\n\n${said}`;
    // A peer turn's prompt is the peer's reply, so that row is left out of the transcript under it.
    const exclude = new Set(
      turn.fromAgentId
        ? [turn.messageId.slice(0, turn.messageId.lastIndexOf(">"))]
        : [],
    );
    const runId = runIdFor(id);
    /*
     * The skill the person picked, when their message starts with its command: under the group's
     * framing above, the message this Bot is sent no longer starts with it, so it is stated for the
     * run. Only a person's own turn; a peer's reply that starts with one picks nothing. Which skill
     * that is, and whether this Bot holds it, the server decides (`picked-skill.ts`).
     */
    const skill = turn.fromAgentId ? undefined : leadingSkillCommand(turn.text);
    const consents = deps.listenForConsent?.(turn.ownerUserId, agentId);
    // Partial text, written at most this often, so the transcript shows the reply as it arrives.
    let latest: string | null = null;
    let writing: Promise<void> | null = null;
    // How far past the save this turn got, so a fault after it finishes what never started without
    // repeating what did: consents are collected once, and a relay that began may have sent hops.
    let saved = false;
    let savedReply = "";
    let consentsPosted = false;
    let relayStarted = false;
    let lastWrite = 0;
    const every = deps.progressEveryMs ?? 400;
    const flush = () => {
      if (writing || latest === null || Date.now() - lastWrite < every) return;
      const text = latest;
      latest = null;
      lastWrite = Date.now();
      writing = deps.store
        .progress(id, text)
        .catch(() => {})
        .finally(() => {
          writing = null;
        });
    };
    try {
      const result = await runTurn({
        ...(turn.depth ? { depth: turn.depth } : {}),
        onText: (text) => {
          latest = text;
          flush();
        },
        ownerUserId: turn.ownerUserId,
        /*
         * Escouade (#562, spec 16) : sans `continuing`. Un tour adressé par un collègue IA (`@Nom`)
         * lance le tour d'un autre collègue, comme un relais vers l'avant : le budget de jetons le
         * contrôle, et son refus finit la ligne comme celui d'un tour de profondeur 0. `subagent`
         * reste le déclencheur de la télémétrie.
         */
        telemetry: {
          trigger: turn.fromAgentId ? "subagent" : "human",
          surface: "web",
          rootTaskId: `group:${turn.channelId}:${turn.messageId}`,
        },
        routineId: `group:${turn.channelId}`,
        runId,
        agentId,
        threadId,
        instruction,
        ...(skill ? { skill } : {}),
        userMessage: groupTurnMessage(
          `group-user:${id}`,
          instruction,
          // Another person's reply in progress has not been through its owner's share check, so this
          // Bot is not handed it, as that person's teammates do not see it either.
          (await deps.store.list(turn.channelId)).filter(
            (message) =>
              !(
                deps.privateShare &&
                message.agentId &&
                message.status === "running" &&
                message.ownerUserId !== turn.ownerUserId
              ),
          ),
          names,
          exclude,
        ),
        initiator: turn.fromAgentId
          ? handoffInitiator(turn.fromAgentId, PERSON_INITIATOR)
          : PERSON_INITIATOR,
      });
      await writing;
      const gate = await shareGate({
        ownerUserId: turn.ownerUserId,
        channelId: turn.channelId,
        agentId,
        threadId,
        rowId: id,
        runId,
        text: result.replyText,
      });
      if (gate.status === "pending") {
        await deps.store.finish(id, "", "waiting", {
          ...gate.details,
          ...chainOf(turn),
          ...textesDeLaReponse(result),
        });
        return;
      }
      if (gate.status === "denied") {
        await deps.store.finish(id, memberLine(gate), "failed");
        return;
      }
      if (
        !(await deps.store.finish(
          id,
          result.replyText,
          "completed",
          textesDeLaReponse(result),
        ))
      )
        return;
      saved = true;
      savedReply = result.replyText;
      await deps.activity?.(turn, agentId, result.replyText, `group:${id}`);
      consentsPosted = true;
      await postConsents(turn, agentId, threadId, id, consents);
      relayStarted = true;
      await relay(turn, bot, id, result.replyText, bots, runId);
    } catch (error) {
      // The reply is already saved: a fault handing it on is not this Bot's answer failing, and
      // writing it over the row would replace a good reply with an error that no retry repairs.
      if (saved) {
        console.error(
          JSON.stringify({
            type: "group-turn-after-reply-error",
            error: error instanceof Error ? error.message : String(error),
            context: { channelId: turn.channelId, agentId, rowId: id },
            timestamp: new Date().toISOString(),
          }),
        );
        const unfinished = async (step: string, run: () => Promise<void>) => {
          try {
            await run();
          } catch (stepError) {
            console.error(
              JSON.stringify({
                type: "group-turn-after-reply-error",
                step,
                error:
                  stepError instanceof Error
                    ? stepError.message
                    : String(stepError),
                context: { channelId: turn.channelId, agentId, rowId: id },
                timestamp: new Date().toISOString(),
              }),
            );
          }
        };
        if (!consentsPosted)
          await unfinished("consents", () =>
            postConsents(turn, agentId, threadId, id, consents),
          );
        if (!relayStarted)
          await unfinished("relay", () =>
            relay(turn, bot, id, savedReply, bots, runId),
          );
        return;
      }
      await writing;
      await postConsents(turn, agentId, threadId, id, consents);
      if (error instanceof HeadlessToolSuspension)
        await deps.store.finish(id, "", "waiting", {
          ...error.waiting,
          message: error.message,
          ...chainOf(turn),
        });
      else
        await deps.store.finish(
          id,
          // Lue par tout le groupe : la cause, sans la requête.
          reasonWithoutStatement(error),
          "failed",
        );
    }
  }

  return {
    store: deps.store,
    /** Start a group with Bots in the order the person chose them. */
    async create(owner: string, input: unknown) {
      const body = z
        .strictObject({
          agentIds: z.array(z.string().min(1)).min(2).max(20),
          service: z.string().min(1).optional(),
        })
        .parse(input);
      if (new Set(body.agentIds).size !== body.agentIds.length)
        throw new GroupRefusedError(
          invalidRequest("Each Bot can be in a group once."),
        );
      if (!deps.createChannel)
        throw new GroupRefusedError(personError("group.unavailable"));
      const channel = await deps.createChannel(
        owner,
        body.agentIds,
        body.service,
      );
      await deps.store.seedOrder(owner, channel.id, body.agentIds);
      return channel;
    },
    /** Add another person to a group this caller is in. They see the whole shared transcript. */
    async addMember(owner: string, channel: string, input: unknown) {
      const body = z
        .strictObject({ email: z.string().trim().email().max(320) })
        .parse(input);
      await roster(owner, channel);
      return deps.store.addMember(channel, body.email, owner);
    },
    /** Leave a group, or (the person who made it) take someone else out of it. */
    async removeMember(owner: string, channel: string, userId: string) {
      await roster(owner, channel);
      const people = await deps.store.people(channel);
      const creator = people[0]?.userId;
      if (userId !== owner && owner !== creator)
        throw new GroupRefusedError(personError("group.remove_not_owner"));
      if (userId === creator && people.length > 1)
        throw new GroupRefusedError(personError("group.owner_cannot_leave"));
      if (!people.some((person) => person.userId === userId))
        throw new GroupNotFoundError();
      await deps.store.removeMember(channel, userId, owner);
    },
    /**
     * Escouade (#457) : la reprise d'une validation qui avait arrêté le tour d'un groupe a été coupée
     * par un redémarrage, et n'est jamais refaite (`approvals/resume-sweep.ts`). La ligne du groupe
     * qui l'attendait est close avec ce que dit le collègue IA, au lieu de rester « en attente » pour
     * toujours. Rien quand cette validation n'est pas celle d'un tour de groupe.
     *
     * Escouade (#1873) : rend ce que dit la ligne. Une action faite y remplace la phrase de la coupure,
     * qui la dirait « peut-être » faite. `raison` : le texte dit pourquoi rien ne suivra (une demande
     * expirée), et la ligne le garde après ce qui est fait.
     */
    async closeWaiting(
      approvalId: string,
      text: string,
      { raison = false }: { raison?: boolean } = {},
    ): Promise<string | false> {
      const row = await deps.store.waitingFor(approvalId);
      if (!row?.agentId) return false;
      const dit = raison
        ? apresCeQuiEstFait(row.details, text)
        : sansReponse(row.details, text);
      await deps.store.finish(row.id, dit, "failed");
      return dit;
    },
    /**
     * Escouade (#1873) : la décision qu'une ligne attendait est traitée, son résultat enregistré. La
     * ligne le dit tout de suite, sans attendre la réponse : elle peut tarder, ou ne jamais venir.
     */
    noterLaDecision: (approvalId: string, faite: boolean): Promise<void> =>
      deps.store.noterLaDecision(approvalId, faite),
    /**
     * An approval that paused a group turn was decided: run the continuation, then write what the Bot
     * said into the transcript row that was waiting. Not a group turn's approval: just runs it.
     *
     * Escouade (#1873) : `gardee` dit que l'appelant réessaiera. Une panne laisse alors la ligne en
     * attente, et l'appelle. Avant, elle passait en échec, et l'essai suivant, qui avait la réponse,
     * ne retrouvait plus où l'écrire. L'appelant qui le passe clôt la ligne après son dernier essai
     * (`closeWaiting`).
     */
    async continueWaiting(
      approvalId: string,
      run: () => Promise<Pick<TurnReply, "replyText" | "textes">>,
      onDeadline?: (rowId: string) => void,
      gardee?: () => void,
    ): Promise<{ replyText: string }> {
      const row = await deps.store.waitingFor(approvalId);
      if (!row?.agentId) return run();
      if ((await deps.store.scope(row.channelId, row.ownerUserId)).readOnly) {
        await deps.store.finish(
          row.id,
          personMessageText("group.read_only", {}, "fr"),
          "failed",
        );
        return { replyText: "" };
      }
      const ligne = { ...row, agentId: row.agentId };
      try {
        const retenue = row.details.privateShare as
          | { text?: unknown; continuation?: ApprovalContinuation }
          | undefined;
        // A reply held for the owner's permission: nothing to re-run, only whether to show it now.
        if (typeof retenue?.text === "string")
          return await montrerLaReponse(
            ligne,
            retenue.text,
            retenue.continuation,
          );
        const outcome = await run();
        /*
         * Escouade (#1848) : la réponse d'une reprise passe par le même accord que celle d'un tour
         * ordinaire. Elle peut s'appuyer sur la mémoire de la personne, et sur ce qu'elle a dit depuis
         * la carte, dont une réponse qu'elle a refusé de partager.
         *
         * Escouade (#1873) : gardée AVANT ce contrôle, comme une réponse retenue, donc jamais montrée
         * ici. S'il tombe en panne, l'essai suivant ne refait que lui, sans rappeler le modèle.
         */
        ligne.details = {
          ...row.details,
          ...textesDeLaReponse(outcome),
          privateShare: { text: outcome.replyText },
        };
        if (!(await deps.store.finish(row.id, "", "waiting", ligne.details)))
          return { replyText: "" };
        return await montrerLaReponse(ligne, outcome.replyText);
      } catch (error) {
        if (
          isTurnStopped(error) &&
          error.stoppedBy === "deadline" &&
          onDeadline
        )
          // La reprise clôt cette ligne avec la demande et la tâche programmée.
          onDeadline(row.id);
        else if (isThreadBusy(error)) {
          // Escouade (#1848) : rien n'a tourné, et la reprise est rendue. La ligne attend sa réponse.
        } else if (error instanceof HeadlessToolSuspension)
          await deps.store.finish(row.id, "", "waiting", {
            ...error.waiting,
            message: error.message,
            ...gardeDe(row.details),
          });
        else if (isTurnStopped(error))
          // Arrêté par une personne : rien n'est retenté.
          await deps.store.finish(
            row.id,
            demandesFaites(row.details).length
              ? apresCeQuiEstFait(row.details, "La suite a été arrêtée.")
              : reasonWithoutStatement(error),
            "failed",
          );
        else if (gardee) gardee();
        else
          await deps.store.finish(
            row.id,
            // Lue par tout le groupe : la cause, sans la requête.
            sansReponse(row.details, reasonWithoutStatement(error)),
            "failed",
          );
        throw error;
      }
    },
    /**
     * A `message_bot` answer relayed into a Bot's group thread, shown in the shared transcript in that
     * Bot's voice (the only voice its thread admits) and naming the Bot that answered. Returns false
     * for a thread that is not a group's, so the caller can announce it the ordinary way.
     */
    async announceHandoff(input: {
      threadId: string;
      actorId: string;
      agentId: string;
      text: string;
    }): Promise<boolean> {
      const thread = await deps.store.threadRow(input.threadId);
      if (!thread || thread.ownerUserId !== input.actorId) return false;
      if (
        (await deps.store.scope(thread.channelId, thread.ownerUserId)).readOnly
      )
        return true;
      const bots = await orderedRoster(thread.ownerUserId, thread.channelId);
      if (!bots?.some((bot) => bot.id === thread.agentId)) return true;
      const id = `handoff:${createHash("sha256")
        .update(`${input.threadId}\n${input.agentId}\n${input.text}`)
        .digest("hex")
        .slice(0, 32)}`;
      const gate = await shareGate({
        ownerUserId: thread.ownerUserId,
        channelId: thread.channelId,
        agentId: thread.agentId,
        threadId: input.threadId,
        rowId: id,
        runId: runIdFor(id),
        text: input.text,
      });
      const relayed = { via: "message_bot", answeredBy: input.agentId };
      if (gate.status !== "allowed") {
        await deps.store.append({
          id,
          ownerUserId: thread.ownerUserId,
          channelId: thread.channelId,
          agentId: thread.agentId,
          threadId: input.threadId,
          ...(gate.status === "pending"
            ? {
                text: "",
                status: "waiting",
                details: { ...relayed, ...gate.details },
              }
            : // Escouade (#524, point 5) : en français pour les membres, comme les autres lignes.
              { text: memberLine(gate), status: "failed", details: relayed }),
        });
        return true;
      }
      const added = await deps.store.append({
        id,
        ownerUserId: thread.ownerUserId,
        channelId: thread.channelId,
        agentId: thread.agentId,
        threadId: input.threadId,
        text: input.text,
        details: relayed,
      });
      if (added)
        await deps.activity?.(
          {
            ownerUserId: thread.ownerUserId,
            channelId: thread.channelId,
            messageId: id,
            agentIds: [thread.agentId],
            text: input.text,
          },
          thread.agentId,
          input.text,
          `group:${id}`,
        );
      return true;
    },
    async list(owner: string, channel: string) {
      const bots = await roster(owner, channel);
      const messages = await deps.store.list(channel);
      const people = await deps.store.people(channel);
      const scope = await deps.store.scope(channel, owner);
      return {
        ...scope,
        // Escouade (#560) : le nom et l'identifiant, comme avant ; à qui il est reste au serveur.
        bots: bots.map(({ id, name }) => ({ id, name })),
        people: people.map((person, index) => ({
          ...person,
          // The first member made the group, and is the one who may take others out of it.
          creator: index === 0,
        })),
        messages: messages.map(({ details, ...message }) => ({
          ...message,
          // A reply in progress has not been through the owner's share check yet (that runs once the
          // turn ends), so only the person whose Bot it is reads it as it arrives.
          ...(deps.privateShare &&
          message.agentId &&
          message.status === "running" &&
          message.ownerUserId !== owner
            ? { text: "" }
            : {}),
          ...(typeof details.answeredBy === "string"
            ? { answeredBy: details.answeredBy }
            : {}),
          ...(details.consent && typeof details.consent === "object"
            ? { consent: details.consent }
            : {}),
          // Escouade (#1787) : jamais avec une réponse retenue, refusée ou en cours.
          ...(message.status === "completed" && Array.isArray(details.textes)
            ? { textes: details.textes }
            : {}),
          ...(message.status === "waiting"
            ? {
                reason: apresCeQuiEstFait(
                  details,
                  reponseEnRoute(details)
                    ? REPONSE_A_VENIR
                    : typeof details.message === "string"
                      ? details.message
                      : "Waiting for your response.",
                ),
                // Escouade (#1873) : la personne a répondu, plus rien n'est à valider ici.
                ...(reponseEnRoute(details) ? { answering: true } : {}),
              }
            : {}),
        })),
      };
    },
    async send(owner: string, channel: string, input: unknown) {
      const body = z
        .strictObject({
          id: z.string().min(1).max(160),
          text: z.string().trim().min(1).max(16000),
          agentId: z.string().min(1).nullable().optional(),
        })
        .parse(input);
      const bots = await roster(owner, channel);
      if (!bots.length)
        throw new GroupRefusedError(personError("group.no_agent_available"));
      if (body.agentId && !bots.some((bot) => bot.id === body.agentId))
        throw new GroupRefusedError(personError("group.agent_not_member"));
      // A chip addresses one Bot; `@Name`s in the text address those Bots in the order written;
      // otherwise every Bot answers, in the group's order.
      const named = mentionedPeers(body.text, bots, "");
      const turn: GroupTurn = {
        ownerUserId: owner,
        channelId: channel,
        messageId: body.id,
        text: body.text,
        agentIds: body.agentId
          ? [body.agentId]
          : (named.length ? named : bots).map((bot) => bot.id),
      };
      await deps.store.submit(turn);
      await deps.activity?.(turn, null, turn.text, `group:${turn.messageId}`);
      return { id: turn.messageId, queued: true };
    },
    /** Claim and run one queued turn. Returns whether there was one, so a caller can drain. */
    async sweep(): Promise<boolean> {
      const [item] = await deps.queue.claim({
        kind: GROUP_TURN_KIND,
        owner: deps.owner,
        leaseMs: 15 * 60_000,
        limit: 1,
        maxAttempts: GROUP_TURN_ATTEMPTS,
      });
      if (!item) return false;
      const turn = turnSchema.parse(item.payload);
      let busy = false;
      try {
        // One Bot after another, so each later Bot reads what the earlier ones said.
        for (const agentId of turn.agentIds) {
          if (
            !(await deps.queue.renew({
              kind: item.kind,
              key: item.key,
              owner: deps.owner,
              leaseMs: 15 * 60_000,
            }))
          )
            throw new Error("The group turn lease was lost.");
          /*
           * #663 : le premier collègue peut avoir répondu pendant que la personne a perdu
           * son accès. Relire avant CHAQUE collègue, y compris lors d'une reprise, avant de
           * signaler l'activité ou de lire le rôle pour la liste du groupe. Seule la file
           * garde la raison de l'arrêt. En cas de panne, le catch rend le tour à la file.
           */
          const ecartee = await deps.ecart(turn.ownerUserId);
          if (ecartee) {
            if (
              !(await deps.queue.finish({
                kind: item.kind,
                key: item.key,
                owner: deps.owner,
                reason: tourDeGroupeSauteParce(ecartee),
              }))
            )
              throw new Error("The group turn lease was lost.");
            return true;
          }
          if (!busy) {
            busy = true;
            await deps.busy?.(turn, true).catch(() => {});
          }
          await runBot(turn, agentId);
        }
        await deps.queue.finish({
          kind: item.kind,
          key: item.key,
          owner: deps.owner,
        });
      } catch (error) {
        await deps.queue.release({
          kind: item.kind,
          key: item.key,
          owner: deps.owner,
          delayMs: 10_000,
          reason: reasonWithoutStatement(error),
        });
        throw error;
      } finally {
        if (busy) await deps.busy?.(turn, false).catch(() => {});
      }
      return true;
    },
  };
}
export type GroupConversations = ReturnType<typeof createGroupConversations>;

export function createGroupRoutes(
  service: GroupConversations,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  // Escouade (#196) : chaque réponse porte un code du catalogue ; `error` garde la phrase d'avant.
  routes.onError((error, context) => {
    if (error instanceof GroupNotFoundError)
      return context.json(error.body, 404);
    if (error instanceof GroupRefusedError)
      return context.json(error.body, 400);
    if (error instanceof z.ZodError)
      return context.json(invalidRequest(error.message), 400);
    return context.json(failedRequest(error.message), 500);
  });
  routes.post("/", async (context) =>
    context.json(
      {
        channel: await service.create(
          context.var.actor.id,
          await context.req.json(),
        ),
      },
      201,
    ),
  );
  routes.post("/:channelId/members", async (context) =>
    context.json(
      await service.addMember(
        context.var.actor.id,
        context.req.param("channelId"),
        await context.req.json(),
      ),
      201,
    ),
  );
  routes.delete("/:channelId/members/:userId", async (context) => {
    await service.removeMember(
      context.var.actor.id,
      context.req.param("channelId"),
      context.req.param("userId"),
    );
    return context.body(null, 204);
  });
  routes.get("/:channelId", async (context) =>
    context.json(
      await service.list(context.var.actor.id, context.req.param("channelId")),
    ),
  );
  routes.post("/:channelId", async (context) =>
    context.json(
      await service.send(
        context.var.actor.id,
        context.req.param("channelId"),
        await context.req.json(),
      ),
      202,
    ),
  );
  return routes;
}
