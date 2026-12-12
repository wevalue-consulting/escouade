// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  type ClaimWire,
  messagesReunis,
  type QueuedAttachmentWire,
  type QueuedMessageWire,
  TAB_TURN_HEARTBEAT_MS,
} from "@openbot/shared/file-d-attente";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { attachmentUrl, classifyAttachment } from "@/lib/channels/attachments";
import {
  claimQueue,
  finishQueueClaim,
  queueMessageMutationOptions,
  removeQueuedMessageMutationOptions,
} from "@/lib/channels/mutations";
import { channelQueueQueryOptions } from "@/lib/channels/queries";
import { newId } from "@/lib/new-id";
import type { ComposerDraft } from "./draft";
import { outboxSession } from "./offline-outbox";
import type { QueuedMessage } from "./queue";

/**
 * Escouade (#427, spec 14 §1) : la file des messages écrits pendant un tour, gardée sur le serveur.
 *
 * Elle remplace, en ligne, la file de l'onglet (`queue.ts`) : un message écrit pendant un tour part
 * tout de suite au serveur, qui le garde jusqu'à la fin du tour. Il survit donc au rechargement et
 * au changement de conversation, et se voit d'un autre onglet ou d'un autre appareil : l'affichage
 * est celui du serveur, relu quand la WebSocket des conversations dit que la file a changé.
 *
 * Hors ligne, la file de l'onglet garde son rôle (#555) : le serveur ne peut rien recevoir, et
 * `offline-outbox.ts` envoie ce qui a été écrit au retour du réseau.
 */
export type ServerQueue = {
  /** Ce qui attend, dans l'ordre d'arrivée, tel que le transcript le dessine. */
  messages: readonly QueuedMessage[];
  /**
   * Escouade (#428) : les messages que le collègue IA a lus entre deux pas. Ils sont dans la
   * conversation, à leur place, sous le même identifiant ; le transcript y pose 👀. Absent : aucun.
   */
  read?: readonly string[];
  /** Le serveur sait qu'un tour tourne : celui de cet onglet, d'un autre, ou du serveur. */
  working: boolean;
  /** Met un message en attente. Lève sur un refus, que la zone de saisie dit en rendant les mots. */
  add: (draft: ComposerDraft) => Promise<void>;
  /** **Retirer**, tant qu'il attend. Lève s'il est parti entre-temps, refus que l'écran dit. */
  remove: (id: string) => Promise<void>;
  /** Prend ce qui attend pour un seul tour, ou rien. */
  claim: () => Promise<ServerClaim | null>;
  /** Le tour de la prise est parti (`true`) ou a échoué : la prise s'efface ou revient en file. */
  finish: (messageId: string, settled: boolean) => Promise<void>;
};

export type ServerClaim = { messageId: string; draft: ComposerDraft };

/**
 * Le battement du tour de cet onglet, du premier tour au dernier (`channel-chat.tsx`, `takeTurn`) :
 * `beat` toutes les {@link TAB_TURN_HEARTBEAT_MS}. Le serveur tient le fil « au travail » tant
 * qu'il l'entend ; un onglet rechargé ou fermé en plein tour se tait, et la file part sans lui. Rend
 * l'arrêt du battement.
 */
export function beatTurn(
  beat: () => void,
  timers: {
    every: (run: () => void, ms: number) => unknown;
    stop: (handle: unknown) => void;
  } = {
    every: (run, ms) => setInterval(run, ms),
    stop: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  },
): () => void {
  const handle = timers.every(beat, TAB_TURN_HEARTBEAT_MS);
  return () => timers.stop(handle);
}

/** Ce que les signaux du tour d'un onglet envoient au serveur (`lib/channels/mutations.ts`). */
export type TabTurnSend = {
  busy: (channelId: string, busy: boolean, turn: string) => Promise<unknown>;
  alive: (channelId: string, turn: string) => Promise<unknown>;
};

/**
 * Les signaux du tour de cet onglet (`channel-chat.tsx`, `takeTurn`) : « travaille » au premier
 * tour, le battement ({@link beatTurn}), « a fini » au dernier.
 *
 * - **Sous un nom à lui.** Chaque tour tire un identifiant, redit par chaque signal : le serveur
 *   tient une échéance par tour (`recordTurnState`), et la fin de celui-ci ne retire que la sienne,
 *   jamais celle d'un tour du serveur qui tourne en même temps.
 * - **Dans l'ordre.** Chaque signal part quand le précédent a eu sa réponse, ou son échec : partis
 *   ensemble, « a fini » pouvait arriver avant « travaille », ou un battement après « a fini », et
 *   le serveur gardait le fil « au travail » jusqu'à la fin de la fenêtre de l'onglet.
 * - **Un battement à la fois.** Un battement qui attend encore son tour dans la file des signaux
 *   (le serveur lent à répondre) n'en appelle pas un second : il redit déjà la même chose.
 */
export function tabTurnSignals(
  send: TabTurnSend,
  options: {
    newTurn?: () => string;
    beat?: (beat: () => void) => () => void;
  } = {},
): { start: (channelId: string) => void; end: () => void } {
  const newTurn = options.newTurn ?? newId;
  const beat = options.beat ?? ((run: () => void) => beatTurn(run));
  let chain: Promise<unknown> = Promise.resolve();
  let current: { channelId: string; turn: string } | undefined;
  let stopBeat: (() => void) | undefined;
  let beatWaiting = false;
  const next = (signal: () => Promise<unknown>) => {
    chain = chain.then(signal).catch(() => undefined);
  };
  return {
    start(channelId) {
      stopBeat?.();
      const turn = { channelId, turn: newTurn() };
      current = turn;
      next(() => send.busy(turn.channelId, true, turn.turn));
      stopBeat = beat(() => {
        if (beatWaiting) return;
        beatWaiting = true;
        next(() => {
          beatWaiting = false;
          return send.alive(turn.channelId, turn.turn);
        });
      });
    },
    end() {
      stopBeat?.();
      stopBeat = undefined;
      const turn = current;
      current = undefined;
      if (turn) next(() => send.busy(turn.channelId, false, turn.turn));
    },
  };
}

