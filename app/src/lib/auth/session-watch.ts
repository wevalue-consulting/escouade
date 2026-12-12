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
import { checkSession } from "./session-mutation";

let channel: BroadcastChannel | undefined;

/** #1098, #1101 : la même purge avant tout départ, y compris vers ProConnect. */
function forgetSessionMessages() {
  forgetOfflineOutbox();
  forgetPendingStarts();
  forgetFirstMessages();
}

/** #1101 : seul le signal de déconnexion traverse les onglets, sans écriture sur disque. */
function signedOutLocally() {
  forgetSessionMessages();
  try {
    channel?.postMessage("signed-out");
  } catch {
    // Une diffusion impossible ne doit pas interrompre le départ vers ProConnect.
  }
}

// Entre le POST et la fin du départ, /api/me peut annoncer la révocation
// avant la réponse du POST, ou déjà reconnaître la personne suivante.
type SignOut = {
  session: number;
  accepted: boolean;
  leaveIfRefused?: () => void;
};
const signingOut = new WeakMap<QueryClient, SignOut>();

export function beginSignOut(client: QueryClient, session: number) {
  checkSession(session);
  const attempt: SignOut = { session, accepted: false };
  signingOut.set(client, attempt);
  return {
    accept() {
      checkSession(attempt.session);
      signedOutLocally();
      attempt.session = outboxSession();
      attempt.accepted = true;
      // Si deux menus ont demandé la déconnexion, seul le premier succès
      // reste propriétaire du départ. L'autre a gardé l'ancienne session.
      signingOut.set(client, attempt);
    },
    check: () => checkSession(attempt.session),
    finish() {
      if (signingOut.get(client) !== attempt) return;
      signingOut.delete(client);
      if (!attempt.accepted && attempt.session === outboxSession())
        attempt.leaveIfRefused?.();
    },
  };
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
    if (previous !== current) {
      const attempt = signingOut.get(client);
      const local = attempt?.session === outboxSession();
      if (local && (attempt.accepted || attempt.leaveIfRefused)) {
        // Après la fermeture, une reconnexion invalide aussi le corps du
        // POST en attente et le délai de départ chez le fournisseur.
        if (current) {
          forgetSessionMessages();
          // Net changement de compte, même si le départ précédent est
          // encore suspendu. /sign relit le profil avec un cache neuf.
          leave();
        }
      } else if (local && !current) {
        // Le 401 ferme les écritures tout de suite. Laisser le POST décider
        // du départ (ProConnect ou /sign), sauf s'il échoue.
        forgetSessionMessages();
        attempt.session = outboxSession();
        attempt.leaveIfRefused = leave;
      } else if (previous) endSession();
    }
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
