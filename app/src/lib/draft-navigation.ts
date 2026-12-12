// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// #1098. Sur window, Chromium peut déjà avoir prévenu le routeur quand un
// écouteur ajouté au montage du champ s'exécute. Installer le relais avant
// la création du routeur. Il ne contient ni texte ni copie de l'historique.
type Guard = (event: PopStateEvent) => boolean;
const guards = new Set<Guard>();
function check(event: PopStateEvent) {
  for (const guard of guards) {
    if (guard(event)) return;
  }
}

export function listenBeforeRouter() {
  if (typeof window !== "undefined")
    window.addEventListener("popstate", check, true);
}

export function guardDraftNavigation(guard: Guard) {
  // Aussi pour les surfaces autonomes. addEventListener déduplique check.
  listenBeforeRouter();
  guards.add(guard);
  return () => guards.delete(guard);
}

// Une navigation bloquée peut rester en attente dans TanStack et se résoudre
// à la navigation suivante. Son annulation doit rester définitive pour une
// suppression, y compris si la boîte de dialogue a déjà été démontée.
let departure = Symbol();
export function cancelDraftDeparture() {
  departure = Symbol();
}
export async function leftWithoutCancellation(leave: () => Promise<unknown>) {
  const attempt = departure;
  await leave();
  return attempt === departure;
}
