// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Les pages de la documentation qu'une aide de l'interface peut nommer (spec 10, §4, #185).
 *
 * En v1, une aide nomme une page et une section, sans lien : le dépôt du fork est privé, le site
 * public est hors du déploiement et ne suit pas la version installée, et la documentation de l'amont
 * (`github.com/CopilotKit`) décrit un autre produit. `tests/no-openbot-in-user-copy.test.ts` refuse
 * qu'un lien vers l'amont revienne.
 *
 * Au pilote, le déploiement servira ces pages à `/aide/<page>`, et la même référence deviendra un
 * lien vers `/aide/<page>#<ancre de la section>`.
 */
export const GUIDE_PAGES = {
  administrateurs: "docs/guide/administrateurs.md",
  configuration: "docs/configuration.md",
  routines: "docs/routines.md",
} as const;

export type GuidePage = keyof typeof GUIDE_PAGES;

/**
 * Une page de la documentation et, s'il y a lieu, le titre d'une de ses sections, écrit comme dans
 * la page (sans les `#`). Les tests vérifient que la section existe.
 */
export type GuideRef = { page: GuidePage; section?: string };
