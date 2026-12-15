import { useNavigate } from "@tanstack/react-router";
import { demanderLaRecherche } from "./recherche-barre";
import { isEditable, useHotkey } from "./use-hotkey";

/**
 * The app-wide shortcuts, bound once for the whole signed-in app.
 *
 * Mounted in `_authed` rather than `_app`, so a person on settings or admin can start a chat
 * without first clicking back into the app frame. Renders nothing; it exists to be a component
 * because binding needs hooks and `_authed`'s route component is where the whole signed-in tree
 * hangs.
 */
export function AppHotkeys() {
  const navigate = useNavigate();

  // Same destination as the sidebar's + button: the new-channel composer.
  useHotkey("new-chat", () => {
    navigate({ to: "/channel/new" });
  });

  /*
   * Escouade (#1449) : la recherche de la barre de gauche. Là où la barre de l'application n'est
   * pas (réglages, administration), on mène à l'accueil, et la barre, une fois montée, prend la
   * demande (`recherche-barre.ts`). Sauf depuis un champ : quitter la page perdrait ce qu'on y a
   * écrit sans l'enregistrer, et la touche reste au champ.
   */
  useHotkey("search", (event) => {
    if (isEditable(event.target))
      return demanderLaRecherche({ seulementSiMontee: true });
    if (!demanderLaRecherche()) navigate({ to: "/" });
  });

  return null;
}
