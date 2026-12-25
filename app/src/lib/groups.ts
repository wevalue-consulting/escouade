import type { TexteLu } from "@openbot/shared/textes-lus";
import {
  type Mutation,
  mutationOptions,
  type QueryClient,
  queryOptions,
  useMutationState,
} from "@tanstack/react-query";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { answerPersonQuestionMutationOptions } from "@/lib/approvals";
import { sessionMutationOptions } from "@/lib/auth/session-mutation";
import {
  type AgentChannel,
  channelKeys,
  channelReadDenied,
} from "@/lib/channels/queries";
import { client, failureOf, tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";

/** One line of a group conversation: a person's message (`agentId` null) or one Bot's reply. */
export type GroupMessage = {
  id: string;
  channelId: string;
  /** Who sent it, for a person's line; whose run it was, for a Bot's. */
  ownerUserId: string;
  agentId: string | null;
  text: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed";
  createdAt: string;
  /** Why a waiting Bot is waiting, when it is. */
  reason?: string;
  /**
   * Escouade (#1873) : la personne a répondu à ce que cette ligne attendait, et la réponse du collègue
   * IA doit encore arriver. Plus rien n'est à valider ici.
   */
  answering?: boolean;
  /** For an answer relayed from another Bot through `message_bot`: which Bot answered. */
  answeredBy?: string;
  /** A Team Bot asking the person whose turn it was to use their own account. */
  consent?: { botId: string; serverId: string };
  /** Escouade (#1787) : les versions de Légifrance que cette réponse cite, lues ou vérifiées. */
  textes?: TexteLu[];
};
export type GroupPerson = {
  userId: string;
  email: string;
  name: string | null;
  /** Made the group; the one who may take others out of it. */
  creator: boolean;
};
export type GroupBot = { id: string; name: string };
/**
 * Escouade (#944) : pourquoi le groupe est en lecture seule, tel que le serveur le dit
 * (`GroupReadOnlyReason`, `server/src/channels/group-service.ts`).
 */
export type GroupReadOnlyReason =
  | "service_retired"
  | "no_common_service"
  | "left_service";
export type GroupConversation = {
  service?: string | null;
  readOnly?: boolean;
  /** Seulement en lecture seule. */
  readOnlyReason?: GroupReadOnlyReason;
  bots: GroupBot[];
  people: GroupPerson[];
  messages: GroupMessage[];
};

export const groupKeys = {
  details: () => ["groups"] as const,
  detail: (channelId: string) => ["groups", channelId] as const,
  /**
   * Escouade (#556) : ce que la personne envoie au groupe, message ou réponse à une question, tant
   * que ce n'est pas dans la conversation. Des clés d'envoi (mutations), pas de lecture : rien ne
   * les invalide. Elles laissent l'écran du groupe retrouver un envoi parti d'un autre écran, ou
   * d'une vue du groupe fermée depuis (`useOutgoingGroupLines`).
   */
  outgoing: (channelId: string) => ["groups", channelId, "outgoing"] as const,
  // #1098 : à la déconnexion, changer de clé détache aussi l'observateur. Sinon un
  // nouveau rendu pourrait remplacer la fonction d'un envoi suspendu par celle du compte suivant.
  send: (channelId: string) =>
    ["groups", channelId, "outgoing", outboxSession(), "message"] as const,
  answer: (channelId: string) =>
    ["groups", channelId, "outgoing", outboxSession(), "answer"] as const,
};

/**
 * The shared transcript. Bot turns run on the server with nobody's browser attached, so the page
 * polls while a turn is still owed an answer and stops once every Bot has spoken.
 */
export function groupQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: groupKeys.detail(channelId),
    queryFn: async (): Promise<GroupConversation | null> => {
      const response = await tryClient(
        `/api/groups/${encodeURIComponent(channelId)}`,
      );
      // #1276. Un refus remplace le fil et ses membres en cache. Une panne
      // reste une erreur temporaire, avec la reprise habituelle de la lecture.
      if (channelReadDenied(response)) return null;
      if (!response.ok)
        throw await failureOf(
          response,
          t(
            "Cette conversation de groupe n'a pas pu être chargée.",
            "This group conversation could not be loaded.",
          ),
        );
      return (await response.json()) as GroupConversation;
    },
    // Escouade (#1873) : une ligne en attente apprend du serveur que l'action est faite. Elle est relue
    // au rythme de la boîte des validations, que ce groupe relit déjà.
    refetchInterval: (query) =>
      groupWorking(query.state.data?.messages ?? []) ||
      awaitingFirstReply(query.state.data)
        ? 1_500
        : (query.state.data?.messages ?? []).some(
              ({ status }) => status === "waiting",
            )
          ? 10_000
          : false,
  });
}

