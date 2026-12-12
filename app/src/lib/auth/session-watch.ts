// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  hashKey,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import {
  forgetOfflineOutbox,
  outboxSession,
  subscribeSession,
} from "@/components/channels/composer/offline-outbox";
import { forgetFirstMessages } from "@/components/channels/transcript-messages";
import { forgetPendingStarts } from "@/lib/channels/pending-start";
import { type AuthenticatedUser, authKeys } from "./queries";
import { checkSession } from "./session-mutation";

let channel: BroadcastChannel | undefined;

/** #1098, #1101 : la même purge avant tout départ, y compris vers ProConnect. */
function forgetSessionMessages() {
  forgetOfflineOutbox();
  forgetPendingStarts();
  forgetFirstMessages();
}

// Entre le POST et la fin du départ, /api/me ou un autre onglet peut
// annoncer la révocation. Une reconnexion reste prioritaire sur ce départ.
type SignOut = {
  session: number;
  accepted: boolean;
  notified?: boolean;
  leaveIfRefused?: () => void;
  result?: Promise<void>;
};
const signingOut = new WeakMap<QueryClient, SignOut>();

/**
 * #1120 : une vue ne peut pas adopter la session suivante en se redessinant.
 * Retirer ses champs et ses choix dès la fermeture, sans attendre une relecture
 * de la boîte. Pendant le départ, même un nouveau volet peut lire son ancien cache.
 */
export function useSessionView(): boolean {
  const client = useQueryClient();
  const [opened] = useState(() => {
    const attempt = signingOut.get(client);
    const session = outboxSession();
    return attempt?.session === session &&
      (attempt.accepted || attempt.leaveIfRefused)
      ? null
      : session;
  });
  return (
    useSyncExternalStore(subscribeSession, outboxSession, outboxSession) ===
    opened
  );
}

/** Deux menus de la même page attendent le même POST et le même départ. */
export async function signOutOnce(
  client: QueryClient,
  session: number,
  run: (attempt: { accept: () => void; check: () => void }) => Promise<void>,
) {
  checkSession(session);
  const pending = signingOut.get(client);
  if (pending?.session === session && pending.result) return pending.result;

  const attempt: SignOut = { session, accepted: false };
  signingOut.set(client, attempt);
  const check = () => checkSession(attempt.session);
  try {
    attempt.result = run({
      check,
      accept() {
        check();
        forgetSessionMessages();
        attempt.session = outboxSession();
        attempt.accepted = true;
        // Ne pas rediffuser un signal reçu. Seule la déconnexion traverse
        // les onglets, sans texte ni identifiant de la personne.
        if (attempt.notified) return;
        try {
          channel?.postMessage("signed-out");
        } catch {
          // Une diffusion impossible ne doit pas interrompre le départ vers ProConnect.
        }
      },
    });
    await attempt.result;
  } finally {
    if (signingOut.get(client) === attempt) {
      signingOut.delete(client);
      if (!attempt.accepted && attempt.session === outboxSession())
        attempt.leaveIfRefused?.();
    }
  }
}

/**
 * Un abonnement pour la page entière. Un autre onglet peut fermer la session
 * pendant que cette page attend le réseau. La page de connexion repart avec un
 * cache neuf, même si le compte suivant ouvre exactement la même adresse.
 */
export function watchSession(
  client: QueryClient,
  leave = () => window.location.replace("/sign"),
) {
  const key = authKeys.currentUser();
  const hash = hashKey(key);
  const user = () => client.getQueryData<AuthenticatedUser | null>(key)?.id;
  // Garder le dernier compte connu même si TanStack évince la requête.
  // Une page de connexion sans compte n'a pas à se recharger sur un signal.
  let previous = user();
  let session = outboxSession();
  function localSignOut() {
    const attempt = signingOut.get(client);
    return attempt?.session === outboxSession() ? attempt : undefined;
  }
  function endSession(fromPeer: boolean) {
    const attempt = localSignOut();
    if (attempt) {
      // Un 401 ou un signal ferme les écritures tout de suite. Laisser le
      // POST déjà transmis décider du départ, sauf s'il échoue.
      if (fromPeer) attempt.notified = true;
      if (attempt.accepted || attempt.leaveIfRefused) return;
      forgetSessionMessages();
      attempt.session = outboxSession();
      attempt.leaveIfRefused = leave;
      return;
    }
    if (session !== outboxSession()) return;
    forgetSessionMessages();
    if (previous) leave();
    else session = outboxSession();
  }
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== hash || event.type !== "updated") return;
    if (event.action.type !== "success") return;
    const current = user();
    if (previous !== current) {
      if (current && localSignOut()) {
        // La personne suivante invalide aussi le corps du POST en attente
        // et le délai de départ chez le fournisseur. Retirer la vue d'avant.
        forgetSessionMessages();
        leave();
      } else if (previous) endSession(false);
    }
    // La navigation vers /sign peut rester dans la même page. Une fois le
    // compte relu, surveiller aussi les départs de la session suivante.
    session = outboxSession();
    previous = current;
  });
  try {
    channel = new BroadcastChannel("escouade-session");
    channel.onmessage = ({ data }) => {
      if (data === "signed-out") endSession(true);
    };
  } catch {
    // Certaines politiques de stockage interdisent aussi BroadcastChannel.
  }
  return () => {
    unsubscribe();
    channel?.close();
    channel = undefined;
  };
}
