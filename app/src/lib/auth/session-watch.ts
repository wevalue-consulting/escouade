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
  notifySession,
  outboxSession,
  subscribeSession,
} from "@/components/channels/composer/offline-outbox";
import { forgetFirstMessages } from "@/components/channels/transcript-messages";
import { approvalsKey } from "@/lib/approvals";
import { forgetPendingStarts } from "@/lib/channels/pending-start";
import { watchRefusals } from "@/lib/client";
import { type AuthenticatedUser, authKeys, currentUser } from "./queries";
import {
  forgetReturnPage,
  recallTabAccount,
  sessionEndedOn,
  signedOutBy,
} from "./return-page";
import { checkSession } from "./session-mutation";

let channel: BroadcastChannel | undefined;
// La fin du POST n'est pas la fin de la navigation. La page conserve sa
// dernière session reconnue jusqu'à ce que /api/me confirme la suivante.
const confirmed = new WeakMap<QueryClient, number>();

/** #1098, #1101 : la même purge avant tout départ, y compris vers ProConnect. */
function forgetSessionMessages(client: QueryClient) {
  forgetOfflineOutbox();
  forgetPendingStarts();
  forgetFirstMessages();
  client.removeQueries({ queryKey: approvalsKey });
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
 * #1120 : une boîte qui reste montée peut relire les questions de la nouvelle
 * session, une fois son identité confirmée et les anciennes lectures écartées.
 * Sans surveillance de la page, rester lié à la session du montage.
 */
export function useConfirmedSession(): number | null {
  const client = useQueryClient();
  const [initial] = useState(() => {
    const attempt = signingOut.get(client);
    const session = outboxSession();
    return attempt?.session === session &&
      (attempt.accepted || attempt.leaveIfRefused)
      ? null
      : session;
  });
  const snapshot = () => {
    const known = confirmed.get(client) ?? initial;
    return known === outboxSession() ? known : null;
  };
  return useSyncExternalStore(subscribeSession, snapshot, snapshot);
}

/** Un formulaire ouvert, lui, ne transmet jamais ses champs à la session suivante. */
export function useSessionView(): boolean {
  const session = useConfirmedSession();
  const [opened] = useState(session);
  return session !== null && session === opened;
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
        forgetSessionMessages(client);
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
  confirmed.set(client, outboxSession());
  recallTabAccount();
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
      forgetSessionMessages(client);
      attempt.session = outboxSession();
      attempt.leaveIfRefused = leave;
      return;
    }
    if (confirmed.get(client) !== outboxSession()) return;
    forgetSessionMessages(client);
    if (!previous) return;
    // Escouade (#2029) : un autre compte déjà connecté n'a rien perdu. Une déconnexion dans un autre
    // onglet est voulue : déjà notée à l'arrivée du signal.
    if (!fromPeer) {
      if (user()) forgetReturnPage();
      else sessionEndedOn(previous);
    }
    leave();
  }
  // #1265. Une lecture neuve, même si le compte est encore en cache ou si
  // une lecture antérieure au refus est en vol. Ne jamais publier son résultat
  // dans le cache d'une session qui aurait changé dans l'intervalle.
  let checking: number | undefined;
  const stopChecking = watchRefusals(() => {
    const session = outboxSession();
    const active = () =>
      session === outboxSession() && confirmed.get(client) === session;
    if (!previous || !active()) return;
    return async () => {
      if (checking === session || !active()) return;
      checking = session;
      try {
        const account = await currentUser();
        if (
          active() &&
          (account === null || (account.id && account.id !== previous))
        )
          client.setQueryData(key, null);
      } catch {
        // Une panne ne confirme rien. Le prochain refus relancera la lecture.
      } finally {
        if (checking === session) checking = undefined;
      }
    };
  });

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== hash || event.type !== "updated") return;
    if (event.action.type !== "success") return;
    const current = user();
    if (previous !== current) {
      if (current && localSignOut()) {
        // La personne suivante invalide aussi le corps du POST en attente
        // et le délai de départ chez le fournisseur. Retirer la vue d'avant.
        forgetSessionMessages(client);
        leave();
      } else if (previous) endSession(false);
    }
    // La navigation vers /sign peut rester dans la même page. Une fois le
    // compte relu, surveiller aussi les départs de la session suivante.
    const session = outboxSession();
    if (current && !localSignOut() && confirmed.get(client) !== session) {
      // Annuler aussi les lectures parties entre la fermeture et la
      // confirmation. Aucun ancien résultat ne doit survivre à un 503.
      client.removeQueries({ queryKey: approvalsKey });
      confirmed.set(client, session);
      notifySession();
    }
    previous = current;
  });
  try {
    channel = new BroadcastChannel("escouade-session");
    channel.onmessage = ({ data }) => {
      if (data !== "signed-out") return;
      // Escouade (#2029) : même sur la page de connexion, où personne n'est plus à faire partir.
      signedOutBy(previous);
      endSession(true);
    };
  } catch {
    // Certaines politiques de stockage interdisent aussi BroadcastChannel.
  }
  return () => {
    stopChecking();
    unsubscribe();
    confirmed.delete(client);
    channel?.close();
    channel = undefined;
  };
}
