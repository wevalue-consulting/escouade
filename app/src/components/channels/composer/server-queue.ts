// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  type ClaimWire,
  messagesReunis,
  type QueuedAttachmentWire,
  type QueuedMessageWire,
  type QueueWire,
  TAB_TURN_HEARTBEAT_MS,
} from "@openbot/shared/file-d-attente";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { attachmentUrl, classifyAttachment } from "@/lib/channels/attachments";
import {
  claimQueue,
  finishQueueClaim,
  handOverMessage,
  queueMessageMutationOptions,
  removeQueuedMessageMutationOptions,
  withdrawMessage,
} from "@/lib/channels/mutations";
import {
  channelQueueQueryOptions,
  QUEUE_REREAD_WHILE_WORKING_MS,
} from "@/lib/channels/queries";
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
 * Hors ligne, la file de l'onglet garde son rôle (#555) : le serveur ne peut rien recevoir. Au retour
 * du réseau, ce qui a été écrit lui est remis (`handOver`, `hand-over.ts`, #2116).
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
  /** Les lignes prises ne se retirent plus. La file relue dira si elles lui sont revenues. */
  reconciling?: boolean;
  /** Met un message en attente. Lève sur un refus, que la zone de saisie dit en rendant les mots. */
  add: (draft: ComposerDraft) => Promise<void>;
  /**
   * Escouade (#2116) : remet un message écrit hors ligne, sous son identifiant. Se refait sans
   * risque : le serveur n'en garde qu'un. Lève sur un refus, ou quand la réponse n'est pas venue.
   */
  handOver?: (message: QueuedMessage) => Promise<void>;
  /** Escouade (#2116) : retire un message peut-être arrivé. Se redemande jusqu'à une réponse. */
  withdraw?: (id: string) => Promise<void>;
  /** Escouade (#2116) : relit la file, pour une conversation que la personne a quittée. */
  reread?: () => Promise<QueueWire>;
  /**
   * Escouade (#2116) : la file telle qu'elle est maintenant. `messages` est celle du dernier rendu, qui
   * peut ne pas montrer encore un message que le serveur vient d'accepter.
   */
  latest?: () => QueueWire | undefined;
  /** **Retirer**, tant qu'il attend. Lève s'il est parti entre-temps, refus que l'écran dit. */
  remove: (id: string) => Promise<void>;
  /** Prend ce qui attend pour un seul tour, ou rien. */
  claim: (confirmation?: string) => Promise<ClaimWire | null>;
  confirmation?: string;
  /** Le tour de la prise est parti (`true`) ou a échoué : la prise s'efface ou revient en file. */
  finish: (claim: ClaimWire, settled: boolean) => Promise<void>;
};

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
  const session = outboxSession();
  const newTurn = options.newTurn ?? newId;
  const beat = options.beat ?? ((run: () => void) => beatTurn(run));
  let chain: Promise<unknown> = Promise.resolve();
  let current: { channelId: string; turn: string } | undefined;
  let stopBeat: (() => void) | undefined;
  let beatWaiting = false;
  const next = (signal: () => Promise<unknown>) => {
    // #1101 : un battement ou une fin de tour a pu attendre une réponse
    // du serveur jusque dans la session suivante.
    chain = chain
      .then(() => (session === outboxSession() ? signal() : undefined))
      .catch(() => undefined);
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

export function attachmentIdsOf(attachments: readonly Attachment[]): string[] {
  return attachments.flatMap((attachment) => attachmentIdOf(attachment) ?? []);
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
  // Après une lecture ambiguë, redemander la restitution, jamais le tour.
  // Le serveur ne touche qu'aux lignes encore « sent » sous ce messageId.
  // La restitution peut elle-même notifier la file. En cas de coupure répétée,
  // limiter les tentatives au rythme de la relecture périodique.
  const release = queue.data?.release;
  const releasing = useRef<{ messageId: string; retryAt: number } | null>(null);
  useEffect(() => {
    if (
      !enabled ||
      !release?.checks ||
      release.session !== outboxSession() ||
      (releasing.current?.messageId === release.messageId &&
        performance.now() < releasing.current.retryAt)
    )
      return;
    const { messageId } = release;
    const attempt = { messageId, retryAt: Infinity };
    releasing.current = attempt;
    void (async () => {
      try {
        const confirmed = await finishQueueClaim(channelId, messageId, false);
        if (!confirmed || release.session !== outboxSession()) return;
        const key = channelQueueQueryOptions(channelId).queryKey;
        if (queryClient.getQueryData(key)?.release?.messageId !== messageId)
          return;
        // La prise reste invisible jusqu'à la lecture postérieure à l'accusé.
        const filters = { queryKey: key };
        await queryClient.cancelQueries(filters);
        if (release.session !== outboxSession()) return;
        queryClient.setQueryData(key, (current) =>
          current?.release?.messageId === messageId
            ? { messages: current.messages, working: current.working }
            : current,
        );
        await queryClient.invalidateQueries(filters);
      } finally {
        attempt.retryAt = performance.now() + QUEUE_REREAD_WHILE_WORKING_MS;
      }
    })();
  }, [channelId, enabled, queryClient, release]);

  /*
   * Sans première lecture (un serveur sans cette route), la file de l'onglet garde son rôle.
   * Si une relecture échoue, l'ancienne file reste utile : une prise peut attendre la confirmation
   * de sa restitution et les ajouts doivent rester derrière elle.
   */
  if (!enabled || !Array.isArray(queue.data?.messages)) return undefined;
  // #1103 : garder les lignes de la prise dans leur état « sent », invisible et non
  // retirable. Le serveur ne renvoie que « pending » et « read » à la lecture.
  // Sans accusé de restitution, une lecture vide ne suffit pas à lever la marque.
  const remember = (claim: ClaimWire, uncertain = false) => {
    const ids = new Set(claim.messages.map((message) => message.id));
    queryClient.setQueryData(
      options.queryKey,
      (current) =>
        current && {
          ...current,
          ...(uncertain && {
            release: { messageId: claim.messageId, session, checks: 0 },
          }),
          messages: [
            ...claim.messages,
            ...current.messages.filter((message) => !ids.has(message.id)),
          ],
        },
    );
  };
  const { messages, read } = ceQueMontreLaFile(queue.data.messages);
  return {
    messages,
    read,
    working: queue.data.working,
    ...(queue.data.confirmation && { confirmation: queue.data.confirmation }),
    reconciling: queue.data.messages.some((m) => m.state === "sent"),
    add: async (draft) => {
      await add.mutateAsync({
        channelId,
        threadId,
        text: draft.text,
        commandIds: draft.commandIds,
        attachmentIds: attachmentIdsOf(draft.attachments),
      });
    },
    handOver: async (message) => {
      if (session !== outboxSession()) return;
      const received = await handOverMessage({
        channelId,
        threadId,
        id: message.id,
        text: message.text,
        commandIds: message.commandIds,
        attachmentIds: attachmentIdsOf(message.attachments),
      });
      if (session !== outboxSession()) return;
      // À l'écran tout de suite : l'onglet lâche le sien dès cette réponse.
      await queryClient.cancelQueries(filters);
      if (session !== outboxSession()) return;
      if (received)
        queryClient.setQueryData(options.queryKey, (current) =>
          !current || current.messages.some(({ id }) => id === received.id)
            ? current
            : { ...current, messages: [...current.messages, received] },
        );
      const read = queryClient.invalidateQueries(filters);
      // Déjà parti : la relecture dit si son tour tourne, avant que la suite ne parte.
      if (!received) await read;
    },
    withdraw: async (id) => {
      if (session !== outboxSession()) return;
      await withdrawMessage(channelId, id);
      if (session !== outboxSession()) return;
      await queryClient.cancelQueries(filters);
      if (session !== outboxSession()) return;
      queryClient.setQueryData(
        options.queryKey,
        (current) =>
          current && {
            ...current,
            messages: current.messages.filter((message) => message.id !== id),
          },
      );
      void queryClient.invalidateQueries(filters);
    },
    latest: () => queryClient.getQueryData(options.queryKey),
    reread: () => queryClient.fetchQuery({ ...options, staleTime: 0 }),
    remove: async (id) => {
      await remove.mutateAsync({ channelId, id });
    },
    claim: async (confirmation) => {
      if (session !== outboxSession()) return null;
      const claimed = await claimQueue(channelId, confirmation);
      if (session !== outboxSession()) return null;
      if (!claimed) {
        // Un autre onglet a pu les prendre, ou un tour commencer entre-temps.
        await queryClient.invalidateQueries(filters);
        return null;
      }
      // Une lecture partie avant la prise ne doit pas rendre ces lignes retirables.
      const reading = queryClient.isFetching(filters) > 0;
      await queryClient.cancelQueries(filters);
      if (session !== outboxSession()) return null;
      remember(claimed);
      // La lecture annulée pouvait aussi annoncer un ajout pendant la prise.
      if (reading) void queryClient.invalidateQueries(filters);
      return claimed;
    },
    finish: async (claim, settled) => {
      if (session !== outboxSession()) return;
      const confirmed = await finishQueueClaim(
        channelId,
        claim.messageId,
        settled,
      );
      if (session !== outboxSession()) return;
      // Un évènement pendant le tour a pu effacer la prise. Après un échec,
      // seule une lecture postérieure à la restitution fait foi : hors ligne,
      // invalidateQueries peut se résoudre sans avoir obtenu la réponse.
      if (!settled) {
        await queryClient.cancelQueries(filters);
        if (session !== outboxSession()) return;
        remember(claim, !confirmed);
      }
      await queryClient.invalidateQueries(filters);
    },
  };
}
