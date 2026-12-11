import type {
  ClaimWire,
  QueuedMessageWire,
} from "@openbot/shared/file-d-attente";
import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { client, tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";
import { settingsKeys } from "@/lib/settings/queries";
import type { CarriedSummaryWire } from "./resume-sujet";
import {
  type AgentChannel,
  type ChannelPage,
  type ColleagueRow,
  channelKeys,
  rereadColleagues,
} from "./queries";

/**
 * Escouade (#781) : ce que rend la création d'une conversation pour y écrire. `replacedSubject` n'y
 * est que pour un sujet, avec un seul collègue IA : null quand la personne n'avait pas de pointeur
 * vers un sujet avec lui, absent quand le serveur n'a pas pu le lire.
 */
export type StartedChannel = {
  channel: AgentChannel;
  replacedSubject?: string | null;
};

/**
 * Start a new channel with one or more coworkers.
 *
 * Deliberately not idempotent: every call creates a channel with its own thread.
 *
 * Escouade (#505) : `writing` dit au serveur que la personne la crée pour y écrire, avec son premier
 * message ; un sujet devient alors son sujet en cours dès sa création, même si ce message attend
 * qu'elle l'ouvre. La conversation d'une tâche programmée (`createRoutineMutationOptions`) ne
 * l'envoie pas.
 *
 * Escouade (#781) : le serveur rend aussi le pointeur que ce sujet a remplacé (`replacedSubject`),
 * à rapporter s'il est défait avant son premier envoi ({@link discardFailedStartMutationOptions}).
 */
export function createChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentIds: string[]): Promise<StartedChannel> => {
      const response = await client("/api/channels", {
        method: "POST",
        body: { agentIds, writing: true },
        fallback: t(
          "Impossible de démarrer une conversation.",
          "Couldn't start a conversation.",
        ),
      });
      return (await response.json()) as StartedChannel;
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        // Creating the first starter-Bot conversation claims this person's tour on the server.
        queryClient.invalidateQueries({
          queryKey: [...settingsKeys.all, "preferences"],
        }),
      ]),
  });
}

/**
 * Report the last thing said in a channel.
 *
 * The client that ran the agent already has the message before platform replay can return it; the
 * runtime exposes no run-completion hook and its run endpoint returns before the reply exists.
 *
 * Fire-and-forget on purpose: a failed preview update is a stale roster line, not a lost message.
 */
export function recordChannelActivityMutationOptions() {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      text: string;
      agentId: string | null;
      at: string;
      /**
       * Escouade (#505) : un message écrit pendant un tour, mis en attente sur le serveur, et que cet
       * onglet envoie à la fin du tour. Il a fait de son sujet le sujet en cours quand la personne
       * l'a écrit : le serveur ne le refait pas à l'envoi.
       */
      queued?: boolean;
    }) => {
      /* Still fire-and-forget: `tryClient` does not throw, and the result is not read. */
      await tryClient(`/api/channels/${variables.channelId}/activity`, {
        method: "POST",
        body: {
          agentId: variables.agentId,
          at: variables.at,
          text: variables.text,
          ...(variables.queued ? { queued: true } : {}),
        },
      });
    },
  });
}

/**
 * Tell the roster this channel is (or is no longer) running a turn.
 *
 * Fire-and-forget, like recorded activity: a working indicator that fails to appear or to clear is
 * worth nothing next to the run itself, and a person is never shown an error for it. The server
 * broadcasts it to the channel's members, so the row shows a working dot even on a tab that has
 * navigated elsewhere.
 *
 * A plain function, not a mutation handle: the turn it reports on outlives the screen that started
 * it, and `mutate` on an unmounted component is a no-op.
 */
export async function setChannelBusy(variables: {
  channelId: string;
  busy: boolean;
  /**
   * Escouade (#427) : l'identifiant du tour de cet onglet, que son battement redit
   * (`tabTurnSignals`). Le serveur garde une échéance par tour, et la fin de celui-ci ne retire que
   * la sienne.
   */
  turn?: string;
}) {
  await tryClient(`/api/channels/${variables.channelId}/busy`, {
    method: "POST",
    body: {
      busy: variables.busy,
      ...(variables.turn ? { turn: variables.turn } : {}),
    },
  });
}

