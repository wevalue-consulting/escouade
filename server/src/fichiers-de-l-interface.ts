// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Context, MiddlewareHandler } from "hono";
import { serveStatic } from "hono/bun";

/**
 * Escouade (#2099) : l'interface compilée, avec sa règle de cache et sa forme compressée.
 *
 * Sans ces en-têtes, le navigateur reprenait les 4,7 Mo de l'interface à chaque ouverture.
 *
 * Un nom à empreinte (`index-CozuB1Ys.css`) change avec le contenu : ce fichier se garde un an, sans
 * redemander. Tout le reste (la page, le manifeste, les icônes) garde son nom d'une version à l'autre,
 * et se redemande à chaque fois : sinon une mise à jour ne se verrait pas.
 *
 * Les formes `.br` et `.gz` sont écrites à la construction (`app/fichiers-compresses.ts`) : rien n'est
 * compressé à la demande. `Content-Encoding` dit à un proxy de ne pas compresser une seconde fois.
 */
export const CACHE_D_UN_AN = "public, max-age=31536000, immutable";
export const CACHE_REVALIDE = "no-cache";

/** `assets/<nom>-<empreinte de 8 signes>.<extension>`, la forme que donne Vite. */
const A_EMPREINTE = /[/\\]assets[/\\][^/\\]+-[\w-]{8}\.[a-z0-9]+$/i;

export function fichiersDeLInterface(root: string): MiddlewareHandler {
  return serveStatic({
    root,
    precompressed: true,
    onFound: (chemin, context) => {
      context.header(
        "Cache-Control",
        A_EMPREINTE.test(chemin) ? CACHE_D_UN_AN : CACHE_REVALIDE,
      );
      context.header("Vary", "Accept-Encoding");
    },
  });
}

/**
 * Un morceau d'interface qui n'existe plus : 404, jamais la page d'accueil. Une page ouverte avant une
 * mise à jour en demande encore, et le navigateur prenait la page pour un script (#2068).
 */
export function fichierAbsent(context: Context): Response {
  return context.text("Fichier absent.", 404, { "Cache-Control": "no-store" });
}
