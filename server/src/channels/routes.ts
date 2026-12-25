import {
  APERCU_NON_PARTAGE,
  untitledLine,
} from "@openbot/shared/conversation-title";
import { TAB_TURN_WINDOW_MS } from "@openbot/shared/file-d-attente";
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { readFiring } from "@openbot/shared/routine-firing";
import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  AgentNotFoundError,
  type AgentProfileStore,
} from "../agents/profile-store";
import type { AgentActor, AgentProfile } from "../agents/profile-types";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import {
  agentPreferences,
  agentProfiles,
  agents,
  approvalRequests,
  botTasks,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  users,
} from "../db/schema";
import { parsePageLimit } from "../paging";
import type { EcartDeLaPersonne } from "../people/ecart";
import {
  type Inscription,
  inscription,
  refusSansTrace,
} from "../trace-obligatoire";
import type { UserPreferencesStore } from "../user-preferences";
import { apercuLu, EST_UN_GROUPE, resumeLu, sourceEcrite } from "./apercu";
import {
  ACCENTED,
  type AloneConversation,
  type ColleagueProfile,
  type ColleagueRow,
  colleagueRows,
  colleaguesFound,
  folded,
  PLAIN,
  roleText,
  searchPattern,
} from "./collegues";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
  type ChannelEventHub,
} from "./events";
import { recordTurnState, tabTurnKey, travailleEnBase } from "./file-d-attente";
import {
  GroupRefusedError,
  groupServiceScope,
  requireWritableGroup,
  serviceForNewGroup,
} from "./group-service";
import { subscribeChannelSocket, upgradeWebSocket } from "./socket";
import {
  currentSubject,
  currentSubjects,
  markCurrentSubject,
  restoreCurrentSubject,
  subjectPointer,
} from "./sujet-en-cours";
import {
  firstPlainLine,
  MAX_TITLE_GRAPHEMES,
  oneLine,
  plainLine,
} from "./text";
import type { ThreadIdentity } from "./thread-identity";
import { type ChannelWork, channelWorkDto, workIn } from "./working";

export type AgentChannel = {
  id: string;
  name: string;
  agentIds: string[];
  threadId: string;
  active: boolean;
  /**
   * When something was last said here, or null for a conversation nobody has used.
   *
   * On the channel itself rather than only on the roster summary, because the conversation screen
   * needs it: a thread the history store does not know about is an empty NEW conversation when this
   * is null and a conversation whose history is unreachable when it is set, and those are different
   * things to put on the screen. See the note in `channel-chat.tsx`.
   */
  lastMessageAt: Date | null;
  /**
   * Escouade (#505) : ce que l'en-tête de la conversation écrit après le nom du collègue IA, le titre
   * du sujet : son nom, sinon ses premiers mots, comme la barre de gauche (`untitledLine`). Null pour
   * une conversation où rien n'a encore été dit. Lu par `get` seulement.
   */
  title?: string | null;
  /** Escouade (#505) : la conversation d'une tâche confiée. Lu par `get` seulement. */
  task?: boolean;
};

/** A channel plus the last thing said in it, which is what a roster renders. */
export type ChannelSummary = AgentChannel & {
  /**
   * What the conversation is called, or null: the name its owner gave it, else the few words the
   * naming sweep wrote. Readers fall back to `opening`, then the channel's name.
   */
  summary: string | null;
  /** The person's first words here, plain, or null: the conversation's name until `summary`. */
  opening: string | null;
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  createdAt: Date;
  /** Whether the caller pinned this channel. A pin is per-member, so this is the caller's, only. */
  pinned: boolean;
  /** When the caller last had this channel open, or null for never. The caller's, only. */
  lastReadAt: Date | null;
  /** Whether the caller started this conversation, which is who may rename it. See `rename`. */
  canRename: boolean;
  readOnly?: boolean;
  /**
   * Whether this is a task's own conversation (tasks/*), which holds one piece of work. Choosers of
   * "a conversation with this Bot", such as where its check-ins reach the person, leave these out.
   */
  task: boolean;
};

/** What a client that ran an agent reports back about the message it just saw. */
export type ChannelActivity = {
  text: string;
  /** The agent that said it, or null when a person did. */
  agentId: string | null;
  at: Date;
};

/** One page of somebody's channels, newest activity first. */
export type ChannelPage = {
  channels: ChannelSummary[];
  /** Where the next page starts, or null at the end. */
  nextCursor: string | null;
};

export type ChannelQuery = {
  cursor?: string;
  limit?: number;
  /**
   * Escouade (#505, spec 15 §2) : la liste des sujets d'un collègue IA. Seulement les conversations
   * de la personne avec ce collègue IA seul, tâches confiées comprises, de la plus récente à la plus
   * ancienne, sans les épinglées en tête.
   */
  subjectsOf?: string;
  /**
   * Escouade (#506, spec 15 §3) : `group`, les conversations de groupe seulement, pour la section
   * **Groupes** de la barre de gauche, dans l'ordre de la barre (épinglées d'abord).
   */
  kind?: "group";
  /**
   * Escouade (#506, spec 15 §3) : la recherche de la barre de gauche, sur toutes les conversations de
   * la personne : leur titre (le nom donné, sinon le résumé) ou leurs premiers mots, sans tenir compte
   * de la casse ni des accents. De la plus récente à la plus ancienne. Pas le texte des messages
   * (question 13).
   */
  search?: string;
};

/**
 * How many channels one page holds.
 *
 * The sidebar asked for all of them on every render, one row per channel-agent pair, and nothing
 * removes a channel: somebody who talks to their Bot daily accumulates thousands, so a query that is
 * instant in a demo returns thousands of rows on every page load for every employee, and grows
 * monotonically. A page is what a sidebar can show anyway.
 */
const DEFAULT_CHANNEL_PAGE = 50;

/** The most a caller may ask for, so the endpoint cannot be talked back into reading everything. */
const MAX_CHANNEL_PAGE = 200;

/** Escouade (#506) : combien de conversations une recherche de la barre rend, les plus récentes. */
const SEARCH_PAGE = 50;

/** Escouade (#506) : le plus long texte qu'on cherche, assez pour un titre (`MAX_TITLE_GRAPHEMES`). */
const MAX_SEARCH_CODE_POINTS = 200;

/**
 * Where a page stopped: every part of the sort, in sort order.
 *
 * `pinned` leads, because the ordering does: a keyset cursor has to name the whole sort key or the
 * next page is selected by a different rule than the page it follows, which serves some channels
 * twice and others never. `recency` and `id` are both here for the same reason — two channels can
 * share a timestamp.
 */
type ChannelCursor = { pinned: boolean; recency: string; id: string };

