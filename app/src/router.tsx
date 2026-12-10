import { createRouter } from "@tanstack/react-router";
import { screenPassage } from "./lib/screen-passage";
import { parseSearchText } from "./lib/search-text";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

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
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
