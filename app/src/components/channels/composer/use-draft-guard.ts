// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useRouter } from "@tanstack/react-router";
import type { Segment } from "prompt-area/helpers";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { carryFollowUp } from "@/lib/channels/follow-up";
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
export function useDraftGuard(hasDraft: boolean, followUp?: Segment[]) {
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
    const atRisk = () => !sent.current && session === outboxSession();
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
        t(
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
          carryFollowUp(nextLocation.pathname, latest.current);
          return false;
        }
        return cancelDeparture(
          nextLocation.pathname,
          nextLocation.state.newConversation,
        );
      },
    });
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      unguard();
      unblock?.();
    };
  }, [hasDraft, router, session]);

  return useCallback(() => {
    sent.current = true;
  }, []);
}
