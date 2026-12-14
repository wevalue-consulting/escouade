// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/*
 * Importé EN PREMIER par `selecteur-modele.fixture.tsx` : la langue de l'interface se lit au
 * chargement de `@/lib/i18n`, et cette page se dessine dans celle que dit `?lang=` (anglais par
 * défaut, comme les autres pages de test en vrai navigateur).
 */
try {
  const lang = new URLSearchParams(location.search).get("lang");
  window.localStorage.setItem("escouade-langue", lang === "fr" ? "fr" : "en");
} catch {}
