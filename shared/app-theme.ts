// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#3) : le thème de l'application, choisi par le déploiement avec `OPENBOT_THEME`.
 *
 * - `default` : le thème Escouade, celui du site (app/src/theme.css). Valeur par défaut.
 * - `dsfr` : les couleurs et les jetons du Système de Design de l'État (app/src/themes/dsfr.css),
 *   réservé aux services de l'État (docs/guide/administrateurs.md, « Thème DSFR »).
 *
 * Le serveur lit la variable au démarrage et pose le thème sur la page qu'il sert, en attribut de
 * `<html>` (server/src/app-theme.ts) : la page est à ses couleurs dès la première peinture, sans
 * script ajouté et sans rien demander à un autre site. Sans la variable, la page part telle quelle.
 */

export const APP_THEMES = ["default", "dsfr"] as const;
export type AppTheme = (typeof APP_THEMES)[number];

/**
 * La valeur de `OPENBOT_THEME`. Absente ou vide : `default`. Toute autre valeur que les deux admises
 * refuse le démarrage : une faute de frappe ne doit ni poser le DSFR là où il n'a pas sa place, ni
 * laisser un service de l'État aux couleurs d'Escouade sans le dire.
 */
export function parseAppTheme(value: string | undefined): AppTheme {
  const theme = value?.trim();
  if (!theme) return "default";
  if (theme === "default" || theme === "dsfr") return theme;
  throw new Error(
    `La valeur “${theme}” de OPENBOT_THEME n'est pas reconnue : les valeurs admises sont default (le thème Escouade) et dsfr (réservé aux services de l'État).`,
  );
}

/**
 * Les fichiers de la police Marianne que le thème DSFR sait servir, dans `fonts/marianne/` à côté de
 * l'application compilée. Ce sont ceux du paquet `@gouvfr/dsfr` (`dist/fonts/`), aux noms près.
 * Escouade ne les livre pas : un service de l'État les dépose lui-même (voir le guide). Les
 * `@font-face` de `MARIANNE_STYLESHEET` nomment exactement ces fichiers.
 */
export const MARIANNE_FILES = [
  "Marianne-Light.woff2",
  "Marianne-Light_Italic.woff2",
  "Marianne-Regular.woff2",
  "Marianne-Regular_Italic.woff2",
  "Marianne-Medium.woff2",
  "Marianne-Medium_Italic.woff2",
  "Marianne-Bold.woff2",
  "Marianne-Bold_Italic.woff2",
] as const;

/** Où ces fichiers sont servis, sur l'origine de l'application. */
export const MARIANNE_PATH = "/fonts/marianne/";

/** La feuille qui les déclare (app/public/fonts/marianne.css), livrée avec l'application. */
export const MARIANNE_STYLESHEET = "/fonts/marianne.css";

export type ThemedPage = {
  theme: AppTheme;
  /** Si les fichiers de Marianne sont servis par le déploiement (`MARIANNE_FILES`). */
  marianne: boolean;
};

/**
 * La page de l'application (`index.html`) pour ce thème.
 *
 * `default` la rend telle quelle, à l'octet près. `dsfr` pose `data-theme="dsfr"` sur `<html>`, et
 * retire la couleur de la barre du navigateur (`theme-color`), le bleu nuit d'Escouade. Quand le
 * déploiement sert Marianne, il lie aussi la feuille qui la déclare : seulement alors, si bien qu'un
 * déploiement sans Marianne n'en demande jamais un fichier. Aucun script n'est ajouté. Une page où le
 * thème ne peut pas se poser est refusée plutôt que servie aux couleurs d'Escouade sans le dire.
 */
export function themedIndexHtml(html: string, page: ThemedPage): string {
  if (page.theme === "default") return html;
  const refuse = (tag: string) =>
    new Error(
      `La page de l'application n'a pas de balise ${tag} : le thème ${page.theme} ne peut pas s'y poser.`,
    );
  let themed = html;
  let found = false;
  themed = themed.replace(/<html(?=[\s>])([^>]*)>/i, (_tag, rest) => {
    found = true;
    return `<html${rest} data-theme="${page.theme}">`;
  });
  if (!found) throw refuse("<html>");
  themed = themed.replace(/[ \t]*<meta name="theme-color"[^>]*>\r?\n?/i, "");
  if (page.marianne) {
    found = false;
    themed = themed.replace(/<\/head>/i, (tag) => {
      found = true;
      return `  <link rel="stylesheet" href="${MARIANNE_STYLESHEET}" />\n  ${tag}`;
    });
    if (!found) throw refuse("</head>");
  }
  return themed;
}