/** Pin or unpin a channel for this member. A marker, not a reorder, so no optimistic sort. */
export function setChannelPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; pinned: boolean }) => {
      await client(`/api/channels/${variables.channelId}/pin`, {
        method: "PUT",
        body: { pinned: variables.pinned },
        fallback: t(
          "Impossible d'épingler cette conversation.",
          "Couldn't pin this conversation.",
        ),
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
  });
}

/**
 * Escouade (#506, question 6 de la spec 15) : épingler la ligne d'un collègue IA épingle le collègue
 * IA, comme dans `/bots` ; la désépingler retire son épingle et celles de ses sujets. Ses sujets
 * désépinglés s'annoncent par la WebSocket ; l'épingle du collègue IA, non : la barre et `/bots`
 * sont relus ici.
 */
export function setColleaguePinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; pinned: boolean }) => {
      await client(
        `/api/channels/colleagues/${encodeURIComponent(variables.agentId)}/pin`,
        {
          method: "PUT",
          body: { pinned: variables.pinned },
          fallback: variables.pinned
            ? t(
                "Impossible d'épingler ce collègue IA. Réessayez.",
                "Couldn't pin this Bot. Try again.",
              )
            : t(
                "Impossible de désépingler ce collègue IA. Réessayez.",
                "Couldn't unpin this Bot. Try again.",
              ),
        },
      );
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
      ]),
  });
}

/**
 * Name a conversation, or clear its name with an empty one so it goes back to its summary.
 *
 * Only the person who started it may; the server refuses anybody else, and the roster's `canRename`
 * is that same answer read ahead of time. The name is the conversation's, for every member.
 */
export function renameChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; title: string }) => {
      await client(`/api/channels/${variables.channelId}/title`, {
        method: "PUT",
        body: { title: variables.title.trim() || null },
        fallback: t(
          "Impossible de renommer cette conversation.",
          "Couldn't rename this conversation.",
        ),
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
  });
}

/**
 * Stamp a channel read for this member, patching the cache before the wire answers.
 *
 * Patched in onMutate rather than refetched on success: the dot must clear the instant the channel
 * opens, not a round-trip later. No rollback on failure and no invalidation of the conversation
 * list — a mark-read that did not land is a dot that returns on the next refetch, which is the
 * truth reasserting itself, and a list refetch here would race the socket's own patches for
 * nothing. The Bots badge counts unread on the server, so once the mark lands its count is asked
 * for again rather than left lit until its next poll.
 *
 * Escouade (#505) : les listes de sujets aussi. Un marquage n'envoie aucun évènement par la
 * WebSocket, et la liste de **Sujets** reste montée d'un sujet à l'autre du même collègue IA : sans
 * ce patch, son point et le « Non lu » de la ligne restaient allumés pour un sujet déjà lu.
 *
 * Escouade (#506) : la barre de gauche, elle, se relit après chaque marquage qui aboutit. Elle ne se
 * patche pas depuis la WebSocket : chaque évènement la fait relire au serveur (`followBar`). Une
 * relecture partie avant le marquage, celle du message qui le déclenche, reviendrait avec le sujet
 * non lu, et rallumerait le point, même s'il s'agit de sa première lecture. La relecture d'après le
 * marquage l'annule, puis lit la vérité (`rereadColleagues`).
 * Elle fait aussi perdre sa ligne à un collègue IA masqué dont le dernier non-lu vient d'être lu :
 * le navigateur ne sait pas qui est masqué.
 */
