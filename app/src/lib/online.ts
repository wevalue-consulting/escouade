// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useSyncExternalStore } from "react";

/**
 * Escouade (#527) : si le navigateur se sait relié à un réseau.
 *
 * `navigator.onLine` à faux est une certitude : le navigateur n'a plus aucun réseau, et rien de ce
 * que l'interface envoie ne part. À vrai, il dit seulement qu'un réseau est branché, pas que le
 * serveur répond : rien ici ne promet qu'un envoi réussira en ligne. Les évènements `online` et
 * `offline` de `window` suivent ses changements. TanStack Query écoute les mêmes, et met en pause
 * ses requêtes et ses envois hors ligne jusqu'au retour du réseau : ce que dit l'interface hors
 * ligne suit donc ce que fait l'application.
 */
export function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function watchOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Relu à chaque évènement `online` ou `offline`. En ligne quand rien ne dit le contraire. */
export function useOnline(): boolean {
  return useSyncExternalStore(watchOnline, isOnline, () => true);
}