/** A Bot is answering in this group: one of its lines is still being written. */
export function groupWorking(messages: readonly GroupMessage[]): boolean {
  return messages.some(
    (message) => message.status === "running" || message.status === "queued",
  );
}

/**
 * Escouade (#425) : les messages de personnes qu'aucun tour n'a encore lus, pendant qu'un collègue
 * IA travaille.
 *
 * Le serveur accepte un message pendant un tour et met son tour en file (`group.ts`, `send`). Les
 * tours passent un par un, dans l'ordre de la file, et chaque collègue IA lit la conversation au
 * début du sien : un message écrit pendant un tour attend le tour suivant, le sien. Ce tour commence
 * quand la première ligne d'un collègue IA qui lui répond paraît, sous l'identifiant
 * `<message>:<collègue IA>` (`runBot`). La réponse à une question suit la même règle, sous
 * l'identifiant `person-response:<question>`.
 *
 * Lu à rebours : on s'arrête au dernier message dont le tour a commencé. Les tours suivent l'ordre
 * de la file, donc un message plus ancien que lui n'attend plus, même sans ligne à lui (un tour que
 * le serveur a abandonné). Et rien n'attend quand aucun collègue IA ne travaille : un message sans
 * ligne dans une conversation au repos n'est pas « En attente » pour toujours, et un message envoyé
 * au repos ne l'est pas le temps que son tour commence.
 */
export function waitingForTurn(
  messages: readonly GroupMessage[],
): ReadonlySet<string> {
  const waiting = new Set<string>();
  if (!groupWorking(messages)) return waiting;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message === undefined || message.agentId !== null) continue;
    const turn = `${message.id}:`;
    if (
      messages.some((line) => line.agentId !== null && line.id.startsWith(turn))
    )
      break;
    waiting.add(message.id);
  }
  return waiting;
}

/**
 * The last line is still a person's: the server has queued it but no Bot has started yet. Bounded,
 * so a turn the server gave up on before any Bot started does not poll for ever.
 */
function awaitingFirstReply(data: GroupConversation | null | undefined) {
  const last = data?.messages.at(-1);
  return (
    last !== undefined &&
    last.agentId === null &&
    Date.now() - Date.parse(last.createdAt) < 10 * 60_000
  );
}

/** A message the person posts to the group; `id` is the one its line will have there. */
export type GroupMessageInput = {
  id: string;
  text: string;
  agentId: string | null;
};

/**
 * Escouade (#556) : HORS LIGNE, L'ENVOI ATTEND LE RÉSEAU, PUIS PART UNE FOIS. TanStack Query met en
 * pause un envoi lancé hors ligne (`networkMode` par défaut) et le reprend une seule fois au retour
 * du réseau, même si l'écran du groupe s'est fermé entre-temps : un envoi en pause n'est jamais
 * retiré du cache. Le serveur, lui, ne garde qu'une ligne par `id`. La clé (`groupKeys.send`) est ce
 * qui le laisse voir, en attente, sur l'écran du groupe.
 */
export function sendGroupMessageMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const session = outboxSession();
  return mutationOptions({
    mutationKey: groupKeys.send(channelId),
    mutationFn: async (input: GroupMessageInput) => {
      // #1098 : le réseau peut revenir après la fermeture de cette session.
      if (session !== outboxSession()) return;
      await client(`/api/groups/${encodeURIComponent(channelId)}`, {
        method: "POST",
        body: input,
        fallback: t(
          "Votre message n'a pas pu être envoyé au groupe.",
          "Your message could not be sent to the group.",
        ),
      });
    },
    onSettled: () => {
      if (session !== outboxSession()) return;
      return queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
    },
  });
}