/** Une pièce jointe gardée, sous la forme que la zone de saisie lui donne après l'envoi. */
export function queuedAttachment(file: QueuedAttachmentWire): Attachment {
  return {
    id: file.id,
    type: classifyAttachment(file.mimeType) === "image" ? "image" : "document",
    source: {
      type: "url",
      value: attachmentUrl(file.id),
      mimeType: file.mimeType,
    },
    filename: file.name,
    size: file.sizeBytes,
    status: "ready",
    metadata: { attachmentId: file.id, filename: file.name },
  };
}

export function queuedMessage(message: QueuedMessageWire): QueuedMessage {
  return {
    id: message.id,
    text: message.text,
    commandIds: message.commandIds,
    attachments: message.attachments.map(queuedAttachment),
  };
}

/**
 * Escouade (#428) : la file telle que l'écran la montre. « En attente » ne montre que ce qui attend :
 * un message lu entre deux pas est déjà dans la conversation, à sa place. Un message pris pour le
 * tour suivant (« envoyé ») n'est pas rendu par le serveur.
 */
export function ceQueMontreLaFile(messages: readonly QueuedMessageWire[]): {
  messages: QueuedMessage[];
  read: string[];
} {
  return {
    messages: messages
      .filter((message) => message.state === "pending")
      .map(queuedMessage),
    read: messages
      .filter((message) => message.state === "read")
      .map((message) => message.id),
  };
}

/**
 * Les messages d'une prise en un seul message, comme la file de l'onglet le faisait
 * (`joinQueued`) : leurs mots dans l'ordre, leurs pièces jointes, chaque compétence une fois, sous
 * l'identifiant de la prise.
 */
export function claimedDraft(claimed: ClaimWire): ComposerDraft {
  const joined = messagesReunis(claimed.messages);
  return {
    text: joined.text,
    agentId: null,
    commandIds: joined.commandIds,
    isEmpty: joined.text.length === 0,
    attachments: joined.attachments.map(queuedAttachment),
    messageId: claimed.messageId,
  };
}

function attachmentIdOf(attachment: Attachment): string | null {
  const id = (attachment.metadata as { attachmentId?: unknown } | undefined)
    ?.attachmentId;
  return typeof id === "string" ? id : null;
}

/** La file de cette personne dans cette conversation, ou rien quand elle n'en a pas sur le serveur. */
export function useServerQueue(
  channelId: string,
  threadId: string,
  enabled: boolean,
): ServerQueue | undefined {
  const session = outboxSession();
  const queryClient = useQueryClient();
  const options = channelQueueQueryOptions(channelId);
  const queue = useQuery({ ...options, enabled });
  const filters = { queryKey: options.queryKey };
  const add = useMutation(queueMessageMutationOptions(queryClient));
  const remove = useMutation(removeQueuedMessageMutationOptions(queryClient));
  /*
   * Tant que la file n'a pas été lue, ou si elle ne peut pas l'être (un serveur sans cette route,
   * pendant une mise à jour), la file de l'onglet garde son rôle d'avant : un message écrit pendant
   * un tour attend dans cet onglet plutôt que d'être refusé.
   */
  if (!enabled || !queue.isSuccess || !Array.isArray(queue.data?.messages))
    return undefined;
  const { messages, read } = ceQueMontreLaFile(queue.data.messages);
  return {
    messages,
    read,
    working: queue.data.working,
    add: async (draft) => {
      await add.mutateAsync({
        channelId,
        threadId,
        text: draft.text,
        commandIds: draft.commandIds,
        attachmentIds: draft.attachments.flatMap((attachment) => {
          const id = attachmentIdOf(attachment);
          return id ? [id] : [];
        }),
      });
    },
    remove: async (id) => {
      await remove.mutateAsync({ channelId, id });
    },
    claim: async () => {
      if (session !== outboxSession()) return null;
      const claimed = await claimQueue(channelId);
      if (session !== outboxSession()) return null;
      if (!claimed) {
        // Un autre onglet a pu les prendre, ou un tour commencer entre-temps.
        await queryClient.invalidateQueries(filters);
        return null;
      }
      // #1103 : la prise confirme quelles lignes ont quitté la file, même si
      // l'évènement WebSocket manque. Une lecture plus ancienne ne doit pas les
      // rétablir. Plusieurs lignes peuvent avoir les mêmes mots ou partager un tour.
      const sent = new Set(claimed.messages.map((message) => message.id));
      const reading = queryClient.isFetching(filters) > 0;
      await queryClient.cancelQueries(filters);
      if (session !== outboxSession()) return null;
      queryClient.setQueryData(
        options.queryKey,
        (current) =>
          current && {
            ...current,
            messages: current.messages.filter(
              (message) => !sent.has(message.id),
            ),
          },
      );
      // La lecture annulée pouvait aussi annoncer un ajout pendant la prise.
      if (reading) void queryClient.invalidateQueries(filters);
      return { messageId: claimed.messageId, draft: claimedDraft(claimed) };
    },
    finish: async (messageId, settled) => {
      if (session !== outboxSession()) return;
      try {
        await finishQueueClaim(channelId, messageId, settled);
      } finally {
        // Même si l'accusé s'est perdu, le serveur sait si un échec a rendu
        // ces lignes à la file ou si le message est déjà dans l'historique.
        if (session === outboxSession())
          await queryClient.invalidateQueries(filters);
      }
    },
  };
}
