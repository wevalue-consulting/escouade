// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useRouter } from "@tanstack/react-router";
import type { Segment } from "prompt-area/helpers";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { carryFollowUp, forgetFollowUp } from "@/lib/channels/follow-up";
import {
  cancelDraftDeparture,
  guardDraftNavigation,
} from "@/lib/draft-navigation";
import { t } from "@/lib/i18n";
import { outboxSession } from "./offline-outbox";

/**
 * #1098 : seul le champ détient le brouillon. Une copie dans le navigateur, même limitée à
 * l'onglet, pourrait rester accessible à la personne suivante sur un poste partagé.
 */
export function useDraftGuard(
  hasDraft: boolean,
  followUp?: Segment[],
  preparing = false,
) {
  const router = useRouter({ warn: false });
  const [session] = useState(outboxSession);
  const sent = useRef(false);
  const latest = useRef(followUp);

  // L'accueil navigue dès l'envoi, avant même que React affiche le champ vide. Ensuite le
  // champ fait foi, y compris si un refus y remet les mots ou si la personne écrit la suite.
  useLayoutEffect(() => {
    sent.current = false;
    latest.current = followUp;
  });

  useLayoutEffect(() => {
    if (!hasDraft) return;
    let transferredTo: string | undefined;
    const atRisk = () =>
      (transferredTo !== undefined || !sent.current) &&
      session === outboxSession();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!atRisk()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const history = router?.history;
    const cancelDeparture = (pathname: string, composition?: string) => {
      if (!history || !atRisk()) return false;
      // Un panneau ou un changement de destinataire conserve le champ. « Nouveau sujet »
      // le remplace même à adresse identique (voir channel/new.tsx).
      const current = history.location;
      if (
        current.pathname === pathname &&
        current.state.newConversation === composition
      )
        return false;
      const cancel = !window.confirm(
        preparing
          ? t(
              "Quitter cette page ? Votre message est en cours de préparation. Si l'envoi échoue, vous perdrez le message et ses pièces jointes.",
              "Leave this page? Your message is being prepared. If sending fails, you'll lose the message and its attachments.",
            )
          : t(
              "Quitter cette page ? Votre message non envoyé et ses éventuelles pièces jointes seront perdus.",
              "Leave this page? Your unsent message and any attachments will be lost.",
            ),
      );
      if (cancel) cancelDraftDeparture();
      return cancel;
    };

    // @tanstack/history 1.162.1 annule tout popstate par go(1), même « Suivant » ou un
    // saut de plusieurs pages. Intervenir avant son écouteur : le navigateur a déjà changé
    // d'entrée, le routeur est encore sur le sujet d'origine. Le retour ne quitte pas ce sujet.
    const unguard = guardDraftNavigation((event) => {
      if (!history) return false;
      const back =
        history.location.state.__TSR_index - event.state?.__TSR_index;
      if (!Number.isSafeInteger(back) || back === 0) return false;
      if (
        !cancelDeparture(window.location.pathname, event.state.newConversation)
      )
        return false;
      event.stopImmediatePropagation();
      window.history.go(back);
      return true;
    });
    window.addEventListener("beforeunload", beforeUnload);
    let unsubscribe: (() => void) | undefined;
    const unblock = history?.block({
      enableBeforeUnload: false,
      blockerFn: ({ action, nextLocation }) => {
        if (action !== "PUSH" && action !== "REPLACE") return false;
        const current = history.location;
        if (
          action === "REPLACE" &&
          atRisk() &&
          latest.current &&
          current.pathname === "/channel/new" &&
          current.state.newConversation &&
          nextLocation.state.createdFrom === current.state.newConversation &&
          /^\/(channel|group)\/[^/]+$/.test(nextLocation.pathname) &&
          nextLocation.pathname !== current.pathname
        ) {
          // Attendre le vrai changement d'adresse : un autre garde peut encore
          // annuler le remplacement. Tant que le nouveau champ attend ses données,
          // la suite garde la même protection, y compris si le chargement échoue.
          const path = nextLocation.pathname;
          const value = latest.current;
          unsubscribe?.();
          unsubscribe = history.subscribe(({ location, action }) => {
            if (transferredTo) {
              if (location.pathname !== transferredTo) forgetFollowUp();
              return;
            }
            if (
              action.type === "REPLACE" &&
              location.pathname === path &&
              location.state.createdFrom === current.state.newConversation &&
              session === outboxSession()
            ) {
              transferredTo = path;
              carryFollowUp(path, value, dispose);
            } else unsubscribe?.();
          });
          return false;
        }
        return cancelDeparture(
          nextLocation.pathname,
          nextLocation.state.newConversation,
        );
      },
    });
    function dispose() {
      unsubscribe?.();
      window.removeEventListener("beforeunload", beforeUnload);
      unguard();
      unblock?.();
    }
    return () => {
      if (!transferredTo) dispose();
    };
  }, [hasDraft, router, session, preparing]);

  return useCallback(() => {
    sent.current = true;
  }, []);
}
