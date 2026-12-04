/*
 * Le thème suit le système, ou il est clair, ou sombre : trois états, au choix de la personne dans
 * Paramètres, Apparence (Modern Web Guidance, « dark-mode » et « dark-mode-toggle »).
 *
 * Deux choses le dessinent, et elles disent toujours la même chose :
 * - la classe `.dark` sur `<html>`, que suivent les jetons de theme.css, les habillages et les
 *   variantes `dark:` de Tailwind ;
 * - la balise `<meta name="color-scheme">`, que theme.css reporte sur la propriété `color-scheme`, que
 *   suivent les contrôles natifs, les barres de défilement, le fond de la page avant le CSS et les
 *   cadres que dessine un collègue IA. `light dark` suit le système, `light` et `dark` l'écartent.
 *
 * `index.html` applique les mêmes règles avant la première peinture, dans un script en ligne que
 * `app/tests/theme-preference.test.ts` exécute contre celles-ci.
 */

export const THEME_STORAGE_KEY = "escouade-theme";

/*
 * L'ancienne clé : le thème clair y était écrit à chaque chargement, que la personne l'ait choisi ou
 * non. Seul « dark » y est un choix, et il est repris ; « light » revient au système.
 */
export const LEGACY_THEME_STORAGE_KEY = "openbot-theme";

export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Ce que la personne a choisi, d'après ce que ce navigateur garde. Rien de gardé : le système. */
export function parseStoredTheme(
  stored: string | null,
  legacy: string | null,
): ThemePreference {
  if (stored === "light" || stored === "dark") return stored;
  if (stored === null && legacy === "dark") return "dark";
  return "system";
}

export function isDarkTheme(preference: ThemePreference, systemDark: boolean) {
  return preference === "dark" || (preference === "system" && systemDark);
}

/** Le contenu de `<meta name="color-scheme">` pour ce choix. */
export function colorSchemeContent(preference: ThemePreference) {
  return preference === "system" ? "light dark" : preference;
}

type ThemeEffects = {
  toggleRootClass: (name: string, force: boolean) => void;
  setColorSchemeMeta: (content: string) => void;
};

export function applyTheme(
  preference: ThemePreference,
  systemDark: boolean,
  effects: ThemeEffects,
) {
  effects.toggleRootClass("dark", isDarkTheme(preference, systemDark));
  effects.setColorSchemeMeta(colorSchemeContent(preference));
}

type ThemeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/*
 * Garde le choix, et seulement quand la personne le fait : « système » ne garde rien, pour que le
 * thème suive le système quand il change. Un choix gardé le reste, même quand le système en vient à
 * l'égaler (Modern Web Guidance : un système qui change selon l'heure ne doit pas l'effacer).
 */
export function storeTheme(preference: ThemePreference, storage: ThemeStorage) {
  storage.removeItem(LEGACY_THEME_STORAGE_KEY);
  if (preference === "system") storage.removeItem(THEME_STORAGE_KEY);
  else storage.setItem(THEME_STORAGE_KEY, preference);
}

/** Reprend une fois l'ancienne clé : « dark » devient le choix gardé, puis l'ancienne clé s'en va. */
export function migrateLegacyTheme(storage: ThemeStorage) {
  const legacy = storage.getItem(LEGACY_THEME_STORAGE_KEY);
  if (legacy === null) return;
  if (legacy === "dark" && storage.getItem(THEME_STORAGE_KEY) === null) {
    storage.setItem(THEME_STORAGE_KEY, "dark");
  }
  storage.removeItem(LEGACY_THEME_STORAGE_KEY);
}
