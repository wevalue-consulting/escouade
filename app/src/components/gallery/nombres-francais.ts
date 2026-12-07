// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { intlLocale } from "@/lib/i18n";

/**
 * Escouade (#197, spec 11 question 2) : les nombres des exemples français de la galerie.
 *
 * L'exemple d'un composant (`preview`) s'écrit `t(français, anglais)` : l'anglais est celui
 * d'origine, mot pour mot ; le français, un exemple d'administration (dossier de subvention,
 * courrier), avec des montants en euros. Un montant ou un pourcentage français s'écrit ici, mis en
 * forme par `Intl.NumberFormat`, plutôt qu'à la main : en français, `fr-FR` sépare les milliers par
 * une espace fine insécable et pose une espace insécable avant « € » et « % », qu'un texte tapé
 * oublie.
 *
 * Par `intlLocale()`, jamais une langue écrite en dur (glossaire) : ces nombres ne vont que dans le
 * côté français de `t()`, qui n'est montré qu'en français, donc au format `fr-FR`.
 */

/** En français, `euros(4280)` : « 4 280,00 € » ; `euros(412000, { notation: "compact" })` : « 412 k € ». */
export function euros(
  montant: number,
  options: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(intlLocale(), {
    style: "currency",
    currency: "EUR",
    ...options,
  }).format(montant);
}

/** En français, `pourcentage(0.014)` : « 1,4 % » ; `pourcentage(0.12, { signDisplay: "always" })` : « +12 % ». */
export function pourcentage(
  part: number,
  options: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(intlLocale(), {
    style: "percent",
    maximumFractionDigits: 1,
    ...options,
  }).format(part);
}