export function markChannelReadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (channelId: string) => {
      await client(`/api/channels/${channelId}/read`, {
        method: "PUT",
        fallback: t(
          "Impossible de marquer cette conversation comme lue.",
          "Couldn't mark this conversation as read.",
        ),
      });
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
        // Escouade (#506) : la barre, relue après le marquage (plus haut).
        rereadColleagues(queryClient),
      ]),
    onMutate: (channelId) => {
      const now = new Date().toISOString();
      const markRead = (data: InfiniteData<ChannelPage> | undefined) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            channels: page.channels.map((row) =>
              row.id === channelId
                ? {
                    ...row,
                    /*
                     * The later of now and the row's own lastMessageAt: lastMessageAt comes from
                     * another clock, and a marker stamped "now" by a clock running behind it
                     * would leave the row still reading as unseen — and the dot still lit.
                     */
                    lastReadAt:
                      row.lastMessageAt && row.lastMessageAt > now
                        ? row.lastMessageAt
                        : now,
                  }
                : row,
            ),
          })),
        };
      queryClient.setQueryData(channelKeys.list(), markRead);
      queryClient.setQueriesData(
        { queryKey: channelKeys.subjectLists() },
        markRead,
      );
      /*
       * Escouade (#506) : la barre de gauche aussi, ses groupes et la ligne du collègue IA, dont le
       * point s'éteint quand plus aucun de ses sujets n'est non lu.
       */
      queryClient.setQueryData(channelKeys.groups(), markRead);
      queryClient.setQueryData(
        channelKeys.colleagues(),
        (rows: ColleagueRow[] | undefined) =>
          rows?.map((row) =>
            row.unread.includes(channelId)
              ? { ...row, unread: row.unread.filter((id) => id !== channelId) }
              : row,
          ),
      );
    },
  });
}

const DELETE_FALLBACK = t(
  "Impossible de supprimer cette conversation.",
  "Couldn't delete this conversation.",
);

/** Soft-delete a channel for everyone in it. The server keeps the transcript; the roster forgets. */
export function deleteChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (channelId: string) => {
      await client(`/api/channels/${channelId}`, {
        method: "DELETE",
        fallback: DELETE_FALLBACK,
      });
    },
    // The roster only. The open channel's detail query would refetch into the fresh 404 and
    // flash an error before the navigate-home lands; left alone, it keeps its cache and the
    // navigation happens with nothing to complain about.
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
  });
}

/**
 * Discard a conversation the first send has just created, still empty, because what had to follow
 * its creation failed: the model picked for it could not be saved (`startWithModel`). The server
 * then gives back what the creation took: a starter tour it claimed, and, Escouade (#781), the
 * current topic, which goes back to `replacedSubject`, the pointer the creation replaced.
 */
export function discardFailedStartMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      channelId,
      replacedSubject,
    }: {
      channelId: string;
      replacedSubject?: string | null;
    }) => {
      const search = new URLSearchParams({ discardFailedStart: "true" });
      if (replacedSubject) search.set("replacedSubject", replacedSubject);
      await client(`/api/channels/${channelId}?${search}`, {
        method: "DELETE",
        fallback: DELETE_FALLBACK,
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
  });
}

/*
 * Escouade (#427) : la file des messages écrits pendant un tour, gardée sur le serveur
 * (`server/src/channels/file-d-attente.ts`). Le serveur relit le fil, le propriétaire et les pièces
 * jointes ; l'application ne fait que nommer son fil.
 */
const QUEUE_FALLBACK = t(
  "Ce message n'a pas pu être mis en attente. Réessayez.",
  "Couldn't queue this message. Try again.",
);

const queuePath = (channelId: string) =>
  `/api/channels/${encodeURIComponent(channelId)}/queue`;

/** Ce qu'une personne met en attente : ses mots, ses compétences `/`, ses pièces jointes déposées. */
export type QueueMessageInput = {
  channelId: string;
  threadId: string;
  text: string;
  commandIds: string[];
  attachmentIds: string[];
};

/** Met un message en attente de la fin du tour. Le refus du serveur (dix messages, trop long) lève. */
export function queueMessageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      channelId,
      ...input
    }: QueueMessageInput): Promise<QueuedMessageWire> =>
      client(queuePath(channelId), "message", {
        method: "POST",
        body: input,
        fallback: QUEUE_FALLBACK,
      }),
    onSuccess: (_message, { channelId }) =>
      queryClient.invalidateQueries({ queryKey: channelKeys.queue(channelId) }),
  });
}

/** **Retirer** : tant qu'il attend. Un message déjà parti au collègue IA ne se retire plus. */
export function removeQueuedMessageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      id: string;
    }): Promise<void> => {
      await client(
        `${queuePath(variables.channelId)}/${encodeURIComponent(variables.id)}`,
        {
          method: "DELETE",
          fallback: t(
            "Ce message n'a pas pu être retiré.",
            "Couldn't remove this message.",
          ),
        },
      );
    },
    onSettled: (_result, _error, { channelId }) =>
      queryClient.invalidateQueries({ queryKey: channelKeys.queue(channelId) }),
  });
}

