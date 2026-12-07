// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#193, spec 10 §6) : le nom du produit dans ce que le navigateur lit avant l'app, le
 * titre de la page (`app/index.html`) et le manifeste (`app/public/manifest.webmanifest`). Ils
 * prennent le nom du paquet utilisé pour construire l'image, comme `appConfig` : c'est
 * `scripts/generate-app-config.ts` qui les écrit, avec ces fonctions.
 *
 * Avec le paquet par défaut, la réécriture rend les fichiers tels qu'ils sont dans le dépôt
 * (`tests/app-shell-name.test.ts`) : la construction ne change rien au dépôt.
 */

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** `index.html` avec le nom du produit dans son `<title>` et le titre de l'application installée. */
export function indexHtmlNamed(html: string, productName: string): string {
  const name = escapeHtml(productName);
  const title = /<title>[^<]*<\/title>/;
  const appleTitle =
    /<meta name="apple-mobile-web-app-title" content="[^"]*" \/>/;
  if (!title.test(html) || !appleTitle.test(html))
    throw new Error(
      "app/index.html n'a plus le <title> ou le titre d'application que generate-app-config réécrit.",
    );
  return html
    .replace(title, `<title>${name}</title>`)
    .replace(
      appleTitle,
      `<meta name="apple-mobile-web-app-title" content="${name}" />`,
    );
}

/** Le manifeste avec le nom du produit pour `name` et `short_name`. */
export function manifestNamed(manifest: string, productName: string): string {
  const parsed = JSON.parse(manifest) as Record<string, unknown>;
  if (typeof parsed.name !== "string" || typeof parsed.short_name !== "string")
    throw new Error(
      "app/public/manifest.webmanifest n'a plus le name ou le short_name que generate-app-config réécrit.",
    );
  return `${JSON.stringify(
    { ...parsed, name: productName, short_name: productName },
    null,
    2,
  )}\n`;
}
