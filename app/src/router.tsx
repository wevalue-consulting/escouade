import { createRouter } from "@tanstack/react-router";
import { PageEnPanne } from "./components/layout/page-en-panne";
import { listenBeforeRouter } from "./lib/draft-navigation";
import { followScreenChanges } from "./lib/screen-focus";
import { screenPassage } from "./lib/screen-passage";
import { parseSearchText } from "./lib/search-text";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

listenBeforeRouter();
export const router = createRouter({
  routeTree,
  context: {} as RouterContext,
  /*
   * The router's own search parsing, minus the numbers it cannot render back: see
   * `parseSearchText`. Every route that reads a parameter as text reads it through `searchText`,
   * which needs what arrives to be something that text can be recovered from.
   */
  parseSearch: parseSearchText,
  /*
   * Escouade (#536) : d'un écran à l'autre, un fondu croisé court, quand le chemin change et que le
   * système ne demande pas de réduire les animations. Voir `screenPassage`.
   */
  defaultViewTransition: screenPassage(),
  /*
   * Escouade (#2038) : la page qui casse, et elle seule, est remplacée par un écran de panne. La
   * garde globale du routeur reste : elle ne sert plus que si cet écran cassait lui-même.
   */
  defaultErrorComponent: PageEnPanne,
});

/*
 * Escouade (#832) : d'un écran à l'autre, le focus va au titre du nouvel écran, qu'un lecteur d'écran
 * annonce. Voir `followScreenChanges`.
 */
followScreenChanges(router);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