/** The shape the encoder writes: UTC, to the millisecond (older cursors) or the microsecond. */
const CURSOR_RECENCY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function encodeChannelCursor(cursor: ChannelCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/**
 * A malformed cursor reads as the first page, which is the honest answer to a stale link.
 *
 * A cursor minted before `pinned` existed is malformed by this definition, and deliberately: it
 * describes a position in an ordering this query no longer has.
 *
 * `recency` has to be the timestamp the encoder writes, not merely a string: it is cast with
 * `::timestamptz` in the page query, so any other string used to reach PostgreSQL and answer 500.
 */
export function decodeChannelCursor(
  value: string | undefined,
): ChannelCursor | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as ChannelCursor;
    return typeof parsed?.id === "string" &&
      typeof parsed?.recency === "string" &&
      CURSOR_RECENCY.test(parsed.recency) &&
      !Number.isNaN(Date.parse(parsed.recency)) &&
      typeof parsed?.pinned === "boolean"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The roster's sort key, as SQL, in the order it sorts.
 *
 * Every part descends, which is what lets the cursor be one row comparison rather than a nest of
 * ORs: a pin is 1 and no pin is 0, so `desc` puts pinned channels first, and both remaining parts
 * already wanted `desc`. Starting a conversation counts as activity — a channel somebody just made
 * has nothing said in it yet and is the one they are about to type in, so ordering on the message
 * alone would bury it under every channel that has one.
 *
 * The browser repeats the recency half when the socket patches a row, and lifts pinned rows at
 * render; both must agree with this, or the list reorders itself on the next event. See `byRecency`
 * in use-channel-events.ts and `pinnedFirst` in app-sidebar.tsx. A routine's question about which
 * conversation to post in lists them in this order too (routines/store.ts), so the person reads its
 * options in the order the sidebar shows them. Any query using it must join `channelMemberships`.
 */
const PINNED_RANK = sql`case when ${channelMemberships.pinnedAt} is not null then 1 else 0 end`;
const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;
export const ROSTER_ORDER = [
  sql`${PINNED_RANK} desc`,
  sql`${RECENCY} desc`,
  desc(channels.id),
];

/**
 * Escouade (#505, spec 15 §2) : l'ordre de la liste des sujets d'un collègue IA, la récence seule.
 * Un sujet épinglé n'y passe pas devant : la liste dit ce qui s'est passé en dernier.
 */
const SUBJECT_ORDER = [sql`${RECENCY} desc`, desc(channels.id)];

/**
 * Escouade (#505) : une conversation de la personne avec ce collègue IA seul, celle d'une tâche
 * confiée comprise (la liste la marque). Un groupe a ce collègue IA aussi, avec d'autres : le compte
 * l'écarte.
 */
function subjectOf(agentId: string) {
  return sql`exists (select 1 from ${channelAgents} where ${channelAgents.channelId} = ${channels.id} and ${channelAgents.agentId} = ${agentId})
    and (select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`;
}

/** Escouade (#506) : une conversation de groupe, qui a plus d'un collègue IA. */
const IS_GROUP = EST_UN_GROUPE;

/**
 * Escouade (#506) : une conversation avec un seul collègue IA, celle d'une tâche confiée comprise.
 * Ses sujets, pour la ligne de ce collègue IA.
 */
const ALONE = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`;

/**
 * Escouade (#506, spec 15 §3) : une conversation dont le titre (le nom donné, sinon le résumé) ou les
 * premiers mots contiennent ce texte, sans casse ni accents (`searchPattern`).
 */
function titled(text: string) {
  const plain = searchedIn(text);
  return sql`(${plain(channels.title)} or ${plain(resumeLu)} or ${plain(channels.opening)})`;
}

/**
 * Escouade (#506, #790) : une colonne de texte contient-elle ce texte, sans casse ni accents.
 *
 * Le texte de la base est d'abord recomposé (NFC), comme la recherche (`folded`) : un titre collé
 * sous sa forme décomposée, « E » suivi de son accent, se lit « É », puis « E ». `normalize` et
 * `translate` ne dépendent pas de la langue de la base ; `ilike` n'en dépend plus que pour les
 * lettres hors de `ACCENTED`. Exporté pour le test, qui l'essaie sous la langue `C`.
 */
export function searchedIn(text: string) {
  const pattern = searchPattern(text);
  return (column: unknown) =>
    sql`translate(normalize(coalesce(${column}, ''), NFC), ${ACCENTED}, ${PLAIN}) ilike ${pattern} escape '\\'`;
}

/** The transaction `create` and `direct` share, as the driver hands it to a callback. */
type ChannelTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type ChannelStore = {
  /**
   * A new conversation. On `transaction` when one is given, so a record that names the conversation
   * (a task's, tasks/runner.ts) commits with it or not at all: the conversation is never visible
   * without the record that says what it is for.
   */
  create(
    actor: AgentActor,
    agentIds: string[],
    transaction?: ChannelTransaction,
    service?: string,
    /** Identifiant dérivé sur le serveur pour une reprise du premier message (#1074). */
    firstChannelId?: string,
  ): Promise<AgentChannel>;
  /**
   * The one conversation this person has with this Bot alone, made if they have not had one yet.
   *
   * FOUND BEFORE IT IS MADE, because the callers that want it are called more than once for the
   * same pair. A hop delivered to a Bot is retried when the delivery fails, and creating here would
   * leave a fresh empty conversation behind for every attempt: the person would open the roster to
   * five Knowledge channels, four of them empty, and no way to tell which one holds the answer.
   *
   * The one it finds is the one the person already talks to that Bot in, which is also where they
   * would look for the answer. Never a task's own conversation: that one holds one piece of work,
   * and is often the newest, so ordering alone would pick it.
   *
   * Escouade (#505, spec 15 §1) : celle-là est le sujet en cours, lu par la même fonction que
   * l'adresse du collègue IA (`currentSubject`). Une relance sans conversation arrive donc là où la
   * personne a écrit en dernier, jamais dans un sujet supprimé, et un sujet épinglé plus ancien ne
   * passe plus avant.
   */
  direct(actor: AgentActor, agentId: string): Promise<AgentChannel>;
  /**
   * Escouade (#505, spec 15 §1) : le sujet en cours de cette personne avec ce collègue IA, ou null.
   * La même fonction que `direct` lit (`currentSubject`, channels/sujet-en-cours.ts) ; ne crée rien.
   */
  currentSubject(actor: AgentActor, agentId: string): Promise<string | null>;
  /**
   * Escouade (#505) : la personne vient d'écrire dans cette conversation ou de la créer. Si c'est l'un
   * de ses sujets, il devient son sujet en cours. Rien pour un groupe, une tâche confiée ou une
   * conversation supprimée. Seules les routes d'un geste de la personne l'appellent.
   */
  markCurrentSubject(actor: AgentActor, channelId: string): Promise<boolean>;
  /**
   * Escouade (#781) : ce que désigne le pointeur de cette personne avec ce collègue IA, tel qu'il est
   * en base, ou null. Lu avant qu'un sujet créé pour y écrire le prenne (`subjectPointer`).
   */
  subjectPointer(actor: AgentActor, agentId: string): Promise<string | null>;
  /**
   * Escouade (#781) : un sujet créé pour y écrire, défait avant son premier envoi, rend le pointeur
   * qu'il avait pris, `previous`, s'il désigne encore un sujet de la personne, ou le vide
   * (`restoreCurrentSubject`). Seule la route d'une suppression `discardFailedStart` l'appelle.
   */
  restoreCurrentSubject(
    actor: AgentActor,
    discardedChannelId: string,
    previous: string | null,
  ): Promise<boolean>;
  get(actor: AgentActor, channelId: string): Promise<AgentChannel | null>;
  list(actor: AgentActor, query?: ChannelQuery): Promise<ChannelPage>;
  /**
   * Escouade (#506, spec 15 §3) : la barre de gauche, une ligne par collègue IA (`colleagueRows`,
   * channels/collegues.ts), lue en quelques lectures groupées, quel que soit le nombre de
   * conversations : un collègue IA dont le dernier sujet est au-delà des 50 premières a sa ligne.
   * `includeHidden` garde les collègues IA masqués sans non-lu, et `withoutSubject` ceux que la
   * personne peut utiliser sans sujet ni épingle, pour la recherche (#1421).
   */
  colleagues(
    actor: AgentActor,
    options?: { includeHidden?: boolean; withoutSubject?: boolean },
  ): Promise<ColleagueRow[]>;
  /**
   * Escouade (#506, question 6 de la spec 15) : épingler la ligne épingle le collègue IA (comme dans
   * `/bots`) ; la désépingler retire son épingle et celles de ses sujets. Throws AgentNotFoundError
   * pour épingler un collègue IA que la personne ne peut pas utiliser.
   *
   * Escouade (#790) : et pour désépingler un collègue IA qu'elle ne peut pas utiliser, ou qui n'existe
   * pas, quand rien de ce qui est à elle n'était épinglé : la réponse de `/bots`.
   */
  setColleaguePinned(
    actor: AgentActor,
    agentId: string,
    pinned: boolean,
    /**
     * Escouade (#549) : `bot.pinned` ou `bot.unpinned`, écrit dans la transaction du geste.
     * Escouade (#790) : seulement si le geste a changé quelque chose.
     */
    inscrire?: Inscription,
  ): Promise<void>;
  /** Pin or unpin the caller's own membership. Throws ChannelNotFoundError for a non-member. */
  setPinned(
    actor: AgentActor,
    channelId: string,
    pinned: boolean,
  ): Promise<void>;
  /** Stamp the caller's own membership as read now. Throws ChannelNotFoundError for a non-member. */
  markRead(actor: AgentActor, channelId: string): Promise<void>;
  /**
   * Name the conversation, or clear the name with null, for every member.
   *
   * Only the person who started it may: the earliest member, the same person a group calls its
   * creator. Throws ChannelNotFoundError for a non-member and ChannelNotOwnerError for any other
   * member. Resolves to what the conversation is called now, which is the summary again once a
   * name is cleared.
   */
  rename(
    actor: AgentActor,
    channelId: string,
    title: string | null,
  ): Promise<string | null>;
  /**
   * Hide the channel for every member. Soft: the row and the thread survive, every read filters.
   * Throws ChannelNotFoundError for a non-member and ChannelPackageOwnedError for a channel the
   * tenant package defines, which configuration owns rather than any member.
   */
  /**
   * True when this call deleted the channel; false when it was already deleted. A repeat is a
   * no-op, so it announces nothing and its route records nothing.
   */
  softDelete(
    actor: AgentActor,
    channelId: string,
    discardFailedStart?: boolean,
    /**
     * Escouade (#549) : `channel.deleted`, écrit dans la transaction de la suppression quand elle a
     * lieu ; un refus du registre la défait. Une répétition n'écrit rien.
     */
    inscrire?: Inscription,
  ): Promise<boolean>;
  recordActivity(
    actor: AgentActor,
    channelId: string,
    activity: ChannelActivity,
    source?: {
      id: string;
      /**
       * Escouade (#1859) : ce texte est déjà lu par tout le groupe. Sans lui, à plusieurs, l'aperçu et l'avis
       * portent une phrase neutre (`apercu.ts`).
       */
      partage?: true;
      /** Escouade (#2202) : le tour qui a dit ce texte. La page qui l'a lancé le reconnaît. */
      tour?: string;
      /** Enrich this source's preview at the same timestamp only while this text still matches. */
      enrichFrom?: string;
      /** File du serveur : le départ et l'activité sont validés ensemble (#1139). */
      startTurn?: {
        threadId: string;
        reserve: (tx: ChannelTransaction) => Promise<void>;
        checkAccess: (tx: ChannelTransaction) => Promise<void>;
      };
    },
  ): Promise<void>;
  /**
   * Tell a channel's members that a turn started or ended in it, by the thread it runs in.
   *
   * Keyed by thread because that is all a headless turn knows. A thread that maps to no channel —
   * the scratch thread a handoff answers in — resolves to nothing and signals nowhere, which is
   * the point of a scratch thread. Announced, never written: `busy` is a moment, not a fact about
   * the channel, and a missed one costs a dot until the next real event rather than any data.
   *
   * Escouade (#427) : sauf pour la file des messages, qui garde en base les tours en cours de ce fil,
   * chacun sous son nom, `turn` (`recordTurnState`). Un tour ne retire que le sien : nommer le tour
   * qui commence et celui qui finit du même nom, et deux tours différents de noms différents.
   */
  signalBusy(threadId: string, busy: boolean, turn: string): Promise<void>;
  /**
   * The same signal, from a person's own run, by the channel they are in.
   *
   * A browser knows exactly when its run starts and stops and which channel it is in, which the
   * server cannot see: the runtime does not tell this deployment when a person's turn begins. So
   * the browser reports it, and this checks the caller belongs to the channel before announcing —
   * the membership check `signalBusy` does not need, because that one is only ever called by the
   * server about work it started itself.
   */
  signalChannelBusy(
    actor: AgentActor,
    channelId: string,
    busy: boolean,
    /** Escouade (#427) : le tour de l'onglet, tel que la file le garde (`tabTurnKey`). */
    turn?: string,
  ): Promise<void>;
  /**
   * Tell a channel's members what it is waiting on now, without saying a turn started or ended.
   *
   * For the moments the queue moves and no turn does: a hop finished, released for another try, or
   * turned into a relay. Every busy signal carries the same list, so this is only for those.
   */
  signalWork(threadId: string): Promise<void>;
  /**
   * What each of these channels is waiting on, for this person: their own thread's hops and their
   * own routines. See `workIn` in working.ts.
   */
  workIn(
    actor: AgentActor,
    channels: readonly { id: string; threadId: string }[],
  ): Promise<Map<string, ChannelWork[]>>;
};

const PRIVATE_AGENT_CHANNEL_DESCRIPTION = "Private agent channel.";
const MAX_CHANNEL_NAME_CODE_POINTS = 120;
const MAX_ACTIVITY_GRAPHEMES = 200;

/**
 * Reduce a message to the one line a roster draws, as plain text. See `plainLine`: until a
 * conversation has a name this line stands in for one, so a Bot's Markdown must not reach it.
 */
function previewOf(text: string) {
  return plainLine(text, MAX_ACTIVITY_GRAPHEMES);
}

/**
 * What a person's message says, as the conversation's name until it has one. A routine's framed
 * instruction is its instruction, the same as the summary sweep reads it.
 */
export function openingOf(text: string) {
  return plainLine(readFiring(text) ?? text, MAX_TITLE_GRAPHEMES);
}

function channelName(names: string[]) {
  const joined = names.join(", ");
  const codePoints = Array.from(joined);
  if (codePoints.length <= MAX_CHANNEL_NAME_CODE_POINTS) return joined;
  return `${codePoints.slice(0, MAX_CHANNEL_NAME_CODE_POINTS - 1).join("")}…`;
}

/**
 * What a conversation is called: what its Bots are called now.
 *
 * A conversation's stored name is its Bots' names when it was made, and nothing wrote it again, so
 * a Bot renamed on its Setup page went on under its old name in the conversation header, the sidebar
 * and every list of conversations. Read here from the Bots instead, cut the way {@link channelName}
 * cuts. A group's Bots keep the order its stored name gives them, and one renamed since goes last.
 * A package's conversations are named by the package and keep that name.
 */
export const conversationName = sql<string>`case when ${channels.packageId} is null then coalesce((
  select case when char_length(named.joined) <= ${MAX_CHANNEL_NAME_CODE_POINTS}::int then named.joined
    else left(named.joined, ${MAX_CHANNEL_NAME_CODE_POINTS - 1}::int) || '…' end
  from (
    select string_agg(${agents.name}, ', ' order by
      nullif(strpos(', ' || ${channels.name} || ', ', ', ' || ${agents.name} || ', '), 0) nulls last,
      ${channelAgents.agentId}) as joined
    from ${channelAgents}
    inner join ${agents} on ${agents.id} = ${channelAgents.agentId}
    where ${channelAgents.channelId} = ${channels.id}
  ) named
  where named.joined is not null
), ${channels.name}) else ${channels.name} end`;

/**
 * Who started a conversation: its earliest member, ties broken by id. The order `summary.ts` reads
 * a thread in and a group names its creator by, so all three agree on one person.
 */
function starterOf(channelId: typeof channels.id) {
  return sql<
    string | null
  >`(select ${channelMemberships.userId} from ${channelMemberships} where ${channelMemberships.channelId} = ${channelId} order by ${channelMemberships.createdAt} asc, ${channelMemberships.userId} asc limit 1)`;
}

/**
 * What a conversation is called: the name the person who started it gave it, else the summary the
 * naming sweep wrote, else null. Every reader of a conversation's name reads it through this, so a
 * chosen name shows wherever the summary did.
 */
export const conversationCalled = sql<
  string | null
>`coalesce(${channels.title}, ${resumeLu})`;

/**
 * La suppression douce d'une conversation, sur une transaction que l'appelant tient : ce que fait
 * `softDelete`, dont c'est le corps. Rend `false` quand elle était déjà supprimée.
 *
 * Escouade (#909, septième lot) : la réinitialisation d'un collègue IA (`agents/lifecycle-reset.ts`)
 * supprime ainsi les conversations de la personne dans la transaction de ses autres effacements et
 * de sa trace (`bot.reset`) : la ligne ne compte que ce qui est supprimé avec elle. Ce qui suit la
 * validation (la purge des fils de sous-agent, `subthreads.ts`) revient à l'appelant.
 */
export async function supprimerUneConversation(
  transaction: ChannelTransaction,
  declaredServices: readonly string[],
  actor: AgentActor,
  channelId: string,
  discardFailedStart = false,
  inscrire?: Inscription,
): Promise<boolean> {
  const [row] = await transaction
    .select({
      packageId: channels.packageId,
      deletedAt: channels.deletedAt,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .where(eq(channels.id, channelId));
  // Not a member, or no such channel: the same answer either way.
  if (!row) throw new ChannelNotFoundError(channelId);
  // Package channels are configuration; the sync that wrote them owns them.
  if (row.packageId !== null) {
    throw new ChannelPackageOwnedError(channelId);
  }
  if (row.deletedAt !== null) return false;
  await requireWritableGroup(
    transaction,
    declaredServices,
    channelId,
    actor.id,
  );
  // The guard on deletedAt is what makes a repeat call a no-op rather than a new stamp.
  const stamped = await transaction
    .update(channels)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
    .returning({
      id: channels.id,
      lastMessageAt: channels.lastMessageAt,
    });
  /*
   * And the rest of the no-op: a repeat changed nothing, so nothing is announced. Without
   * this, every repeat told every member again, and the route wrote another
   * `channel.deleted` row to an append-only trail for a deletion that had not happened.
   */
  if (stamped.length === 0) return false;

  // A failed start can delete its newly created, still-empty conversation.
  // Release only that account's matching claim, never a used tour.
  if (discardFailedStart && stamped[0]?.lastMessageAt === null) {
    await transaction
      .update(users)
      .set({
        preferences: sql`${users.preferences} - 'starterTourChannelId'`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.id, actor.id),
          sql`${users.preferences}->>'starterTourChannelId' = ${channelId}`,
        ),
      );
  }

  // Read on this transaction, so the members told are the ones the channel had when it was
  // hidden. Soft leaves the membership rows in place, so this reads the same list a repeat
  // call would.
  const members = await transaction
    .select({ userId: channelMemberships.userId })
    .from(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));

  /*
   * Announced inside the transaction, so it is delivered on commit and a refused delete —
   * a channel the package owns, or one the caller is not in — announces nothing at all.
   *
   * Every member is told, because the deletion hides the channel for all of them: without
   * this, a second tab and a second replica keep rendering a row whose channel no longer
   * resolves until something else makes them refetch.
   */
  const event: ChannelActivityEvent = {
    channelId,
    memberIds: members.map((member) => member.userId),
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    deleted: true,
  };
  await transaction.execute(
    sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
  );
  await inscrire?.(transaction, undefined);
  return true;
}

/**
 * Escouade (#909, septième lot, revue de la PR 1702) : une conversation que la réinitialisation d'un
 * collègue IA supprime, sur sa transaction. Celle que la personne ne peut plus modifier (un ancien
 * groupe en lecture seule, `group.read_only`) reste, et n'est pas comptée : la refuser ferait échouer
 * toute la réinitialisation. Avant ce lot, la réinitialisation était faite, puis répondait une erreur
 * à cette conversation, et laissait les suivantes.
 */
export async function supprimerPourLaReinitialisation(
  transaction: ChannelTransaction,
  declaredServices: readonly string[],
  actor: AgentActor,
  channelId: string,
): Promise<boolean> {
  try {
    return await supprimerUneConversation(
      transaction,
      declaredServices,
      actor,
      channelId,
    );
  } catch (error) {
    if (error instanceof GroupRefusedError) return false;
    throw error;
  }
}

export function createChannelStore(
  database: Database,
  profileStore: AgentProfileStore,
  threadIdentity: ThreadIdentity,
  declaredServices: readonly string[] = [],
  ecart?: EcartDeLaPersonne,
): ChannelStore {
  /**
   * Making a channel, on a transaction the caller already holds.
   *
   * Extracted so `direct` can find-or-create inside ONE transaction. Two of those arriving together
   * for the same person and Bot each found nothing and each made a conversation, so that person had
   * two Knowledge channels holding two threads, with their answers split between them. Reproduced
   * against a real PostgreSQL: it needs no cluster, only two hops delivered at once, which is what a
   * Bot asking for several things in one turn produces.
   */
  const makeChannel = async (
    transaction: ChannelTransaction,
    actor: AgentActor,
    agentIds: string[],
    selectedService?: string,
    id = `channel_${crypto.randomUUID()}`,
  ): Promise<AgentChannel> => {
    // Validated on this transaction, not through `profileStore.get`: the read has to share
    // the connection this transaction already holds, and has to hold the profile so an agent
    // cannot be deleted between passing the check and being linked to the new channel.
    //
    // Locks are taken in agent-ID order. Two channels selecting the same pair of agents in
    // opposite orders would otherwise be able to deadlock against each other.
    const profilesById = new Map<string, AgentProfile>();
    for (const agentId of [...agentIds].sort()) {
      const profile = await profileStore.getWithin(transaction, actor, agentId);
      if (!profile) throw new AgentNotFoundError(agentId);
      profilesById.set(agentId, profile);
    }

    // Minted rather than a bare random id, so the thread says which deployment it belongs to
    // in a project that may hold more than one. See thread-identity.ts.
    const threadId = threadIdentity.mint();
    // Named from the caller's ordering, which is the order the channel presents its agents in.
    const name = channelName(
      agentIds.map((agentId) => {
        const profile = profilesById.get(agentId);
        if (!profile) throw new AgentNotFoundError(agentId);
        return profile.name;
      }),
    );

    const service =
      agentIds.length > 1
        ? await serviceForNewGroup(
            transaction,
            declaredServices,
            actor.id,
            selectedService,
          )
        : null;
    await transaction.insert(channels).values({
      id,
      service,
      name,
      description: PRIVATE_AGENT_CHANNEL_DESCRIPTION,
    });
    await transaction.insert(channelMemberships).values({
      channelId: id,
      userId: actor.id,
    });
    await transaction
      .insert(channelAgents)
      .values(agentIds.map((agentId) => ({ channelId: id, agentId })));
    await transaction.insert(channelThreads).values({
      userId: actor.id,
      channelId: id,
      threadId,
    });

    return { id, name, agentIds, threadId, active: true, lastMessageAt: null };
  };

  /**
   * Tell a channel's members what it is waiting on, and whether a turn just started or ended.
   *
   * No table write: busy is a moment, and the rows the work list is read from stay the source of
   * truth. Just the announcement, carrying the members the same way recordActivity does. The list
   * rides on every one of these so a client never merges a delta into what it holds: the newest
   * event is the whole answer, and the same answer a reload gets.
   *
   * THE LIST GOES ONLY TO THE PERSON WHOSE THREAD IT IS. Each member has a thread of their own in
   * a channel, and what that thread waits on names the Bots its owner asked. The other members
   * hear that a turn started or ended, as they always have, and nothing about whom it asked.
   *
   * `workAt` is the database's clock just before the list was read. Two announcements for one
   * channel can be read on two replicas and delivered in either order, so the browser keeps the
   * list with the latest `workAt` rather than the one that happened to arrive last.
   */
  const announceWork = async (
    channelId: string,
    thread: { threadId: string; userId: string } | null,
    busy?: boolean,
    transaction?: ChannelTransaction,
  ): Promise<void> => {
    const connection = transaction ?? database;
    const members = await connection
      .select({ userId: channelMemberships.userId })
      .from(channelMemberships)
      .where(eq(channelMemberships.channelId, channelId));
    if (members.length === 0) return;

    const notify = (event: ChannelActivityEvent) =>
      connection.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
    const base = {
      channelId,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      ...(busy === undefined ? {} : { busy }),
    };

    const owner =
      thread && members.some((member) => member.userId === thread.userId)
        ? thread
        : null;
    const others = members
      .map((member) => member.userId)
      .filter((userId) => userId !== owner?.userId);

    if (owner) {
      // Fixed-width UTC to the microsecond, so two stamps compare as strings.
      const [stamp] = await connection.execute<{ at: string }>(
        sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
      );
      const work =
        (
          await workIn(connection, [
            { id: channelId, threadId: owner.threadId, userId: owner.userId },
          ])
        ).get(channelId) ?? [];
      // #1264. Hors de la transaction du tour, une connexion ouverte
      // peut survivre au retrait. Seul un accès confirmé reçoit la liste.
      // L'état du tour et le signal sans contenu aux autres restent utiles.
      if (
        transaction ||
        (await ecart?.(owner.userId).catch(() => undefined)) === null
      ) {
        await notify({
          ...base,
          memberIds: [owner.userId],
          work: work.map(channelWorkDto),
          ...(stamp ? { workAt: stamp.at } : {}),
        });
      }
    }
    // A settle with no turn moving has nothing to tell anybody but the thread's owner.
    if (busy !== undefined && others.length > 0)
      await notify({ ...base, memberIds: others });
  };

  const store: ChannelStore = {
    create(actor, agentIds, transaction, service, firstChannelId) {
      if (transaction)
        return makeChannel(
          transaction,
          actor,
          agentIds,
          service,
          firstChannelId,
        );
      return database.transaction(
        async (transaction) =>
          makeChannel(transaction, actor, agentIds, service, firstChannelId),
        { isolationLevel: "read committed" },
      );
    },

    async direct(actor, agentId) {
      const found = await database.transaction(
        async (transaction) => {
          /*
           * ONE AT A TIME PER PERSON AND BOT, across every replica.
           *
           * Looking and then making is not find-or-create: two hops delivered at the same moment
           * each saw nothing and each made a conversation, and that person ended up with two
           * Knowledge channels holding two threads, with the answers split between them. A Bot
           * asking for several things in one turn produces exactly that, so it needs no cluster and
           * no unusual timing.
           *
           * An advisory lock rather than a unique constraint, because what has to be unique is not a
           * column: it is "this person's channel whose whole roster is this one Bot", which is a
           * count over another table. The lock is held for the transaction and taken on the pair, so
           * nothing else on the channel table waits behind it.
           */
          await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`channel:direct:${actor.id}:${agentId}`}))`,
          );
          /*
           * Escouade (#505) : le sujet en cours, par la seule fonction qui le calcule. Un canal de
           * cette personne qui n'a que ce collègue IA (un groupe l'a aussi, avec d'autres, et y
           * remettre la réponse la montrerait à un collègue IA que personne n'a sollicité), hors
           * tâches confiées et conversations supprimées : celui du pointeur, sinon le plus récent.
           */
          const existing = await currentSubject(transaction, actor.id, agentId);

          return existing ?? (await makeChannel(transaction, actor, [agentId]));
        },
        { isolationLevel: "read committed" },
      );

      if (typeof found !== "string") return found;
      const channel = await store.get(actor, found);
      // Null only if it was deleted between the two reads, which is a reason to make a new one
      // rather than to fail: the caller asked for a conversation, not for that row.
      return channel ?? store.create(actor, [agentId]);
    },

    async get(actor, channelId) {
      const rows = await database
        .select({
          id: channels.id,
          name: conversationName,
          agentId: channelAgents.agentId,
          threadId: channelThreads.threadId,
          lastMessageAt: channels.lastMessageAt,
          deletedAt: agentProfiles.deletedAt,
          // Escouade (#505) : le titre du sujet pour l'en-tête, et s'il est celui d'une tâche confiée.
          called: conversationCalled,
          opening: channels.opening,
          lastMessage: apercuLu,
          task: sql<boolean>`exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(
          channelThreads,
          and(
            eq(channelThreads.channelId, channels.id),
            eq(channelThreads.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .innerJoin(
          agentProfiles,
          eq(agentProfiles.agentId, channelAgents.agentId),
        )
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .orderBy(asc(channelAgents.agentId));

      const first = rows[0];
      if (!first) return null;

      return {
        id: first.id,
        name: first.name,
        agentIds: rows.map((row) => row.agentId),
        threadId: first.threadId,
        active: rows.every((row) => row.deletedAt === null),
        lastMessageAt: first.lastMessageAt,
        title: first.called?.trim() || untitledLine(first) || null,
        task: first.task,
      };
    },

    currentSubject: (actor, agentId) =>
      currentSubject(database, actor.id, agentId),

    markCurrentSubject: (actor, channelId) =>
      markCurrentSubject(database, actor.id, channelId),

    subjectPointer: (actor, agentId) =>
      subjectPointer(database, actor.id, agentId),

    restoreCurrentSubject: (actor, discardedChannelId, previous) =>
      restoreCurrentSubject(database, actor.id, discardedChannelId, previous),

    async colleagues(
      actor,
      { includeHidden = false, withoutSubject = false } = {},
    ) {
      /*
       * Escouade (#506, spec 15 §3) : toutes les conversations de la personne avec un collègue IA
       * seul, une ligne chacune, sans page : une ligne de la barre réunit tous ses sujets, et un
       * collègue IA dont le dernier sujet est au-delà des 50 premières conversations doit l'avoir.
       * Ni titre ni texte ici, pour que mille conversations restent une lecture légère : seul le
       * titre des sujets en cours se lit, plus bas.
       */
      const aloneRead = database
        .select({
          id: channels.id,
          agentId: channelAgents.agentId,
          threadId: channelThreads.threadId,
          lastMessageAt: channels.lastMessageAt,
          createdAt: channels.createdAt,
          // Un message d'un collègue IA que la personne n'a pas eu à l'écran : `hasUnseenActivity`.
          unseen: sql<boolean>`(${channels.lastMessageAgentId} is not null and ${channels.lastMessageAt} is not null and (${channelMemberships.lastReadAt} is null or ${channels.lastMessageAt} > ${channelMemberships.lastReadAt}))`,
          pinned: sql<boolean>`${channelMemberships.pinnedAt} is not null`,
          turnRunning: travailleEnBase,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(
          channelThreads,
          and(
            eq(channelThreads.channelId, channels.id),
            eq(channelThreads.userId, actor.id),
          ),
        )
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .where(and(isNull(channels.deletedAt), ALONE));
      // Les validations qui attendent la personne : quel collègue IA, dans quel fil.
      const pendingRead = database
        .select({
          botId: sql<string>`${approvalRequests.action}->>'botId'`,
          threadId: sql<string>`${approvalRequests.action}->>'threadId'`,
        })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, actor.id),
            eq(approvalRequests.status, "pending"),
          ),
        );
      const [alone, shown, hidden, current, pending] = await Promise.all([
        aloneRead,
        profileStore.list(actor),
        profileStore.list(actor, true),
        // La règle unique du sujet en cours, pour tous ses collègues IA d'un coup.
        currentSubjects(database, actor.id),
        pendingRead,
      ]);

      const profiles = new Map<string, ColleagueProfile>();
      for (const profile of [...shown, ...hidden])
        profiles.set(profile.id, {
          name: profile.name,
          active: true,
          pinned: profile.pinned,
          hidden: profile.hidden,
          assigned: profile.assignedToMe === true,
          // Escouade (#1448) : la recherche le trouve aussi par son rôle.
          role: roleText(profile.title, profile.roleDescription),
        });
      /*
       * Un collègue IA supprimé, ou que la personne ne peut plus utiliser : ses sujets restent, en
       * lecture, et sa ligne avec eux. Son nom et ce qu'elle en a dit dans `/bots` se lisent à part.
       */
      const gone = [...new Set(alone.map((row) => row.agentId))].filter(
        (agentId) => !profiles.has(agentId),
      );
      const [goneRows, titleRows, work] = await Promise.all([
        gone.length === 0
          ? []
          : database
              .select({
                agentId: agents.id,
                name: agents.name,
                pinnedAt: agentPreferences.pinnedAt,
                hiddenAt: agentPreferences.hiddenAt,
              })
              .from(agents)
              .leftJoin(
                agentPreferences,
                and(
                  eq(agentPreferences.agentId, agents.id),
                  eq(agentPreferences.userId, actor.id),
                ),
              )
              .where(inArray(agents.id, gone)),
        current.size === 0
          ? []
          : database
              .select({
                id: channels.id,
                called: conversationCalled,
                opening: channels.opening,
                lastMessage: apercuLu,
              })
              .from(channels)
              .where(inArray(channels.id, [...current.values()])),
        workIn(
          database,
          alone.map((row) => ({
            id: row.id,
            threadId: row.threadId,
            userId: actor.id,
          })),
        ),
      ]);
      for (const row of goneRows)
        profiles.set(row.agentId, {
          name: row.name,
          active: false,
          pinned: row.pinnedAt !== null,
          hidden: row.hiddenAt !== null,
          assigned: false,
        });
      // Le titre du sujet en cours, comme l'en-tête de la conversation l'écrit (`get`).
      const titles = new Map(
        titleRows.map((row) => [
          row.id,
          row.called?.trim() || untitledLine(row) || null,
        ]),
      );

      const conversations: AloneConversation[] = alone.map((row) => ({
        id: row.id,
        agentId: row.agentId,
        threadId: row.threadId,
        recency: row.lastMessageAt ?? row.createdAt,
        lastMessageAt: row.lastMessageAt,
        unseen: row.unseen,
        pinned: row.pinned,
        turnRunning: row.turnRunning,
      }));
      return colleagueRows(
        {
          conversations,
          profiles,
          current: new Map(
            [...current].map(([agentId, channelId]) => [
              agentId,
              { channelId, title: titles.get(channelId) ?? null },
            ]),
          ),
          // `workIn` ne rend que les conversations qui attendent quelque chose.
          withWork: new Set(work.keys()),
          pending,
        },
        { includeHidden, withoutSubject },
      );
    },

    async setColleaguePinned(actor, agentId, pinned, inscrire) {
      /*
       * Épingler : le collègue IA, comme dans `/bots`, s'il est là et que la personne peut l'utiliser.
       * Escouade (#790) : déjà épinglé, rien ne change, ni l'heure de son épingle ni le registre, qui
       * garde les gestes, pas les essais (`recordDeleted`).
       */
      if (pinned)
        return database.transaction(async (transaction) => {
          if (!(await profileStore.getWithin(transaction, actor, agentId)))
            throw new AgentNotFoundError(agentId);
          const changed = await transaction
            .insert(agentPreferences)
            .values({ userId: actor.id, agentId, pinnedAt: new Date() })
            .onConflictDoUpdate({
              target: [agentPreferences.userId, agentPreferences.agentId],
              set: { pinnedAt: new Date() },
              setWhere: isNull(agentPreferences.pinnedAt),
            })
            .returning({ agentId: agentPreferences.agentId });
          if (changed.length > 0) await inscrire?.(transaction, undefined);
        });
      /*
       * Désépingler : son épingle et celles de ses sujets (question 6), même pour un collègue IA
       * supprimé, dont les sujets restent. Chaque sujet désépinglé s'annonce à la personne seule,
       * comme `setPinned`, pour que ses autres onglets le sachent.
       */
      await database.transaction(
        async (transaction) => {
          const preference = await transaction
            .update(agentPreferences)
            .set({ pinnedAt: null })
            .where(
              and(
                eq(agentPreferences.userId, actor.id),
                eq(agentPreferences.agentId, agentId),
                isNotNull(agentPreferences.pinnedAt),
              ),
            )
            .returning({ agentId: agentPreferences.agentId });
          const unpinned = await transaction
            .update(channelMemberships)
            .set({ pinnedAt: null })
            .where(
              and(
                eq(channelMemberships.userId, actor.id),
                isNotNull(channelMemberships.pinnedAt),
                sql`exists (select 1 from ${channelAgents} where ${channelAgents.channelId} = ${channelMemberships.channelId} and ${channelAgents.agentId} = ${agentId})`,
                sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channelMemberships.channelId}) = 1`,
              ),
            )
            .returning({ channelId: channelMemberships.channelId });
          /*
           * Escouade (#790) : rien de ce qui est à elle n'était épinglé, rien à inscrire. Et comme
           * dans `/bots`, un collègue IA qu'elle ne peut pas utiliser, ou qui n'existe pas, est
           * introuvable. Un collègue IA supprimé dont un sujet était épinglé est passé plus haut.
           */
          if (preference.length === 0 && unpinned.length === 0) {
            if (!(await profileStore.getWithin(transaction, actor, agentId)))
              throw new AgentNotFoundError(agentId);
            return;
          }
          for (const { channelId } of unpinned) {
            const event: ChannelActivityEvent = {
              channelId,
              memberIds: [actor.id],
              lastMessage: null,
              lastMessageAt: null,
              lastMessageAgentId: null,
              pinned: false,
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }
          await inscrire?.(transaction, undefined);
        },
        { isolationLevel: "read committed" },
      );
    },

    async list(actor, query = {}) {
      const limit = Math.min(
        Math.max(query.limit ?? DEFAULT_CHANNEL_PAGE, 1),
        MAX_CHANNEL_PAGE,
      );
      const cursor = decodeChannelCursor(query.cursor);
      /*
       * Escouade (#505, spec 15 §2) : la liste des sujets d'un collègue IA se lit par récence seule.
       * Son curseur garde la forme de celui de la barre, l'épingle toujours fausse et ignorée.
       */
      const subjectsOf = query.subjectsOf;
      // Escouade (#506) : la recherche aussi, de la plus récente à la plus ancienne.
      const search = query.search?.trim() || undefined;
      const byRecency = subjectsOf !== undefined || search !== undefined;
      const order = byRecency ? SUBJECT_ORDER : ROSTER_ORDER;
      const after = cursor
        ? byRecency
          ? sql`(${RECENCY}, ${channels.id}) < (${cursor.recency}::timestamptz, ${cursor.id})`
          : // One row comparison over the whole sort key, which only reads as "everything after the
            // cursor" because every part of that key descends. See ROSTER_ORDER.
            sql`(${PINNED_RANK}, ${RECENCY}, ${channels.id}) < (${cursor.pinned ? 1 : 0}::int, ${cursor.recency}::timestamptz, ${cursor.id})`
        : undefined;

      /*
       * The page of channels is chosen first, and the agents are joined to that page.
       *
       * The row set below is one row per channel-agent pair, so a limit on rows would cut a channel
       * in half: its second Bot would arrive on the next page as a separate entry with the same id.
       * Limiting the channels and then joining keeps a channel whole whatever it holds.
       */
      const page = await database
        .select({
          id: channels.id,
          /*
           * To the microsecond, as text, for the cursor only: the audit reader's fix, for the same
           * fault. The column keeps microseconds and a `Date` keeps milliseconds, so a cursor made
           * from a `Date` named a moment just before its own row, and any channel later in that
           * millisecond compared as newer than the cursor and was on no page at all.
           */
          recency: sql<string>`to_char(${RECENCY} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          pinned: sql<boolean>`${channelMemberships.pinnedAt} is not null`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .where(
          and(
            isNull(channels.deletedAt),
            after,
            subjectsOf ? subjectOf(subjectsOf) : undefined,
            query.kind === "group" ? IS_GROUP : undefined,
            search ? titled(search) : undefined,
          ),
        )
        .orderBy(...order)
        // One more than asked for, so "is there another page" needs no second count query.
        .limit(limit + 1);

      const wanted = page.slice(0, limit);
      const last = wanted.at(-1);
      const nextCursor =
        page.length > limit && last
          ? encodeChannelCursor({
              pinned: byRecency ? false : last.pinned,
              recency: last.recency,
              id: last.id,
            })
          : null;

      if (wanted.length === 0) return { channels: [], nextCursor: null };

      const rows = await database
        .select({
          id: channels.id,
          name: conversationName,
          agentId: channelAgents.agentId,
          threadId: channelThreads.threadId,
          deletedAt: agentProfiles.deletedAt,
          channelSummary: conversationCalled,
          service: channels.service,
          groups: users.groups,
          opening: channels.opening,
          lastMessage: apercuLu,
          lastMessageAt: channels.lastMessageAt,
          lastMessageAgentId: channels.lastMessageAgentId,
          createdAt: channels.createdAt,
          pinnedAt: channelMemberships.pinnedAt,
          lastReadAt: channelMemberships.lastReadAt,
          canRename: sql<boolean>`${starterOf(channels.id)} = ${actor.id}`,
          task: sql<boolean>`exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
        })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .innerJoin(
          channelThreads,
          and(
            eq(channelThreads.channelId, channels.id),
            eq(channelThreads.userId, actor.id),
          ),
        )
        .innerJoin(users, eq(users.id, channelMemberships.userId))
        .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
        .innerJoin(
          agentProfiles,
          eq(agentProfiles.agentId, channelAgents.agentId),
        )
        .where(
          and(
            inArray(
              channels.id,
              wanted.map((row) => row.id),
            ),
            // Repeated, not inherited from the query that chose the page: these are two statements
            // on two snapshots, so a delete that commits between them would otherwise hand back a
            // channel this person can no longer see.
            isNull(channels.deletedAt),
          ),
        )
        // The same order the page was chosen in, since the rows below are read in order.
        .orderBy(...order, asc(channelAgents.agentId));

      // One row per channel-agent pair; the ordering above keeps each channel's rows together and
      // its agents in the same lexicographic order `get` returns.
      const summaries = new Map<string, ChannelSummary>();
      const unclassified = new Set<string>();
      for (const row of rows) {
        const summary = summaries.get(row.id);
        if (summary) {
          summary.agentIds.push(row.agentId);
          summary.active &&= row.deletedAt === null;
          continue;
        }
        const readOnly =
          declaredServices.length > 0 &&
          row.service !== null &&
          !(
            declaredServices.includes(row.service) &&
            row.groups.includes(row.service)
          );
        if (declaredServices.length && row.service === null)
          unclassified.add(row.id);
        summaries.set(row.id, {
          id: row.id,
          name: row.name,
          agentIds: [row.agentId],
          threadId: row.threadId,
          active: row.deletedAt === null,
          summary: row.channelSummary,
          opening: row.opening,
          lastMessage: row.lastMessage,
          lastMessageAt: row.lastMessageAt,
          lastMessageAgentId: row.lastMessageAgentId,
          createdAt: row.createdAt,
          pinned: row.pinnedAt !== null,
          lastReadAt: row.lastReadAt,
          canRename: row.canRename && !readOnly,
          ...(readOnly ? { readOnly } : {}),
          task: row.task,
        });
      }
      // Une ancienne réplique peut créer un groupe après le classement initial.
      for (const id of unclassified) {
        const summary = summaries.get(id);
        if (!summary || summary.agentIds.length < 2) continue;
        const scope = await database.transaction((tx) =>
          groupServiceScope(tx, declaredServices, id, actor.id),
        );
        summary.readOnly = scope.readOnly;
        summary.canRename &&= !scope.readOnly;
      }
      return { channels: [...summaries.values()], nextCursor };
    },

    async setPinned(actor, channelId, pinned) {
      await database.transaction(
        async (transaction) => {
          const updated = await transaction
            .update(channelMemberships)
            .set({ pinnedAt: pinned ? new Date() : null })
            .where(
              and(
                eq(channelMemberships.channelId, channelId),
                eq(channelMemberships.userId, actor.id),
                // A deleted channel is not there to pin. Without this, pinning one succeeds and
                // announces, and the announcement sends this person's tabs to refetch a roster that
                // cannot show the row. `get` and `list` filter the same way.
                exists(
                  transaction
                    .select({ one: sql`1` })
                    .from(channels)
                    .where(
                      and(
                        eq(channels.id, channelId),
                        isNull(channels.deletedAt),
                      ),
                    ),
                ),
              ),
            )
            .returning({ channelId: channelMemberships.channelId });
          // Not a member, no such channel, or a deleted one: the same answer every way, matching
          // recordActivity and `get`.
          if (updated.length === 0) throw new ChannelNotFoundError(channelId);

          /*
           * Announced to this member alone.
           *
           * A pin is a fact about one membership row, so `memberIds` holds the person who made it
           * and nobody else. The hub delivers by that list, which is what carries the pin across
           * this person's own tabs and replicas without putting it on anybody else's roster.
           */
          const event: ChannelActivityEvent = {
            channelId,
            memberIds: [actor.id],
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            pinned,
          };
          await transaction.execute(
            sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
          );
        },
        { isolationLevel: "read committed" },
      );
    },

    async markRead(actor, channelId) {
      const updated = await database
        .update(channelMemberships)
        .set({
          /*
           * The later of this clock and the channel's own last-message stamp. last_message_at is
           * written from the reporting browser's clock and is not bounded; a marker stamped
           * plainly "now" by a server running behind it would leave the row reading as unseen for
           * every member, re-lighting the dot on each refetch until wall clock catches up.
           */
          lastReadAt: sql`greatest(now(), coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${channelMemberships.channelId}), now()))`,
        })
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
            // A deleted channel is not there to read. The same guard `setPinned` carries, for the
            // same reason: the row is gone from every roster, so nothing about it is markable.
            exists(
              database
                .select({ one: sql`1` })
                .from(channels)
                .where(
                  and(eq(channels.id, channelId), isNull(channels.deletedAt)),
                ),
            ),
          ),
        )
        .returning({ channelId: channelMemberships.channelId });
      // Not a member, or no such channel: the same answer either way, matching setPinned.
      if (updated.length === 0) throw new ChannelNotFoundError(channelId);
    },

    async rename(actor, channelId, title) {
      return await database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({ starter: starterOf(channels.id) })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
          // Not a member, no such channel, or a deleted one: the same answer every way.
          if (!row) throw new ChannelNotFoundError(channelId);
          if (row.starter !== actor.id)
            throw new ChannelNotOwnerError(channelId);

          await requireWritableGroup(
            transaction,
            declaredServices,
            channelId,
            actor.id,
          );
          const [renamed] = await transaction
            .update(channels)
            .set({ title, updatedAt: new Date() })
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
            .returning({
              name: conversationCalled,
            });
          if (!renamed) throw new ChannelNotFoundError(channelId);

          const members = await transaction
            .select({ userId: channelMemberships.userId })
            .from(channelMemberships)
            .where(eq(channelMemberships.channelId, channelId));
          // Escouade (#1859) : sans nom donné, `name` est le titre du modèle, lu avant ces membres.
          const name = title ?? (members.length > 1 ? null : renamed.name);

          // Every member, on commit, like a summary: the name is the conversation's, not one person's.
          const event: ChannelActivityEvent = {
            channelId,
            memberIds: members.map((member) => member.userId),
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            summary: name,
          };
          await transaction.execute(
            sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
          );
          return name;
        },
        { isolationLevel: "read committed" },
      );
    },

    async softDelete(actor, channelId, discardFailedStart = false, inscrire) {
      return await database.transaction(
        (transaction) =>
          supprimerUneConversation(
            transaction,
            declaredServices,
            actor,
            channelId,
            discardFailedStart,
            inscrire,
          ),
        { isolationLevel: "read committed" },
      );
    },

    recordActivity(actor, channelId, activity, source) {
      return database.transaction(
        async (transaction) => {
          // Comme la suppression et les contrôles de service, verrouiller le
          // canal avant le membre. Puis la file verrouillera le fil et la prise.
          // Escouade (#1859) : toujours, pour que les membres lus plus bas soient ceux de l'avis. Un
          // départ prend le même verrou (`group.ts`, `removeMember`).
          await transaction
            .select({ id: channels.id })
            .from(channels)
            .where(eq(channels.id, channelId))
            .for("no key update");
          const check = transaction
            .select({ channelId: channelMemberships.channelId })
            .from(channelMemberships)
            // Joined rather than checked on the membership alone, so a deleted channel is refused
            // too. `get` and `list` filter on `deleted_at`, so without this a client holding a stale
            // roster row can bump `last_message` on a channel nobody can see and announce it to
            // every member, each of whom refetches their roster for an invisible row.
            .innerJoin(
              channels,
              and(
                eq(channels.id, channelMemberships.channelId),
                isNull(channels.deletedAt),
              ),
            )
            .where(
              and(
                eq(channelMemberships.channelId, channelId),
                eq(channelMemberships.userId, actor.id),
              ),
            );
          const [membership] = await (source?.startTurn
            ? check.for("share", { of: channelMemberships })
            : check);
          // Not a member, no such channel, or a deleted one: the same answer every way, so belonging
          // to a channel is not something an outsider can probe for.
          if (!membership) throw new ChannelNotFoundError(channelId);
          await requireWritableGroup(
            transaction,
            declaredServices,
            channelId,
            actor.id,
          );

          if (activity.agentId !== null) {
            const [linked] = await transaction
              .select({ agentId: channelAgents.agentId })
              .from(channelAgents)
              .where(
                and(
                  eq(channelAgents.channelId, channelId),
                  eq(channelAgents.agentId, activity.agentId),
                ),
              );
            if (!linked) throw new AgentNotFoundError(activity.agentId);
          }

          if (source?.startTurn) {
            const { threadId, reserve } = source.startTurn;
            await reserve(transaction);
            await announceWork(
              channelId,
              { threadId, userId: actor.id },
              true,
              transaction,
            );
          }

          // A person's message and the agent's reply are reported separately, so they can arrive out
          // of order. Only move forwards, except to enrich the same source's placeholder.
          // The source, timestamp and text comparison is atomic across server replicas.
          // Escouade (#1859) : seul un texte déjà partagé avec le groupe est écrit, sauf quand la
          // personne est la seule à lire la conversation (`apercu.ts`).
          const members = await transaction
            .select({ userId: channelMemberships.userId })
            .from(channelMemberships)
            .where(eq(channelMemberships.channelId, channelId));
          const lisible =
            source?.partage === true ||
            members.every(({ userId }) => userId === actor.id);
          const text = lisible ? activity.text : APERCU_NON_PARTAGE;
          const sourceId = source && sourceEcrite(source);
          const lastMessage = previewOf(text);
          const applied = await transaction
            .update(channels)
            .set({
              lastMessage,
              lastMessageSourceId: sourceId ?? null,
              lastMessageAt: activity.at,
              lastMessageAgentId: activity.agentId,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(channels.id, channelId),
                or(
                  isNull(channels.lastMessageAt),
                  lt(channels.lastMessageAt, activity.at),
                  source?.enrichFrom !== undefined
                    ? and(
                        eq(channels.lastMessageAt, activity.at),
                        eq(channels.lastMessageSourceId, sourceId ?? ""),
                        eq(channels.lastMessage, previewOf(source.enrichFrom)),
                        ne(channels.lastMessage, lastMessage),
                        activity.agentId === null
                          ? isNull(channels.lastMessageAgentId)
                          : eq(channels.lastMessageAgentId, activity.agentId),
                      )
                    : undefined,
                ),
              ),
            )
            .returning({ id: channels.id });

          /*
           * A person's first words are what the conversation is called until it is named.
           *
           * Written whether or not the line above moved: a person's message reported after the Bot's
           * reply is stale as the last message and is still the first thing they said. Only while
           * there is none, so the first to arrive keeps it.
           */
          const opening =
            activity.agentId === null && lisible ? openingOf(text) : "";
          const opened =
            opening.length > 0 &&
            (
              await transaction
                .update(channels)
                .set({ opening })
                .where(
                  and(
                    eq(channels.id, channelId),
                    isNull(channels.opening),
                    // Escouade (#1859) : dans un groupe, même seule, les premiers mots publiés : une
                    // autre personne peut arriver ensuite et lire ce titre.
                    source?.partage ? undefined : sql`not ${EST_UN_GROUPE}`,
                  ),
                )
                .returning({ id: channels.id })
            ).length > 0;

          // Nothing changed, so there is nothing to announce: a stale report is not news.
          if (applied.length === 0 && !opened)
            return source?.startTurn?.checkAccess(transaction);

          const memberIds = members.map((member) => member.userId);

          // Announced inside the transaction, so it is delivered on commit and a write that rolls
          // back is never announced. The payload carries the members because the writer has already
          // resolved them; NOTIFY caps at 8000 bytes, which a 200-character preview and a first line
          // no longer than it leave room in.
          if (applied.length > 0) {
            const event: ChannelActivityEvent = {
              channelId,
              memberIds,
              lastMessage,
              lastMessageAt: activity.at.toISOString(),
              lastMessageAgentId: activity.agentId,
              ...(activity.agentId !== null
                ? {
                    firstLine: firstPlainLine(text, MAX_ACTIVITY_GRAPHEMES),
                    ...(source?.tour ? { tour: source.tour } : {}),
                  }
                : {}),
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }
          // On its own event, like a summary: it patches one field, and a stale message must not
          // carry its preview onto the row.
          if (opened) {
            const event: ChannelActivityEvent = {
              channelId,
              memberIds,
              lastMessage: null,
              lastMessageAt: null,
              lastMessageAgentId: null,
              opening,
            };
            await transaction.execute(
              sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
            );
          }
          // #1144 : la dernière lecture voit aussi un retrait intervenu
          // après la réservation. Un refus annule tout, NOTIFY compris.
          return source?.startTurn?.checkAccess(transaction);
        },
        { isolationLevel: "read committed" },
      );
    },

    async signalBusy(threadId, busy, turn) {
      // The channel this thread is shown in, if any. A scratch thread maps to nothing, so a hop
      // running there signals nowhere and the branch below returns without announcing.
      const [mapped] = await database
        .select({
          channelId: channelThreads.channelId,
          userId: channelThreads.userId,
        })
        .from(channelThreads)
        .where(eq(channelThreads.threadId, threadId))
        .limit(1);
      if (!mapped) return;
      // Escouade (#427) : la file des messages en attente lit cet état pour attendre la fin du tour.
      await recordTurnState(database, threadId, busy, turn);
      await announceWork(
        mapped.channelId,
        { threadId, userId: mapped.userId },
        busy,
      );
    },

    async signalWork(threadId) {
      const [mapped] = await database
        .select({
          channelId: channelThreads.channelId,
          userId: channelThreads.userId,
        })
        .from(channelThreads)
        .where(eq(channelThreads.threadId, threadId))
        .limit(1);
      if (!mapped) return;
      await announceWork(mapped.channelId, { threadId, userId: mapped.userId });
    },

    async signalChannelBusy(
      actor,
      channelId,
      busy,
      turn = tabTurnKey(undefined),
    ) {
      await database.transaction(async (tx) => {
        const [membership] = await tx
          .select({
            userId: channelMemberships.userId,
            threadId: channelThreads.threadId,
          })
          .from(channelMemberships)
          .innerJoin(
            channels,
            and(
              eq(channels.id, channelMemberships.channelId),
              isNull(channels.deletedAt),
            ),
          )
          // The caller's own thread for the channel, which is the one their hops are offered from.
          .leftJoin(
            channelThreads,
            and(
              eq(channelThreads.channelId, channelMemberships.channelId),
              eq(channelThreads.userId, channelMemberships.userId),
            ),
          )
          .where(
            and(
              eq(channelMemberships.channelId, channelId),
              eq(channelMemberships.userId, actor.id),
            ),
          )
          .limit(1);
        // Not a member, no such channel, or a deleted one: the same refusal every way, so belonging
        // to a channel is not something an outsider can probe for.
        if (!membership) throw new ChannelNotFoundError(channelId);

        await requireWritableGroup(tx, declaredServices, channelId, actor.id);
        // Escouade (#427) : le tour de l'onglet aussi, pour que la file attende sa fin. Pour une
        // fenêtre courte, que le battement de l'onglet repousse : un onglet fermé en plein tour ne
        // dit jamais « a fini ».
        if (membership.threadId)
          await recordTurnState(
            tx,
            membership.threadId,
            busy,
            turn,
            TAB_TURN_WINDOW_MS,
          );
        await announceWork(
          channelId,
          membership.threadId
            ? { threadId: membership.threadId, userId: membership.userId }
            : null,
          busy,
          tx,
        );
      });
    },

    workIn: (actor, list) =>
      workIn(
        database,
        list.map((channel) => ({ ...channel, userId: actor.id })),
      ),
  };
  return store;
}