/**
 * Answer a Bot's question in the group. The server posts the answer to the group and runs the Bot
 * that asked on it (`approvals/questions.ts`), so the group is read again once it is in.
 *
 * Escouade (#556) : la même réponse que partout ailleurs, sous une clé du groupe, pour que l'écran
 * du groupe la montre en attente comme un message (`useOutgoingGroupLines`). Hors ligne, elle
 * attend le réseau de la même façon.
 */
export function answerGroupQuestionMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const session = outboxSession();
  const answer = answerPersonQuestionMutationOptions(queryClient);
  return mutationOptions({
    ...answer,
    mutationKey: groupKeys.answer(channelId),
    mutationFn: async (input, context) => {
      if (session !== outboxSession()) return false;
      return answer.mutationFn?.(input, context) ?? false;
    },
    onSuccess: (...args) => {
      // Ne pas fermer une question du compte suivant si la réponse revient tard.
      if (session !== outboxSession()) return;
      return answer.onSuccess?.(...args);
    },
    onSettled: () => {
      if (session !== outboxSession()) return;
      return queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
    },
  });
}

/**
 * The id the server gives an answer's line in the group (`approvals/questions.ts`), so a waiting
 * answer is not drawn twice once its line has arrived.
 */
export function groupAnswerLineId(questionId: string): string {
  return `person-response:${questionId}`;
}

/** Escouade (#556) : une ligne de la personne qui n'est pas encore dans la conversation du groupe. */
export type OutgoingGroupLine = {
  /** The id its line will have in the group once it is there. */
  id: string;
  text: string;
  /** Rien n'est parti : l'envoi est en pause jusqu'au retour du réseau. */
  waitingForNetwork: boolean;
};

/** One line from a send or an answer still in flight, read off the mutation that carries it. */
function outgoingLine(
  mutation: Mutation<unknown, Error, unknown, unknown>,
): OutgoingGroupLine {
  const waitingForNetwork = mutation.state.isPaused;
  if (mutation.options.mutationKey?.at(-1) === "answer") {
    const answer = mutation.state.variables as { id: string; response: string };
    return {
      id: groupAnswerLineId(answer.id),
      text: answer.response,
      waitingForNetwork,
    };
  }
  const message = mutation.state.variables as GroupMessageInput;
  return { id: message.id, text: message.text, waitingForNetwork };
}

/**
 * Escouade (#556) : ce que la personne a envoyé à ce groupe et qui n'y est pas encore, dans l'ordre
 * d'envoi. Lu dans le cache des envois, pas sur l'envoi d'un seul écran : un message écrit hors
 * ligne reste visible quand la personne quitte le groupe et y revient avant le retour du réseau.
 */
export function useOutgoingGroupLines(channelId: string): OutgoingGroupLine[] {
  return useMutationState({
    filters: {
      mutationKey: groupKeys.outgoing(channelId),
      status: "pending",
      // Relire la session même si l'écran est encore monté quand la déconnexion finit.
      predicate: (mutation) =>
        mutation.options.mutationKey?.at(-2) === outboxSession(),
    },
    select: outgoingLine,
  });
}

/** Start a group; the Bots answer in the order given. */
export function createGroupMutationOptions(queryClient: QueryClient) {
  return sessionMutationOptions({
    mutationFn: async (input: {
      agentIds: string[];
      service?: string;
    }): Promise<AgentChannel> => {
      const response = await client("/api/groups", {
        method: "POST",
        body: input,
        fallback: t(
          "Le groupe n'a pas pu être créé.",
          "The group could not be started.",
        ),
      });
      return ((await response.json()) as { channel: AgentChannel }).channel;
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
  });
}

/** Add a person who has signed in here to a group this person is in. */
export function addGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return sessionMutationOptions({
    mutationFn: async (email: string) => {
      await client(`/api/groups/${encodeURIComponent(channelId)}/members`, {
        method: "POST",
        body: { email },
        fallback: t(
          "Cette personne n'a pas pu être ajoutée.",
          "That person could not be added.",
        ),
      });
    },
    // So the list of people shows them straight away.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
}

/** Leave a group, or (its creator) take someone else out of it. */
export function removeGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return sessionMutationOptions({
    mutationFn: async (userId: string) => {
      await client(
        `/api/groups/${encodeURIComponent(channelId)}/members/${encodeURIComponent(userId)}`,
        {
          method: "DELETE",
          fallback: t(
            "Cette personne n'a pas pu être retirée.",
            "That person could not be removed.",
          ),
        },
      );
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}
