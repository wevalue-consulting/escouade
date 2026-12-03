// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/*
 * Importé EN PREMIER par chaque fixture de test en vrai navigateur : les tests hérités d'OpenBot
 * cherchent les libellés anglais, et la langue de l'interface est lue au chargement du module
 * `@/lib/i18n` (voir tests/preload.ts pour les tests sans navigateur).
 */
try {
  window.localStorage.setItem("escouade-langue", "en");
} catch {}