export class ChannelNotFoundError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was not found.`);
    this.name = "ChannelNotFoundError";
  }
}

/** A member asked to rename a conversation somebody else started. */
export class ChannelNotOwnerError extends Error {
  constructor(id: string) {
    super(`Channel ${id} was started by somebody else.`);
    this.name = "ChannelNotOwnerError";
  }
}

export class ChannelPackageOwnedError extends Error {
  constructor(id: string) {
    super(`Channel ${id} is defined by the deployment package.`);
    this.name = "ChannelPackageOwnedError";
  }
}

type ChannelInputParseResult =
  | { ok: true; value: { agentIds: string[]; service?: string } }
  | { ok: false; error: string };

type ChannelInputObject = { agentIds?: unknown; service?: unknown };

/** How long a name a person gives a conversation may be: the same cap the naming sweep keeps to. */
export const MAX_CHOSEN_TITLE_GRAPHEMES = MAX_TITLE_GRAPHEMES;

/**
 * A rename's body: `{ title }`, one line. Blank or null clears the name, so the conversation goes
 * back to the summary it was given.
 */
export function parseTitleInput(
  input: unknown,
):
  | { ok: true; title: string | null }
  | { ok: false; error: string; tooLong?: true } {
  if (!isChannelInputObject(input) || !("title" in input)) {
    return { ok: false, error: "Send the new name as title." };
  }
  const { title } = input as { title: unknown };
  if (title === null) return { ok: true, title: null };
  if (typeof title !== "string") {
    return { ok: false, error: "The name must be text." };
  }
  // The roster draws one line, so a pasted newline or tab becomes a space here rather than there.
  const line = oneLine(title, Number.MAX_SAFE_INTEGER);
  if (!line) return { ok: true, title: null };
  if (
    Array.from(new Intl.Segmenter().segment(line)).length >
    MAX_CHOSEN_TITLE_GRAPHEMES
  ) {
    return {
      ok: false,
      error: `Keep the name to ${MAX_CHOSEN_TITLE_GRAPHEMES} characters or fewer.`,
      tooLong: true,
    };
  }
  return { ok: true, title: line };
}

export function parseChannelInput(input: unknown): ChannelInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Channel input must be a JSON object." };
  }

  if (!Array.isArray(input.agentIds) || input.agentIds.length === 0) {
    return { ok: false, error: "Agent IDs must be a non-empty array." };
  }

  const agentIds: string[] = [];
  for (const agentId of input.agentIds) {
    if (typeof agentId !== "string" || agentId.trim().length === 0) {
      return { ok: false, error: "Agent IDs must be non-empty strings." };
    }
    agentIds.push(agentId.trim());
  }

  if (new Set(agentIds).size !== agentIds.length) {
    return { ok: false, error: "Agent IDs must be unique." };
  }

  if (input.service !== undefined && typeof input.service !== "string")
    return { ok: false, error: "Indiquez le nom du service." };
  return {
    ok: true,
    value: {
      agentIds: agentIds.sort(),
      ...(input.service !== undefined ? { service: input.service } : {}),
    },
  };
}

function isChannelInputObject(input: unknown): input is ChannelInputObject {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

type ActivityInputParseResult =
  | { ok: true; value: ChannelActivity }
  | { ok: false; error: string };

/**
 * Parse a reported message.
 *
 * `at` comes from the client that saw the message, because only it knows when the message arrived,
 * and it may say when, but not later than now. The store compares it against what is stored and
 * only ever moves forwards, and that guard is shared with every other clock in the deployment:
 * the routine runner's, a relayed handoff answer's, every other member's browser. A browser whose
 * clock ran seven minutes ahead used to stamp the row seven minutes into the future, and it was
 * not that report that got lost — every correct one for the next seven minutes was, silently: a
 * routine's reply landed in the thread and never on the roster. Clamped rather than refused,
 * because clocks are a little ahead all the time and a report a second early is still the report.
 * A stamp in the past is kept as it is, so a person's message and the reply, reported separately
 * by the same clock, still land in the order that clock saw them.
 */
export function parseActivityInput(
  input: unknown,
  /** The server's own clock, injectable so a test can be about a specific gap. */
  now: Date = new Date(),
): ActivityInputParseResult {
  if (!isChannelInputObject(input)) {
    return { ok: false, error: "Activity must be a JSON object." };
  }
  const object = input as { text?: unknown; agentId?: unknown; at?: unknown };

  if (typeof object.text !== "string" || object.text.trim().length === 0) {
    return { ok: false, error: "Text is required." };
  }
  if (object.agentId !== null && typeof object.agentId !== "string") {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (
    typeof object.agentId === "string" &&
    object.agentId.trim().length === 0
  ) {
    return { ok: false, error: "Agent ID must be a string or null." };
  }
  if (typeof object.at !== "string") {
    return { ok: false, error: "Timestamp is required." };
  }
  const reported = new Date(object.at);
  if (Number.isNaN(reported.getTime())) {
    return { ok: false, error: "Timestamp must be an ISO-8601 date." };
  }
  const at = reported.getTime() > now.getTime() ? now : reported;

  return {
    ok: true,
    value: {
      agentId:
        typeof object.agentId === "string" ? object.agentId.trim() : null,
      at,
      text: object.text,
    },
  };
}

/**
 * Escouade (#505) : le message rapporté a été mis en attente pendant un tour, puis envoyé par l'onglet
 * à la fin du tour. Seul `true` le dit ; toute autre valeur est un message envoyé tout de suite.
 */
function sentFromQueue(body: unknown): boolean {
  return (
    isChannelInputObject(body) && (body as { queued?: unknown }).queued === true
  );
}

/**
 * Escouade (#505) : la personne crée cette conversation pour y écrire, avec son premier message
 * (`useStartChannel`). Seul `true` le dit. Une conversation créée pour autre chose, comme celle d'une
 * tâche programmée, n'envoie rien, et ne devient pas le sujet en cours.
 */
function openedToWrite(body: unknown): boolean {
  return (
    isChannelInputObject(body) &&
    (body as { writing?: unknown }).writing === true
  );
}

export async function claimStarter(
  actor: AgentActor,
  channel: AgentChannel,
  preferences?: Pick<UserPreferencesStore, "claimStarterTour">,
  depart?: (actor: {
    id: string;
    role: "admin" | "user";
  }) => Promise<readonly string[]>,
) {
  if (preferences && channel.agentIds.length === 1) {
    try {
      const { id, role } = actor;
      if (
        isStarterTourAgent(
          channel.agentIds[0] ?? "",
          depart ? await depart({ id, role }) : undefined,
        )
      )
        await preferences.claimStarterTour(id, channel.id);
    } catch (error) {
      // Creation already succeeded. A preference failure must not invite a duplicate retry.
      console.error(
        JSON.stringify({
          type: "starter-tour-claim-failed",
          channelId: channel.id,
          error: String(error),
        }),
      );
    }
  }
}

export function createChannelRoutes(
  store: ChannelStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /** Absent in tests and wherever live updates are not wanted; the routes still work without it. */
  events?: {
    hub: ChannelEventHub;
    maySend(headers: Headers, userId: string): Promise<boolean>;
  },
  /** Where a channel's removal is written. Absent in tests that do not care about the trail. */
  auditStore?: AuditStore,
  preferences?: Pick<UserPreferencesStore, "claimStarterTour">,
  /**
   * Escouade (#84, spec 03 §3) : les collègues dont la première conversation seule devient la
   * conversation de départ de cette personne (`Accueil.depart`), vide une fois qu'elle en a une.
   * Absent, les deux collègues intégrés seulement (`isStarterTourAgent`).
   */
  depart?: (actor: {
    id: string;
    role: "admin" | "user";
  }) => Promise<readonly string[]>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  /**
   * The row of a deleted conversation.
   *
   * Escouade (#549) : écrite dans la transaction de la suppression (`softDelete`), et seulement
   * quand elle a lieu : une suppression refusée (une conversation du paquet, ou dont la personne
   * n'est pas membre) ou répétée n'écrit rien. Le registre la refuse, la suppression est défaite et
   * la route répond 503. Supprimer une conversation n'arrête aucun collègue IA : c'est un changement.
   */
  const inscrireLaSuppression = (
    context: Context<{ Variables: AppVariables }>,
    channelId: string,
  ): Inscription => {
    const actor = context.var.actor;
    return inscription(auditStore, () => ({
      eventType: "channel.deleted",
      targetType: "channel",
      targetId: channelId,
      /*
       * Attributed, including in single-user mode.
       *
       * The other audited surfaces drop this id when the actor is the local development one, on
       * the grounds that `audit_events.actor_user_id` has a foreign key into `users` that it would
       * violate. It has no foreign key, and `initializeDevActorUser` writes that row at start-up
       * anyway, so neither half of the reason holds. It matters here more than most: single-user
       * is the mode `.env.example` ships switched on, so an unattributed row is what a fork sees
       * by default, and "somebody deleted this conversation" is the whole point of the row.
       */
      actorUserId: actor.id,
      // Named rather than implied: the channel row and its thread are still there, and a later
      // hard delete would be a different fact about the same channel.
      payload: { mechanism: "soft" },
    }));
  };

  /**
   * Escouade (#506) : épingler ou désépingler un collègue IA depuis la barre de gauche s'inscrit au
   * registre comme depuis `/bots` (`bot.pinned`, `bot.unpinned`) : c'est la même épingle.
   * Escouade (#549) : dans la transaction du geste, qu'un refus du registre défait.
   * Escouade (#790) : seulement quand le geste change quelque chose (`setColleaguePinned`) : rien
   * pour un collègue IA déjà épinglé, ni pour un désépinglage qui ne trouve rien à désépingler.
   */
  const inscrireLEpingle = (
    context: Context<{ Variables: AppVariables }>,
    agentId: string,
    pinned: boolean,
  ): Inscription => {
    const actor = context.var.actor;
    return inscription(auditStore, () => ({
      eventType: pinned ? "bot.pinned" : "bot.unpinned",
      targetType: "agent",
      targetId: agentId,
      actorUserId: actor.id,
      payload: { bot: agentId, actor: actor.email },
    }));
  };

  /**
   * Escouade (#505) : poser le sujet en cours après un geste de la personne, sans jamais faire échouer
   * ce geste. Le message, ou la conversation, est déjà enregistré ; un pointeur manqué laisse le repli
   * répondre, et le journal le dit.
   */
  const markSubject = async (
    context: Context<{ Variables: AppVariables }>,
    channelId: string,
    after: string,
  ): Promise<void> => {
    try {
      await store.markCurrentSubject(context.var.actor, channelId);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "current-subject-write-failed",
          after,
          channelId,
          // Escouade (#909) : la plainte de la base, sans la requête ni ses valeurs.
          error: reasonWithoutStatement(error),
        }),
      );
    }
  };

  /**
   * Escouade (#781) : le pointeur qu'un sujet créé pour y écrire va remplacer, rendu à l'application
   * pour qu'elle le rapporte si elle défait ce sujet avant son premier envoi. Comme le pointeur, jamais
   * au prix de la création : une lecture qui échoue ne rend rien, et défaire ce sujet laissera alors
   * le repli répondre.
   */
  const pointerBefore = async (
    context: Context<{ Variables: AppVariables }>,
    agentId: string,
  ): Promise<string | null | undefined> => {
    try {
      return await store.subjectPointer(context.var.actor, agentId);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "current-subject-read-failed",
          agentId,
          error: String(error),
        }),
      );
      return undefined;
    }
  };

  /**
   * Escouade (#781) : rendre le pointeur d'avant quand un sujet est défait avant son premier envoi,
   * sans faire échouer la suppression, déjà faite. Un pointeur qui ne se rend pas désigne un sujet
   * supprimé, et le repli répond.
   */
  const restoreSubject = async (
    context: Context<{ Variables: AppVariables }>,
    channelId: string,
    previous: string | null,
  ): Promise<void> => {
    try {
      await store.restoreCurrentSubject(context.var.actor, channelId, previous);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "current-subject-restore-failed",
          channelId,
          error: String(error),
        }),
      );
    }
  };

  /*
   * Escouade (#505, spec 15 §1 et §2) : le sujet en cours de la personne avec ce collègue IA, que lit
   * son adresse (`/bots/$agentId/conversation`). Null quand elle n'en a pas : l'adresse ouvre alors un
   * nouveau sujet, sans rien créer ici. Avant `/:channelId`, qui lirait « current » comme un
   * identifiant.
   */
  routes.get("/current", requireUser, async (context) => {
    const agentId = context.req.query("agentId")?.trim();
    if (!agentId)
      return context.json(invalidRequest("An agentId is required."), 400);
    try {
      return context.json({
        channelId: await store.currentSubject(context.var.actor, agentId),
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * Escouade (#506, spec 15 §3) : la barre de gauche, une ligne par collègue IA, toutes à la fois.
   * Avant `/:channelId`, qui lirait « colleagues » comme un identifiant.
   */
  routes.get("/colleagues", requireUser, async (context) => {
    try {
      const rows = await store.colleagues(context.var.actor);
      return context.json({ colleagues: rows.map(colleagueRowDto) });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * Escouade (#506, spec 15 §3) : épingler la ligne d'un collègue IA, ou la désépingler, ses sujets
   * compris (question 6).
   */
  routes.put("/colleagues/:agentId/pin", requireUser, async (context) => {
    const body = await context.req.json().catch(() => null);
    const pinned = isChannelInputObject(body)
      ? (body as { pinned?: unknown }).pinned
      : undefined;
    if (typeof pinned !== "boolean")
      return context.json(invalidRequest("Pinned must be true or false."), 400);
    try {
      await store.setColleaguePinned(
        context.var.actor,
        context.req.param("agentId"),
        pinned,
        inscrireLEpingle(context, context.req.param("agentId"), pinned),
      );
      return context.json({ pinned });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  /*
   * Escouade (#506, spec 15 §3) : la recherche de la barre de gauche, sur le serveur, au-delà des
   * lignes chargées : les collègues IA par leur nom, puis par leur rôle (#1448), les conversations
   * (sujets et groupes) par leur titre ou leurs premiers mots, les plus récentes d'abord. Pas le
   * texte des messages (question 13). Avant `/:channelId`, qui lirait « search » comme un
   * identifiant.
   */
  routes.get("/search", requireUser, async (context) => {
    /*
     * Un caractère de contrôle collé dans la recherche se lit comme une espace : la base refuse
     * le caractère NUL dans un texte, et aucun titre n'en contient.
     */
    const text =
      context.req
        .query("q")
        ?.replace(/\p{Cc}/gu, " ")
        .trim() ?? "";
    if (!text)
      return context.json(invalidRequest("Say what to search for in q."), 400);
    if ([...text].length > MAX_SEARCH_CODE_POINTS)
      return context.json(
        invalidRequest(
          `Search for at most ${MAX_SEARCH_CODE_POINTS} characters.`,
        ),
        400,
      );
    /*
     * Une marque diacritique seule, collée, que les accents retirés laissent vide, ne trouve rien :
     * son motif serait `%%`, qui trouve tout. La barre le dit comme une recherche sans résultat.
     */
    if (!folded(text))
      return context.json({ colleagues: [], channels: [], more: false });
    try {
      const [rows, page] = await Promise.all([
        /*
         * Un collègue IA masqué se trouve aussi par son nom : chercher, c'est le demander. Escouade
         * (#1421) : et tout collègue IA qu'elle peut utiliser, même sans sujet ni épingle, comme dans
         * Collègues IA. Sinon, sur un compte neuf, la recherche n'en trouvait aucun.
         */
        store.colleagues(context.var.actor, {
          includeHidden: true,
          withoutSubject: true,
        }),
        store.list(context.var.actor, { search: text, limit: SEARCH_PAGE }),
      ]);
      return context.json({
        colleagues: colleaguesFound(rows, text).map(colleagueRowDto),
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, []),
        ),
        // D'autres conversations correspondent : la barre invite à préciser la recherche.
        more: page.nextCursor !== null,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  // Before `/:channelId`, or "events" is read as a channel id.
  if (events) {
    routes.get(
      "/events",
      requireUser,
      upgradeWebSocket((context) => {
        const { id: userId } = context.var.actor;
        // Garder uniquement les justificatifs de l'ouverture, jamais la requête.
        const headers = new Headers();
        for (const key of ["cookie", "authorization"]) {
          const value = context.req.header(key);
          if (value) headers.set(key, value);
        }
        let detach = () => {};
        return {
          onOpen: (_event, ws) => {
            detach = subscribeChannelSocket(events.hub, userId, ws, () =>
              events.maySend(headers, userId),
            );
          },
          onClose: () => detach(),
          onError: () => detach(),
        };
      }),
    );
  }

  routes.post("/", requireUser, async (context) => {
    const body: unknown = await context.req.json().catch(() => null);
    const parsed = parseChannelInput(body);
    if (!parsed.ok) return context.json(invalidRequest(parsed.error), 400);

    try {
      const channel = await store.create(
        context.var.actor,
        parsed.value.agentIds,
        undefined,
        parsed.value.service,
      );
      /*
       * Escouade (#505) : la personne crée un sujet pour y écrire, et il devient son sujet en cours,
       * dès la création : son premier message peut attendre qu'elle ouvre la conversation
       * (`stashFirstMessage`). Une conversation créée sans ce geste, comme celle d'une tâche
       * programmée, ne le déplace pas. La création a déjà réussi : un pointeur qui ne s'écrit pas
       * ne la fait pas recommencer.
       *
       * Escouade (#781) : le pointeur qu'il remplace part avec la réponse (`replacedSubject`).
       * L'application le rapporte si elle défait ce sujet avant son premier envoi, et il revient.
       */
      const writing = channel.agentIds.length === 1 && openedToWrite(body);
      const replaced = writing
        ? await pointerBefore(context, channel.agentIds[0] ?? "")
        : undefined;
      if (writing) await markSubject(context, channel.id, "channel-create");
      await claimStarter(context.var.actor, channel, preferences, depart);
      return context.json(
        {
          channel: channelDto(channel),
          ...(replaced === undefined ? {} : { replacedSubject: replaced }),
        },
        201,
      );
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/", requireUser, async (context) => {
    try {
      const url = new URL(context.req.url);
      /*
       * Parsed strictly, not coerced: `Number.parseInt` reads `"12abc"` as 12 and `"3.9"`
       * as 3, so a typo silently returned the wrong page. A run of digits is clamped into
       * range like the store already does; anything else is a 400 naming the parameter.
       */
      const parsed = parsePageLimit(
        url.searchParams.get("limit"),
        MAX_CHANNEL_PAGE,
      );
      if (!parsed.ok) return context.json(invalidRequest(parsed.error), 400);
      /*
       * Escouade (#505, spec 15 §2) : `?agentId=<id>&alone=true`, la liste des sujets de ce collègue
       * IA, par récence. `alone` est exigé avec `agentId` : sans lui, la liste comprendrait les
       * groupes, et rien d'autre ne la demande.
       */
      const agentId = url.searchParams.get("agentId")?.trim();
      const alone = url.searchParams.get("alone");
      if ((agentId || alone !== null) && !(agentId && alone === "true"))
        return context.json(
          invalidRequest("Ask for a Bot's topics with agentId and alone=true."),
          400,
        );
      /*
       * Escouade (#506, spec 15 §3) : `?kind=group`, les conversations de groupe seules, pour la
       * section **Groupes** de la barre. Aucune autre valeur, et pas avec la liste des sujets.
       */
      const kind = url.searchParams.get("kind");
      if (kind !== null && (kind !== "group" || agentId || alone !== null))
        return context.json(
          invalidRequest("kind only takes group, without agentId."),
          400,
        );
      const page = await store.list(context.var.actor, {
        ...(kind === "group" ? { kind } : {}),
        ...(url.searchParams.get("cursor")
          ? { cursor: url.searchParams.get("cursor") as string }
          : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
        ...(agentId ? { subjectsOf: agentId } : {}),
      });

      /*
       * What each row is waiting on, read with the page rather than left to the socket. A busy
       * flag that only ever arrived as an event was gone on every reload, so a conversation a Bot
       * was still answering in looked finished to anybody who refreshed.
       */
      const work = await store.workIn(context.var.actor, page.channels);
      return context.json({
        channels: page.channels.map((channel) =>
          channelSummaryDto(channel, work.get(channel.id) ?? []),
        ),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.post("/:channelId/activity", requireUser, async (context) => {
    const body: unknown = await context.req.json().catch(() => null);
    const parsed = parseActivityInput(body);
    if (!parsed.ok) return context.json(invalidRequest(parsed.error), 400);
    // A whitespace channel id would reach the store and answer 500 on some backends instead of
    // a 400 for a malformed call.
    const channelId = context.req.param("channelId");
    if (!channelId.trim()) {
      return context.json(invalidRequest("A channel id is required."), 400);
    }

    /*
     * Escouade (#2202) : une réponse du collègue IA, qu'une page ouverte avant la mise à jour rapporte
     * encore. Le serveur l'écrit lui-même à la fin du tour (`apercu-du-tour.ts`) : ici, elle n'a plus
     * d'effet, et rien n'est annoncé deux fois.
     */
    if (parsed.value.agentId !== null) return context.body(null, 204);

    try {
      await store.recordActivity(context.var.actor, channelId, parsed.value);
    } catch (error) {
      return mapStoreError(context, error);
    }
    /*
     * Escouade (#505) : un message de la personne, que son navigateur rapporte. Le sujet devient son
     * sujet en cours, à l'heure du serveur : `at` vient du navigateur et n'y entre pas. Une réponse du
     * collègue IA ne le déplace pas.
     *
     * Un message mis en attente pendant un tour (`queued`), que l'onglet envoie quand le tour finit,
     * ne le déplace pas non plus : sa mise en attente l'a posé, quand la personne l'a écrit. Sans
     * quoi, avec deux onglets, le sujet en cours reviendrait au premier après un message écrit dans
     * le second. Une file vidée par le serveur, onglet fermé, ne passe pas par ici.
     */
    if (!sentFromQueue(body))
      await markSubject(context, channelId, "channel-activity");
    return context.body(null, 204);
  });

  routes.post("/:channelId/busy", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      busy?: unknown;
      turn?: unknown;
    } | null;
    if (typeof body?.busy !== "boolean") {
      return context.json(invalidRequest("busy must be true or false"), 400);
    }
    if (!context.req.param("channelId").trim()) {
      return context.json(invalidRequest("A channel id is required."), 400);
    }

    try {
      await store.signalChannelBusy(
        context.var.actor,
        context.req.param("channelId"),
        body.busy,
        // Escouade (#427) : le tour de cet onglet, pour que la file sache lequel finit.
        tabTurnKey(body.turn),
      );
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/pin", requireUser, async (context) => {
    const body = await context.req.json().catch(() => null);
    if (!isChannelInputObject(body)) {
      return context.json(
        invalidRequest("Pin input must be a JSON object."),
        400,
      );
    }
    const { pinned } = body as { pinned?: unknown };
    if (typeof pinned !== "boolean") {
      return context.json(invalidRequest("Pinned must be true or false."), 400);
    }

    try {
      await store.setPinned(
        context.var.actor,
        context.req.param("channelId"),
        pinned,
      );
      return context.json({ pinned });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/title", requireUser, async (context) => {
    const parsed = parseTitleInput(await context.req.json().catch(() => null));
    if (!parsed.ok)
      return context.json(
        parsed.tooLong
          ? personError("conversation.title_too_long", {
              limit: MAX_CHOSEN_TITLE_GRAPHEMES,
            })
          : invalidRequest(parsed.error),
        400,
      );

    try {
      const summary = await store.rename(
        context.var.actor,
        context.req.param("channelId"),
        parsed.title,
      );
      return context.json({ summary });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.put("/:channelId/read", requireUser, async (context) => {
    try {
      await store.markRead(context.var.actor, context.req.param("channelId"));
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.delete("/:channelId", requireUser, async (context) => {
    const channelId = context.req.param("channelId");
    const discardFailedStart =
      context.req.query("discardFailedStart") === "true";
    try {
      // A repeat is still 204, but it deleted nothing, and the trail records acts, not attempts.
      const deleted = await store.softDelete(
        context.var.actor,
        channelId,
        discardFailedStart,
        inscrireLaSuppression(context, channelId),
      );
      /*
       * Escouade (#781) : un sujet défait avant son premier envoi rend le pointeur qu'il avait pris,
       * celui que sa création a rendu à l'application (`replacedSubject`). Sans lui, le pointeur est
       * vidé, et le repli répond, comme avant. Une répétition ne rend rien : elle n'a rien supprimé.
       */
      if (deleted && discardFailedStart)
        await restoreSubject(
          context,
          channelId,
          context.req.query("replacedSubject")?.trim() || null,
        );
      return context.body(null, 204);
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  routes.get("/:channelId", requireUser, async (context) => {
    try {
      const channel = await store.get(
        context.var.actor,
        context.req.param("channelId"),
      );
      if (!channel) {
        return context.json(personError("conversation.not_found"), 404);
      }
      const work = await store.workIn(context.var.actor, [channel]);
      return context.json({
        channel: {
          ...channelDto(channel),
          work: (work.get(channel.id) ?? []).map(channelWorkDto),
        },
      });
    } catch (error) {
      return mapStoreError(context, error);
    }
  });

  return routes;
}

/** A channel as it goes over the wire: the same shape, with the date serialised. */
type ChannelWire = Omit<AgentChannel, "lastMessageAt"> & {
  lastMessageAt: string | null;
};

function channelDto(channel: AgentChannel): ChannelWire {
  return {
    id: channel.id,
    name: channel.name,
    agentIds: channel.agentIds,
    threadId: channel.threadId,
    active: channel.active,
    // ISO-8601 so the browser gets a string it can compare, like the roster's copy.
    lastMessageAt: channel.lastMessageAt?.toISOString() ?? null,
    // Escouade (#505) : seulement d'une lecture par `get`, pour l'en-tête de la conversation.
    ...(channel.title !== undefined ? { title: channel.title } : {}),
    ...(channel.task !== undefined ? { task: channel.task } : {}),
  };
}

function channelSummaryDto(
  channel: ChannelSummary,
  work: readonly ChannelWork[],
) {
  return {
    ...channelDto(channel),
    summary: channel.summary,
    opening: channel.opening,
    lastMessage: channel.lastMessage,
    lastMessageAgentId: channel.lastMessageAgentId,
    createdAt: channel.createdAt.toISOString(),
    pinned: channel.pinned,
    // Serialised as ISO-8601 like lastMessageAt, so the browser can compare the two as strings.
    lastReadAt: channel.lastReadAt?.toISOString() ?? null,
    canRename: channel.canRename,
    ...(channel.readOnly ? { readOnly: true } : {}),
    task: channel.task,
    work: work.map(channelWorkDto),
    /*
     * Only ever true from here. A person's own run is not on any row this can read, so a roster
     * that said false would put out the dot another tab's run had just lit.
     */
    ...(work.length > 0 ? { busy: true } : {}),
  };
}

/**
 * Escouade (#506) : une ligne de la barre telle qu'elle part au navigateur, l'heure en ISO-8601. Ni
 * l'ordre (les lignes arrivent triées) ni le masquage, que la barre n'a pas à savoir. Escouade
 * (#1448) : ni le rôle, qui ne sert qu'à la recherche, sur le serveur, et que la barre relirait à
 * chaque passage.
 */
function colleagueRowDto({
  recency: _recency,
  role: _role,
  hidden: _hidden,
  ...row
}: ColleagueRow) {
  return { ...row, lastMessageAt: row.lastMessageAt?.toISOString() ?? null };
}

function mapStoreError(context: Context, error: unknown): Response {
  // Escouade (#196) : chaque refus porte un code du catalogue (`shared/person-messages.ts`) ;
  // `error` garde la phrase anglaise d'avant.
  // Escouade (#549) : le registre a refusé la trace, le changement est défait (503).
  const sansTrace = refusSansTrace(context, error);
  if (sansTrace) return sansTrace;
  if (error instanceof GroupRefusedError) return context.json(error.body, 400);
  if (error instanceof AgentNotFoundError) {
    return context.json(personError("agent.not_found"), 404);
  }
  if (error instanceof ChannelNotFoundError) {
    return context.json(personError("conversation.not_found"), 404);
  }
  if (error instanceof ChannelNotOwnerError) {
    return context.json(personError("conversation.rename_not_owner"), 403);
  }
  if (error instanceof ChannelPackageOwnedError) {
    return context.json(personError("conversation.built_in"), 409);
  }
  throw error;
}
