import type { QueueWire } from "@openbot/shared/file-d-attente";
import type { MessageReactionWire } from "@openbot/shared/reactions";
import {
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import type { CarriedSummaryWire } from "@/lib/channels/resume-sujet";
import { client, failureOf, tryClient } from "@/lib/client";
import {
  readThreadMessages,
  type StoredThread,
} from "@/lib/copilot/thread-messages";
import { t } from "@/lib/i18n";

/**
 * A channel as the browser sees it.
 *
 * `threadId` is what makes two channels with the same coworker independent conversations, and
 * `active` is false once a linked coworker has been deleted: the transcript stays readable, but
 * nothing more can be said in it.
 */
export type AgentChannel = {
  id: string;
  name: string;
  agentIds: string[];
  threadId: string;
  active: boolean;
  /**
   * ISO-8601 when something was last said here, or null for a conversation nobody has used.
   *
   * The conversation screen needs this to tell two silences apart: a new conversation with no
   * history, and one whose history this deployment cannot reach. See `channel-chat.tsx`.
   */
  lastMessageAt: string | null;
  /**
   * What this conversation is waiting on right now, oldest first. See `ChannelWork`.
   *
   * Read with the channel and replaced whole by every busy event, so a reload shows the same thing
   * the socket last said. Absent from a server that predates it, which reads as nothing.
   */
  work?: ChannelWork[];
  /**
   * When the server read `work`, from the socket event that last set it. Absent on a fetched read.
   * Kept so an older event arriving late does not put back a list that has moved on.
   */
  workAt?: string;
  /**
   * Escouade (#505) : le titre du sujet, que l'en-tête écrit après le nom du collègue IA : son nom,
   * sinon ses premiers mots. Null tant que rien n'y a été dit. Seulement sur la lecture par id.
   */
  title?: string | null;
  /**
   * Escouade (#505) : la conversation d'une tâche confiée, jamais le sujet en cours. Seulement sur la
   * lecture par id ; la liste a le sien (`ChannelSummary.task`).
   */
  task?: boolean;
};

/**
 * Something a conversation is waiting on that nobody's browser is running: a Bot its Bot asked,
 * answering out of sight, or a routine firing into it.
 *
 * The server reads it from the hop queue and the routine runs, so it holds for as long as the work
 * does, across reloads and replicas. `since` is when it started, for the timer a person watches.
 */
export type ChannelWork =
  | {
      kind: "handoff";
      key: string;
      /** The Bot that was asked. */
      botId: string;
      /** Its name when it was asked, or null. Prefer the roster's name when the person has one. */
      botName: string | null;
      /** ISO-8601. */
      since: string;
    }
  | {
      kind: "routine";
      key: string;
      routineId: string;
      /** The Bot the routine runs as. */
      botId: string;
      botName: string | null;
      /** ISO-8601. */
      since: string;
    };

/** A channel plus what the roster renders about it. */
export type ChannelSummary = AgentChannel & {
  /**
   * What the conversation is called, or null: the name its owner gave it, else a few words the
   * server wrote about it. The roster falls back to `opening`, then `name`.
   */
  summary: string | null;
  /**
   * The person's first words in the conversation, as one plain line, or null. What it is called
   * until `summary` names it. Absent from a server that predates it, which reads as null.
   */
  opening?: string | null;
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  /** ISO-8601. Ordering falls back to this, so a channel just created sorts to the top. */
  createdAt: string;
  /** Whether this member pinned the channel. Pinned channels sort first in the roster. */
  pinned: boolean;
  /** ISO-8601 when this member last had the channel open, or null for never. The caller's, only. */
  lastReadAt: string | null;
  /**
   * Whether this member started the conversation and so may rename it. The server's answer, which
   * it enforces too. Absent from a server that predates renaming, which reads as no.
   */
  canRename?: boolean;
  /** Le serveur conserve la lecture du groupe pour cette personne. */
  readOnly?: boolean;
  /**
   * Whether a turn is running in this channel right now.
   *
   * Mostly socket-only and transient: a person's own run is announced and never stored, so a
   * refetch drops it. The roster returns it true for a channel with `work`, which is stored, so a
   * conversation a Bot is still answering in stays lit across a reload. A headless turn — a handoff
   * hop, a relay — sets it, which is how the roster shows work the browser never streamed.
   */
  busy?: boolean;
  /**
   * Whether this is a task's own conversation, which holds one piece of work started from a
   * check-in. Absent from a server that predates tasks, which reads as not one.
   */
  task?: boolean;
};

export const channelKeys = {
  all: ["channels"] as const,
  list: () => ["channels", "list"] as const,
  /** Every channel read by id, to refetch them together. */
  details: () => ["channels", "detail"] as const,
  detail: (channelId: string) => ["channels", "detail", channelId] as const,
  /** Escouade (#427) : les messages qui attendent la fin du tour, gardés sur le serveur. */
  queue: (channelId: string) => ["channels", "queue", channelId] as const,
  /** Toutes les files, à relire ensemble au retour de la WebSocket. */
  queues: () => ["channels", "queue"] as const,
  /** Escouade (#429) : les réactions des collègues IA sur les messages de la personne. */
  reactions: (channelId: string) =>
    ["channels", "reactions", channelId] as const,
  /** Toutes les réactions, à relire ensemble au retour de la WebSocket. */
  allReactions: () => ["channels", "reactions"] as const,
  /** Escouade (#507) : le résumé du sujet précédent, porté en tête de ce sujet. */
  summary: (channelId: string) => ["channels", "summary", channelId] as const,
  /**
   * Escouade (#507) : l'appel du résumé a échoué dans cet onglet (réseau, erreur du serveur, sujet
   * commencé entre-temps), et le serveur n'en garde rien. Un fait de l'onglet, pas du serveur : hors
   * de `channels`, pour qu'une relecture de toutes les conversations ne l'efface pas.
   */
  carryFailed: (channelId: string) =>
    ["channel-summary-carry-failed", channelId] as const,
  /**
   * Escouade (#505) : les listes de sujets, une par collègue IA. Sous `list()`, pour que ce qui relit
   * la barre (un renommage, une suppression, le retour de la WebSocket) les relise aussi.
   */
  subjectLists: () => ["channels", "list", "subjects"] as const,
  subjects: (agentId: string) =>
    ["channels", "list", "subjects", agentId] as const,
  /** Escouade (#505) : le sujet en cours avec ce collègue IA, que lit son adresse. */
  current: (agentId: string) => ["channels", "current", agentId] as const,
  /**
   * Escouade (#509) : les messages d'un sujet précédent, lus quand la personne remonte jusqu'à lui
   * dans la conversation d'un seul tenant. Hors de `list()` : une liste relue ne les relit pas.
   */
  subjectThread: (channelId: string) =>
    ["channels", "subject-thread", channelId] as const,
  /**
   * Escouade (#506) : la barre de gauche, une ligne par collègue IA, puis ses groupes, puis ce que
   * trouve sa recherche. Sous `list()`, pour que ce qui relit la barre les relise aussi.
   */
  colleagues: () => ["channels", "list", "colleagues"] as const,
  groups: () => ["channels", "list", "groups"] as const,
  search: (text: string) => ["channels", "list", "search", text] as const,
};

/**
 * Escouade (#506, spec 15 §3) : une ligne de la barre de gauche, pour un collègue IA, tous ses sujets
 * réunis. Le serveur la calcule (`server/src/channels/collegues.ts`).
 */
export type ColleagueRow = {
  agentId: string;
  name: string;
  /** Encore là, et la personne peut l'utiliser : Épingler et Nouveau sujet ne valent que pour lui. */
  active: boolean;
  /** Le collègue IA est épinglé, lui est assigné, ou l'un de ses sujets l'est. */
  pinned: boolean;
  /** Assigné par un administrateur : la ligne reste en tête, Désépingler n'y change rien. */
  assigned: boolean;
  /** Le sujet en cours, ou null sans sujet. Le clic passe par l'adresse du collègue IA. */
  currentChannelId: string | null;
  /** Le titre du sujet en cours, ou null s'il n'a ni nom ni message. */
  title: string | null;
  /** ISO-8601, le dernier message de tous ses sujets, ou null. */
  lastMessageAt: string | null;
  /** Les sujets qui ont un message non lu. */
  unread: string[];
  /** L'un de ses sujets travaille : un tour, un relais, une tâche programmée. */
  working: boolean;
  /** Une validation attend la personne dans l'un de ses sujets. */
  waiting: boolean;
};

/** Escouade (#506) : tant qu'un collègue IA travaille, la barre se relit à ce rythme. */
export const COLLEAGUES_WORKING_REFETCH_MS = 15_000;

/**
 * Escouade (#506, spec 15 §3) : les lignes de la barre de gauche, toutes, dans l'ordre de la barre
 * (épinglées d'abord, puis par dernier message). Relues à chaque évènement de la WebSocket
 * (`use-channel-events.ts`), et toutes les 15 secondes tant que l'une travaille : un tour dont
 * l'onglet s'est fermé cesse de travailler sans évènement.
 */
export function colleaguesQueryOptions() {
  return queryOptions({
    queryKey: channelKeys.colleagues(),
    queryFn: async (): Promise<ColleagueRow[]> => {
      const response = await client("/api/channels/colleagues", {
        fallback: t(
          "Impossible de charger vos conversations. Rechargez la page.",
          "Couldn't load your conversations. Reload the page.",
        ),
      });
      return ((await response.json()) as { colleagues: ColleagueRow[] })
        .colleagues;
    },
    refetchInterval: (query) =>
      query.state.data?.some((row) => row.working)
        ? COLLEAGUES_WORKING_REFETCH_MS
        : false,
  });
}

/**
 * Escouade (#506) : relire la barre de gauche après un changement que le serveur ne lui annonce pas
 * (un évènement, un marquage lu, une carte de validation). La lecture en vol est d'abord annulée :
 * partie avant le changement, elle reviendrait sans lui. `invalidateQueries` seul relance bien une
 * lecture quand la barre a déjà ses lignes, mais il laisse finir sa première lecture, qui reviendrait
 * par exemple avec un sujet déjà lu encore non lu.
 */
export function rereadColleagues(queryClient: QueryClient): Promise<void> {
  const filters = { queryKey: channelKeys.colleagues(), exact: true };
  return queryClient
    .cancelQueries(filters)
    .then(() => queryClient.invalidateQueries(filters));
}

/**
 * Escouade (#506, spec 15 §3) : la section **Groupes** de la barre, les conversations de groupe
 * seules, épinglées d'abord, par pages de 50.
 */
export function groupListQueryOptions() {
  return infiniteQueryOptions({
    queryKey: channelKeys.groups(),
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<ChannelPage> => {
      const cursor = pageParam
        ? `&cursor=${encodeURIComponent(pageParam as string)}`
        : "";
      const response = await client(`/api/channels?kind=group${cursor}`, {
        fallback: t(
          "Impossible de charger vos groupes. Rechargez la page.",
          "Couldn't load your groups. Reload the page.",
        ),
      });
      return (await response.json()) as ChannelPage;
    },
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** Escouade (#506) : ce que trouve la recherche de la barre. */
export type ChannelSearchResult = {
  /** Les collègues IA dont le nom contient le texte. Le clic mène à leur sujet en cours. */
  colleagues: ColleagueRow[];
  /** Les sujets et les groupes dont le titre ou les premiers mots le contiennent, les plus récents d'abord. */
  channels: ChannelSummary[];
  /** D'autres conversations le contiennent, au-delà des 50 rendues. */
  more: boolean;
};

/**
 * Escouade (#506, spec 15 §3) : la recherche de la barre, sur le serveur, sur toutes les
 * conversations de la personne et pas seulement les lignes chargées. Pas le texte des messages.
 */
export function channelSearchQueryOptions(text: string) {
  return queryOptions({
    queryKey: channelKeys.search(text),
    queryFn: async (): Promise<ChannelSearchResult> => {
      const response = await client(
        `/api/channels/search?q=${encodeURIComponent(text)}`,
        {
          fallback: t(
            "La recherche n'a pas abouti. Réessayez.",
            "The search didn't go through. Try again.",
          ),
        },
      );
      return (await response.json()) as ChannelSearchResult;
    },
  });
}

/**
 * Escouade (#505, spec 15 §1) : le sujet en cours de la personne avec ce collègue IA, ou null quand
 * elle n'en a aucun. Le serveur le calcule (`server/src/channels/sujet-en-cours.ts`) ; rien n'est
 * créé. Toujours relu : l'adresse du collègue IA le lit juste avant d'y mener.
 */
export function currentSubjectQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: channelKeys.current(agentId),
    staleTime: 0,
    queryFn: async (): Promise<string | null> => {
      const response = await client(
        `/api/channels/current?agentId=${encodeURIComponent(agentId)}`,
        {
          fallback: t(
            "Impossible de retrouver votre sujet en cours.",
            "Couldn't find your current topic.",
          ),
        },
      );
      return ((await response.json()) as { channelId: string | null })
        .channelId;
    },
  });
}

/**
 * Escouade (#505, spec 15 §2) : les sujets de la personne avec ce collègue IA seul, du plus récent au
 * plus ancien, sans les épinglés en tête, par pages de 50. Les conversations des tâches confiées en
 * sont, marquées (`task`) ; les groupes n'en sont pas.
 */
export function subjectListQueryOptions(agentId: string) {
  return infiniteQueryOptions({
    queryKey: channelKeys.subjects(agentId),
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<ChannelPage> => {
      const cursor = pageParam
        ? `&cursor=${encodeURIComponent(pageParam as string)}`
        : "";
      const response = await client(
        `/api/channels?agentId=${encodeURIComponent(agentId)}&alone=true${cursor}`,
        {
          fallback: t(
            "Impossible de charger vos sujets.",
            "Couldn't load your topics.",
          ),
        },
      );
      return (await response.json()) as ChannelPage;
    },
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/**
 * Escouade (#427) : tant que le serveur sait un tour en cours, la file est relue à ce rythme. Le
 * tour d'un onglet fermé ou rechargé cesse de tenir la file sans évènement (sa fenêtre passe), et
 * l'onglet qui attendait doit le voir avant que le serveur ne prenne la file à sa place, 30 secondes
 * plus tard.
 */
export const QUEUE_REREAD_WHILE_WORKING_MS = 15_000;

/**
 * Escouade (#427) : la file de la personne dans cette conversation, et si le serveur la sait au
 * travail. Relue quand la WebSocket des conversations dit que la file a changé, qu'un tour a
 * commencé ou fini, ou qu'elle s'est reconnectée (`use-channel-events.ts`), et régulièrement tant
 * qu'un tour est en cours.
 */
export function channelQueueQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.queue(channelId),
    refetchInterval: (query) =>
      query.state.data?.working ? QUEUE_REREAD_WHILE_WORKING_MS : false,
    queryFn: async (): Promise<QueueWire> => {
      const response = await client(
        `/api/channels/${encodeURIComponent(channelId)}/queue`,
        {
          fallback: t(
            "Les messages en attente n'ont pas pu être chargés.",
            "Couldn't load the messages waiting to be sent.",
          ),
        },
      );
      return (await response.json()) as QueueWire;
    },
  });
}

/**
 * Escouade (#429) : les réactions des collègues IA sur les messages de la personne dans cette
 * conversation. Relues quand la WebSocket des conversations dit qu'une réaction a été posée, ou
 * qu'elle s'est reconnectée (`use-channel-events.ts`).
 */
export function channelReactionsQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.reactions(channelId),
    queryFn: (): Promise<MessageReactionWire[]> =>
      client(
        `/api/channels/${encodeURIComponent(channelId)}/reactions`,
        "reactions",
        {
          fallback: t(
            "Les réactions n'ont pas pu être chargées.",
            "Couldn't load the reactions.",
          ),
        },
      ),
  });
}

