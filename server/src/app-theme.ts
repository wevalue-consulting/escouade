// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type AppTheme,
  MARIANNE_FILES,
  MARIANNE_PATH,
  type ThemedPage,
  themedIndexHtml,
} from "@openbot/shared/app-theme";
import type { Env, Hono } from "hono";
import { serveStatic } from "hono/bun";

/**
 * Escouade (#3) : si le déploiement sert la police Marianne à côté de l'application compilée.
 *
 * Escouade ne livre pas Marianne : sa licence la réserve aux services de l'État. Un service de l'État
 * qui l'a obtenue dépose ses fichiers dans `fonts/marianne/` sous `APP_DIST_DIR` (un volume monté, ou
 * une image dérivée), et la page du thème DSFR lie alors la feuille qui les déclare. Pas de dossier :
 * pas de Marianne, la police de repli du DSFR (Arial) s'affiche, et rien n'est demandé. Un dossier
 * incomplet refuse le démarrage : la feuille demanderait un fichier absent, et le serveur répondrait
 * la page de l'application à sa place.
 */
export function marianneServed(root: string): boolean {
  const folder = join(root, MARIANNE_PATH);
  if (!existsSync(folder)) return false;
  const missing = MARIANNE_FILES.filter((file) => {
    const path = join(folder, file);
    return !existsSync(path) || !statSync(path).isFile();
  });
  if (missing.length > 0) {
    throw new Error(
      `Le dossier ${folder} est posé, mais il y manque ${missing.join(", ")}. Déposez-y les huit fichiers de Marianne du paquet @gouvfr/dsfr (dist/fonts/), ou retirez le dossier pour garder la police de repli.`,
    );
  }
  return true;
}

/**
 * L'application compilée, servie par le serveur (`APP_DIST_DIR`).
 *
 * Un fichier qui existe est servi tel quel ; tout autre chemin hors de `/api` reçoit `index.html`,
 * dont le routeur de l'application prend la suite (sans cela, un lien profond ou un rechargement loin
 * de `/` serait une 404). `/api` en est exclu, pour qu'un appel sans route reste une 404 d'API et non
 * la page de l'application.
 *
 * Avec le thème `default`, rien ne change : la page part du disque, à l'octet près. Avec un autre
 * thème, `/`, `/index.html` et les routes de l'application reçoivent la page à ses couleurs
 * (`themedIndexHtml`), lue à chaque demande comme avant. Elle est essayée une fois ici, pour qu'une
 * page où le thème ne peut pas se poser refuse le démarrage au lieu de partir aux couleurs d'Escouade.
 */
export function mountBuiltApp<E extends Env>(
  app: Hono<E>,
  { root, theme }: { root: string; theme: AppTheme },
) {
  const indexPath = join(root, "index.html");
  if (theme !== "default") {
    const page: ThemedPage = { theme, marianne: marianneServed(root) };
    if (existsSync(indexPath)) {
      themedIndexHtml(readFileSync(indexPath, "utf8"), page);
    }
    const themedIndex = async () => {
      const index = Bun.file(indexPath);
      if (!(await index.exists())) return null;
      return new Response(themedIndexHtml(await index.text(), page), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    };
    // Avant `serveStatic`, qui servirait ces deux chemins tels qu'ils sont sur le disque.
    app.on(["GET", "HEAD"], ["/", "/index.html"], async (context) => {
      return (await themedIndex()) ?? context.notFound();
    });
    app.use("/*", serveStatic({ root }));
    app.get("*", async (context) => {
      if (context.req.path.startsWith("/api")) return context.notFound();
      return (await themedIndex()) ?? context.notFound();
    });
    return;
  }

  app.use("/*", serveStatic({ root }));
  /*
   * Written out rather than a second `serveStatic`, whose `path` option is resolved relative to the
   * working directory and silently matches nothing when handed the absolute root used above.
   */
  app.get("*", async (context) => {
    if (context.req.path.startsWith("/api")) return context.notFound();
    const index = Bun.file(indexPath);
    if (!(await index.exists())) return context.notFound();
    return new Response(index, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
}
