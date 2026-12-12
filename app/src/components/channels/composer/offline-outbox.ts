// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { forgetFollowUp } from "@/lib/channels/follow-up";
import { isOnline } from "@/lib/online";
import type { QueuedMessage } from "./queue";

/**
 * Escouade (#555) : les messages écrits hors ligne dans une conversation que la personne a quittée.
 *
 * Hors ligne, un message envoyé attend dans la file de sa conversation (`conversation-view.tsx`),
 * et part au retour du réseau. Mais la vue de la conversation se démonte quand la personne en ouvre
 * une autre (`ChannelChat` a pour clé l'id de la conversation), et la file passait avec elle : le
 * message était perdu sans bruit. La vue qui se démonte lui confie donc ce qui attend encore le
 * réseau, avec la façon de l'envoyer dans sa conversation : le chemin d'envoi de cette conversation,
 * le même que celui de la zone de saisie, jamais un second. Au retour du réseau, chaque conversation
 * envoie ses messages, réunis en un seul comme le fait la file, une fois et dans l'ordre.
 *
 * UN SEUL DÉTENTEUR À LA FOIS. Un message est dans la file d'une vue, ou ici, jamais aux deux
 * endroits. La vue qui s'ouvre de nouveau sur sa conversation reprend ce qui attend ici
 * (`waitingIn`, puis `attachConversation`) ; ce qui part d'ici en est retiré avant l'envoi, et la vue
 * qui s'ouvre pendant cet envoi ne le reprend pas.
 *
 * UN ENVOI QUI ÉCHOUE NE SE RELANCE PAS TOUT SEUL, comme dans la file (`heldBack`) : ses messages
 * reviennent à la vue de leur conversation si elle est ouverte, sinon ici, retenus jusqu'à ce que la
 * personne l'ouvre. Un serveur qui refuse tout ne fait donc pas tourner d'envois en boucle.
 *
 * DE LA MÉMOIRE DANS UN ONGLET, comme la file. Fermer ou recharger la page avant le retour du réseau
 * perd ces messages ; rien n'est gardé côté serveur avant l'envoi. Les fichiers joints restent
 * déposés sur le serveur en attendant, comme dans la file, et le ramassage du lendemain reprend
 * ceux d'une page fermée.
 */

/**
 * Envoie ces messages dans leur conversation, et rend ceux à remettre en attente : aucun quand
 * l'envoi a réussi, ceux qu'il portait quand il a échoué.
 */
export type OutboxSend = (
  messages: readonly QueuedMessage[],
) => Promise<readonly QueuedMessage[]>;

type Waiting = {
  messages: readonly QueuedMessage[];
  send: OutboxSend;
  /** Un envoi a échoué : ils attendent que la personne rouvre la conversation. */
  held: boolean;
};

const waiting = new Map<string, Waiting>();
/** Les conversations dont les messages partent d'ici en ce moment. */
const sending = new Set<string>();
/** La vue ouverte de chaque conversation : ce qui doit lui revenir si un envoi d'ici échoue. */
const open = new Map<string, (messages: readonly QueuedMessage[]) => void>();
/**
 * La session de l'onglet. La déconnexion en ouvre une autre (`forgetOfflineOutbox`), et ce qui
 * arrive ensuite de la précédente est écarté : la vue d'une conversation encore ouverte au moment
 * de la déconnexion se démonte après elle, et un envoi encore en route peut échouer après elle.
 * Sans cela, l'un comme l'autre redéposerait ici ce que la déconnexion venait d'oublier.
 */
let session = 0;
const sessionListeners = new Set<() => void>();

/** Les vues relisent la session à la fermeture puis à la reconnexion. */
export function notifySession() {
  for (const listener of sessionListeners) listener();
}

