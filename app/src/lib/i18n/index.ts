// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * La langue de l'interface : français par défaut, anglais conservé.
 *
 * Chaque texte affiché s'écrit `t("Se connecter", "Sign in")` : le français d'abord, l'anglais
 * d'origine ensuite. Les deux restent côte à côte dans le composant, ce qui garde la traduction
 * lisible à la relecture et facilite la reprise d'un écran venu de l'amont (l'anglais y est déjà).
 *
 * La langue est fixée au chargement de la page (préférence enregistrée dans ce navigateur, sinon le
 * français) : changer de langue recharge la page. Rien n'est demandé au serveur.
 *
 * Les tests de composants tournent en anglais (`tests/preload.ts`), pour que les tests hérités
 * d'OpenBot continuent de vérifier les mêmes textes ; les tests du français choisissent la langue
 * avec `setLocale("fr")`.
 */

export type Locale = "fr" | "en";

export const LOCALES: readonly Locale[] = ["fr", "en"];
export const DEFAULT_LOCALE: Locale = "fr";
export const LOCALE_STORAGE_KEY = "escouade-langue";

function storedLocale(): Locale | undefined {
  try {
    const value = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    return value === "fr" || value === "en" ? value : undefined;
  } catch {
    return undefined;
  }
}

let current: Locale = storedLocale() ?? DEFAULT_LOCALE;

export function locale(): Locale {
  return current;
}

/** Pour les tests, et pour le sélecteur de langue avant le rechargement. */
export function setLocale(next: Locale): void {
  current = next;
}

/** Enregistre la langue choisie dans ce navigateur et recharge l'interface. */
export function chooseLocale(next: Locale): void {
  try {
    globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
  } catch {}
  current = next;
  globalThis.location?.reload();
}

/** Le texte dans la langue de l'interface. */
export function t(fr: string, en: string): string {
  return current === "en" ? en : fr;
}

/** Pour `Intl` et `toLocale…String` : `fr-FR` ou `en-US`. */
export function intlLocale(): string {
  return current === "en" ? "en-US" : "fr-FR";
}

/** Accord simple selon le nombre : `plural(n, "dossier", "dossiers")`. En français, 0 et 1 sont au singulier. */
export function plural(
  count: number,
  one: string,
  many: string,
  enOne?: string,
  enMany?: string,
): string {
  if (current === "en" && enOne !== undefined) {
    return count === 1 ? enOne : (enMany ?? enOne);
  }
  return Math.abs(count) < 2 ? one : many;
}
