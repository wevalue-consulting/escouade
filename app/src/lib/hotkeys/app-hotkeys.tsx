import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  abandonnerLaRecherche,
  attendreLaRecherche,
  demanderLaRecherche,
} from "./recherche-barre";
import { isEditable, useHotkey } from "./use-hotkey";

/**
 * Escouade (#1449) : le focus est dans un formulaire, ou sur l'un de ses contrôles : champ, bouton,
 * liste, interrupteur, case. Quitter la page perdrait ce qu'on y a tapé sans l'enregistrer.
 */
function dansUnFormulaire(target: EventTarget | null): boolean {
  if (isEditable(target)) return true;
  return (
    target instanceof Element &&
    target.closest(
      'form, button, input, select, [role="switch"], [role="checkbox"], [role="combobox"], [role="radio"], [role="slider"], [role="spinbutton"], [role="listbox"]',
    ) !== null
  );
}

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
  const router = useRouter();

  // Same destination as the sidebar's + button: the new-channel composer.
  useHotkey("new-chat", () => {
    navigate({ to: "/channel/new" });
  });

  /*
   * Escouade (#1449) : la recherche de la barre de gauche. Là où la barre est montée, le focus seul
   * bouge, d'où qu'on parte. Là où elle n'est pas (réglages, administration, accueil de première
   * connexion), on mène à l'accueil, et la barre, une fois montée, prend la demande
   * (`recherche-barre.ts`). Sauf depuis un formulaire : la touche lui reste. Et si la navigation
   * n'arrive pas à l'accueil (une garde renvoie ailleurs), la demande tombe : une barre montée plus
   * tard ne doit pas la prendre.
   */
  useHotkey("search", (event) => {
    if (demanderLaRecherche()) return;
    if (dansUnFormulaire(event.target)) return false;
    attendreLaRecherche();
    void navigate({ to: "/" }).finally(() => {
      if (router.state.location.pathname !== "/") abandonnerLaRecherche();
    });
  });

  return null;
}
