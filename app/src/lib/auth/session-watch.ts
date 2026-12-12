// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { hashKey, type QueryClient } from "@tanstack/react-query";
import {
  forgetOfflineOutbox,
  outboxSession,
} from "@/components/channels/composer/offline-outbox";
import { forgetFirstMessages } from "@/components/channels/transcript-messages";
import { forgetPendingStarts } from "@/lib/channels/pending-start";
import { type AuthenticatedUser, authKeys } from "./queries";

let channel: BroadcastChannel | undefined;

/** #1098, #1101 : la même purge avant tout départ, y compris vers ProConnect. */
function forgetSessionMessages() {
  forgetOfflineOutbox();
  forgetPendingStarts();
  forgetFirstMessages();
}

/** #1101 : seul le signal de déconnexion traverse les onglets, sans écriture sur disque. */
export function signedOutLocally() {
  forgetSessionMessages();
  try {
    channel?.postMessage("signed-out");
  } catch {
    // Une diffusion impossible ne doit pas interrompre le départ vers ProConnect.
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
  function endSession() {
    // Une déconnexion locale (ProConnect compris) a déjà son propre départ.
    // Ne pas le remplacer ni rediffuser un signal reçu.
    if (session !== outboxSession()) return;
    forgetSessionMessages();
    if (previous) leave();
    else session = outboxSession();
  }
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== hash || event.type !== "updated") return;
    if (event.action.type !== "success") return;
    const current = user();
    // Une session a aussi pu changer sans signal reçu de l'autre onglet.
    if (previous && previous !== current) endSession();
    // La navigation vers /sign peut rester dans la même page. Une fois le
    // compte relu, surveiller aussi les départs de la session suivante.
    session = outboxSession();
    previous = current;
  });
  try {
    channel = new BroadcastChannel("escouade-session");
    channel.onmessage = ({ data }) => {
      if (data === "signed-out") endSession();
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