export function subscribeSession(listener: () => void) {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

/**
 * Écoute le retour du réseau sur la fenêtre d'aujourd'hui. Une même fonction n'est inscrite qu'une
 * fois par fenêtre : la rappeler à chaque dépôt ne double rien.
 */
function listen() {
  if (typeof window === "undefined") return;
  window.addEventListener("online", flush);
}

/** Le réseau est là : chaque conversation qui n'est pas retenue envoie ce qui l'attend. */
function flush() {
  if (!isOnline()) return;
  for (const [channelId, entry] of waiting) {
    if (entry.held) continue;
    // Retiré avant l'envoi : une vue qui s'ouvre pendant ne le reprend pas, et rien ne part deux fois.
    waiting.delete(channelId);
    sending.add(channelId);
    const from = session;
    void entry
      .send(entry.messages)
      .catch(() => entry.messages)
      .then((back) => {
        if (from !== session) return;
        sending.delete(channelId);
        giveBack(channelId, back, entry.send);
      });
  }
}

/**
 * Un envoi raté rend ses messages : à la vue ouverte de leur conversation s'il y en a une, sinon
 * ici, retenus jusqu'à ce que la personne l'ouvre.
 */
function giveBack(
  channelId: string,
  back: readonly QueuedMessage[],
  send: OutboxSend,
) {
  if (back.length === 0) return;
  const restore = open.get(channelId);
  if (restore) {
    restore(back);
    return;
  }
  const later = waiting.get(channelId);
  waiting.set(channelId, {
    messages: later ? [...back, ...later.messages] : back,
    send: later?.send ?? send,
    held: true,
  });
}

/**
 * Un envoi parti de la vue elle-même a échoué après que la personne l'a quittée : ce qu'il portait
 * d'écrit hors ligne revient ici, retenu, ou à la vue de sa conversation si elle est de nouveau
 * ouverte. Sans cela, il revenait à une vue fermée, et se perdait sans bruit.
 */
export function giveBackFailedSend(
  channelId: string,
  messages: readonly QueuedMessage[],
  send: OutboxSend,
  from: number,
): void {
  if (from !== session) return;
  giveBack(channelId, messages, send);
}

/**
 * La vue d'une conversation se démonte avec des messages écrits hors ligne, qui attendent le réseau
 * ou qu'un envoi raté a retenus (`held`). Ils attendent ici, et partent au retour du réseau, sauf
 * ceux retenus. `from` est la session de la vue (`outboxSession`, lue à son montage) : une vue
 * ouverte avant la déconnexion ne dépose plus rien.
 */
export function leaveOffline(
  channelId: string,
  messages: readonly QueuedMessage[],
  send: OutboxSend,
  held: boolean,
  from: number,
): void {
  if (from !== session || messages.length === 0) return;
  const earlier = waiting.get(channelId);
  waiting.set(channelId, {
    messages: earlier ? [...earlier.messages, ...messages] : messages,
    send,
    held: held || (earlier?.held ?? false),
  });
  listen();
  flush();
}

/**
 * Ce qui attend ici pour cette conversation, sans le retirer : la file de la vue qui s'ouvre part de
 * là. Lu dans l'initialisation de l'état, que React peut appeler deux fois ; `attachConversation` le
 * retire ensuite, dans un effet. Rien pendant qu'un envoi d'ici est en cours.
 */
export function waitingIn(
  channelId: string,
): { messages: readonly QueuedMessage[]; held: boolean } | undefined {
  if (sending.has(channelId)) return undefined;
  const entry = waiting.get(channelId);
  return entry ? { messages: entry.messages, held: entry.held } : undefined;
}

/**
 * La vue de cette conversation est ouverte : elle détient désormais ce qu'elle a lu avec
 * `waitingIn`, et reçoit ce que rendrait un envoi d'ici qui échoue. Rend de quoi se détacher.
 */
export function attachConversation(
  channelId: string,
  restore: (messages: readonly QueuedMessage[]) => void,
): () => void {
  waiting.delete(channelId);
  open.set(channelId, restore);
  return () => {
    if (open.get(channelId) === restore) open.delete(channelId);
  };
}

/** La session de l'onglet, que la vue d'une conversation lit à son montage. Voir `session`. */
export function outboxSession(): number {
  return session;
}

/**
 * Oublie tout ce qui attend, et ouvre une autre session : à la déconnexion
 * (`signOutMutationOptions`), pour que rien d'une personne ne reste dans l'onglet ni ne parte après
 * elle, et entre deux tests. Les fichiers joints restent déposés, et le ramassage du lendemain les
 * reprend.
 */
export function forgetOfflineOutbox(): void {
  session += 1;
  forgetFollowUp();
  if (typeof window !== "undefined")
    window.removeEventListener("online", flush);
  waiting.clear();
  sending.clear();
  open.clear();
  notifySession();
}