/**
 * Escouade (#507, spec 15 §4) : le résumé du sujet précédent porté en tête de ce sujet, ou null quand
 * il n'en a pas. Une conversation qui n'est pas un sujet (un groupe, une tâche confiée) répond 404 :
 * pas de résumé non plus.
 */
export function carriedSummaryQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.summary(channelId),
    queryFn: async (): Promise<CarriedSummaryWire | null> => {
      const response = await tryClient(
        `/api/channels/${encodeURIComponent(channelId)}/summary`,
      );
      if (response.status === 404) return null;
      if (!response.ok)
        throw await failureOf(
          response,
          t(
            "Le résumé du sujet précédent n'a pas pu être chargé.",
            "Couldn't load the summary of the previous topic.",
          ),
        );
      const body = (await response.json()) as {
        summary?: CarriedSummaryWire | null;
      };
      return body.summary ?? null;
    },
    // Escouade (#507) : le premier message l'attend ; le serveur remet le résumé de toute façon.
    retry: false,
  });
}

/**
 * Escouade (#507) : vrai quand l'appel du résumé a échoué dans cet onglet. Écrit par la mutation qui
 * le porte (`carrySummaryMutationOptions`), jamais lu sur le serveur : sans réponse de lui, faux.
 */
export function carryFailedQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.carryFailed(channelId),
    queryFn: (): boolean => false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** One page of channels, and where the next one starts. */
