// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// #1046 : simple indication d'affichage dans le nouvel onglet. Seule la clé publique
// du connecteur reste dans cet onglet. Aucun compte, sujet, message ou lien.
const key = "escouade:connection-from-chat";

export function markConversationTab(tab: Window, app: string) {
  try {
    tab.sessionStorage.setItem(key, app);
  } catch {
    // Le navigateur peut interdire le stockage. La connexion doit continuer.
  }
}

export function takeConversationTab(): string | null {
  try {
    const marked = window.sessionStorage.getItem(key);
    if (marked) window.sessionStorage.removeItem(key);
    return marked;
  } catch {
    return null;
  }
}
