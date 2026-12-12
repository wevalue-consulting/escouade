// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useRouter } from "@tanstack/react-router";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { outboxSession } from "./offline-outbox";

/**
 * #1098 : seul le champ détient le brouillon. Une copie dans le navigateur, même limitée à
 * l'onglet, pourrait rester accessible à la personne suivante sur un poste partagé.
 */
export function useDraftGuard(hasDraft: boolean) {
  const router = useRouter({ warn: false });
  const [session] = useState(outboxSession);
  const sent = useRef(false);

  // L'accueil navigue dès l'envoi, avant même que React affiche le champ vide. Ensuite le
  // champ fait foi, y compris si un refus y remet les mots ou si la personne écrit la suite.
  useLayoutEffect(() => {
    sent.current = false;
  });

  useLayoutEffect(() => {
    if (!hasDraft) return;
    const atRisk = () => !sent.current && session === outboxSession();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!atRisk()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    const unblock = router?.history.block({
      enableBeforeUnload: false,
      blockerFn: ({ currentLocation, nextLocation }) => {
        if (!atRisk()) return false;
        // Ouvrir un panneau ou choisir un destinataire conserve le champ. En revanche,
        // « Nouveau sujet » le remplace même à adresse identique (voir channel/new.tsx).
        if (
          currentLocation.pathname === nextLocation.pathname &&
          currentLocation.state.newConversation ===
            nextLocation.state.newConversation
        )
          return false;
        return !window.confirm(
          t(
            "Quitter cette page ? Votre message non envoyé et ses éventuelles pièces jointes seront perdus.",
            "Leave this page? Your unsent message and any attachments will be lost.",
          ),
        );
      },
    });
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      unblock?.();
    };
  }, [hasDraft, router, session]);

  return useCallback(() => {
    sent.current = true;
  }, []);
}