export type ChannelPage = {
  channels: ChannelSummary[];
  nextCursor: string | null;
};

/**
 * The sidebar's channels, a page at a time.
 *
 * It used to ask for every channel this person has, one row per channel-agent pair, on every render.
 * Nothing removes a channel, so somebody who talks to their Bot daily accumulates thousands and the
 * query grows monotonically for as long as they use the product.
 *
 * The pages are flattened for the caller, so the sidebar and the socket that patches it both see one
 * array in recency order and neither has to know this is paged.
 */
export function channelListQueryOptions() {
  return infiniteQueryOptions({
    queryKey: channelKeys.list(),
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<ChannelPage> => {
      const suffix = pageParam
        ? `?cursor=${encodeURIComponent(pageParam as string)}`
        : "";
      const response = await client(`/api/channels${suffix}`, {
        fallback: t(
          "Impossible de charger vos conversations.",
          "Couldn't load your conversations.",
        ),
      });
      return (await response.json()) as ChannelPage;
    },
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

export function channelQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.detail(channelId),
    queryFn: async (): Promise<AgentChannel> => {
      return client(`/api/channels/${channelId}`, "channel", {
        fallback: t(
          "Impossible de charger cette conversation.",
          "Couldn't load this conversation.",
        ),
      });
    },
  });
}