/**
 * L'onglet prend ce qui attend pour le tour qui suit le sien : « en attente » → « envoyé », une
 * seule fois même avec deux onglets. Rien quand il n'y a rien, ou que le fil travaille encore. Une
 * étape d'un envoi, pas une lecture : pas de clé de cache.
 */
export async function claimQueue(channelId: string): Promise<ClaimWire | null> {
  return client<ClaimWire | null>(`${queuePath(channelId)}/claim`, "claimed", {
    method: "POST",
    body: {},
    fallback: QUEUE_FALLBACK,
  });
}

/**
 * Le tour qui portait la prise a réussi (`settled`) : ses lignes s'effacent. Ou il a échoué : entré
 * dans le fil, son message y est déjà et les lignes s'effacent aussi ; sinon elles reviennent en
 * attente, à leur place, et attendent la personne (le serveur ne les renvoie pas de lui-même). Sans
 * réponse, le ménage du serveur s'en charge.
 */
export async function finishQueueClaim(
  channelId: string,
  messageId: string,
  settled: boolean,
): Promise<void> {
  await tryClient(`${queuePath(channelId)}/${settled ? "settle" : "release"}`, {
    method: "POST",
    body: { messageId },
  });
}

/**
 * Le battement du tour de cet onglet : tant qu'il le redit, le serveur tient le fil « au travail »
 * (`TAB_TURN_WINDOW_MS`), et la file attend. Un onglet fermé ne le redit plus, et la file part sans
 * lui. Sans réponse, le battement suivant le redit.
 */
export async function keepTurnAlive(
  channelId: string,
  turn: string,
): Promise<void> {
  await tryClient(`${queuePath(channelId)}/alive`, {
    method: "POST",
    body: { turn },
  });
}

/** Le chemin du résumé porté à ce sujet. */
function summaryPath(channelId: string) {
  return `/api/channels/${encodeURIComponent(channelId)}/summary`;
}

/**
 * Escouade (#507, spec 15 §4) : le résumé du sujet `from`, porté en tête du sujet qui vient d'être
 * créé, avant son premier tour. Le serveur demande le résumé au modèle, 20 secondes au plus ; sans
 * réponse, sans clé ou en erreur, le sujet commence sans lui, et le serveur le garde pour le dire.
 */
export function carrySummaryMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      channelId: string;
      from: string;
    }): Promise<CarriedSummaryWire> =>
      client(summaryPath(variables.channelId), "summary", {
        method: "POST",
        body: { from: variables.from },
        fallback: t(
          "Le résumé du sujet précédent n'a pas pu être repris.",
          "Couldn't pick up the previous topic.",
        ),
      }),
    onSuccess: (_summary, variables) =>
      queryClient.invalidateQueries({
        queryKey: channelKeys.summary(variables.channelId),
      }),
    /*
     * Le sujet s'ouvre quand même, sans résumé, et l'écran doit le dire (spec 15 §4). Le serveur n'a
     * rien gardé à relire : l'onglet garde le fait lui-même, sous une clé à lui
     * (`carryFailedQueryOptions`).
     */
    onError: (_error, variables) => {
      queryClient.setQueryData(
        channelKeys.carryFailed(variables.channelId),
        true,
      );
    },
  });
}

/**
 * Escouade (#507) : Retirer. Le texte du résumé quitte les tours suivants du sujet ; la phrase du
 * contenu extérieur, s'il y en avait une, reste.
 */
export function removeCarriedSummaryMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (channelId: string): Promise<CarriedSummaryWire> =>
      client(`${summaryPath(channelId)}/remove`, "summary", {
        method: "POST",
        fallback: t(
          "Le résumé n'a pas pu être retiré. Réessayez.",
          "Couldn't remove the summary. Try again.",
        ),
      }),
    onSuccess: (_summary, channelId) =>
      queryClient.invalidateQueries({
        queryKey: channelKeys.summary(channelId),
      }),
  });
}