/**
 * Escouade (#509) : combien de temps la lecture d'un sujet précédent peut prendre. Plus que la
 * lecture du sujet en cours (1,5 s), qui ordonne l'envoi d'un message : rien n'attend celle-ci que la
 * personne qui remonte.
 */
export const SUBJECT_THREAD_DEADLINE_MS = 10_000;

/**
 * Escouade (#509, spec 15 §6) : les messages d'un sujet précédent avec ce collègue IA, par la même
 * route que l'historique d'une conversation (`readThreadMessages`). Lus un sujet à la fois, quand la
 * personne remonte jusqu'à lui : jamais à l'ouverture. Une lecture qui échoue est une erreur, que la
 * conversation dit avec **Réessayer** ; elle ne se lit jamais comme un sujet vide.
 */
export function subjectThreadQueryOptions(subject: {
  channelId: string;
  threadId: string;
  agentId: string;
}) {
  return queryOptions({
    queryKey: channelKeys.subjectThread(subject.channelId),
    queryFn: async (): Promise<StoredThread> => {
      const stored = await readThreadMessages(
        subject.threadId,
        subject.agentId,
        { deadlineMs: SUBJECT_THREAD_DEADLINE_MS },
      );
      if (stored.availability === "unavailable") {
        throw new Error(
          t(
            "Le sujet précédent n'a pas pu être chargé.",
            "Couldn't load the previous topic.",
          ),
        );
      }
      return stored;
    },
    retry: false,
  });
}
