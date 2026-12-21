import { useEffect, useRef } from "react";
import { useUserPreferences } from "@/lib/settings/message-list";
import type { HotkeyId } from "./hotkeys";
import { getHotkey, matchesHotkey } from "./hotkeys";

/** Les `type` d'un `<input>` qui en font un bouton. */
const BOUTONS: ReadonlySet<string> = new Set([
  "button",
  "submit",
  "reset",
  "image",
]);

/**
 * Whether the keystroke belongs to whatever the person is typing into.
 *
 * A combo without a modifier is also just a character: Shift+N is how "New York" starts. A
 * shortcut that fires mid-word steals the letter and throws away the composer the person was
 * writing in, so anything editable — inputs, textareas, contenteditable transcripts — swallows
 * the event as far as un-modified hotkeys are concerned.
 *
 * Escouade (#1796) : un `<input>` qui est un bouton ne se tape pas, comme un `<button>`. La mention d'un
 * lien en est un (`sources-lues.tsx`), et Maj+N ne répondait plus une fois le focus dessus.
 */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    (target instanceof HTMLInputElement && !BOUTONS.has(target.type)) ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/**
 * Runs `handler` when the registered combo for `id` is pressed anywhere on the page.
 *
 * The combo itself lives in the registry, not at the call site, so the settings page and the
 * listener can never disagree about what the key is. The handler rides in a ref: it closes over
 * render-time state, and re-binding a window listener on every render is churn the ref avoids.
 */
export function useHotkey(
  id: HotkeyId,
  /**
   * Escouade (#1449) : il reçoit la touche, et peut la décliner en rendant `false` : elle reste
   * alors au champ ou au navigateur, sans `preventDefault`.
   */
  handler: (event: KeyboardEvent) => unknown,
) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  /*
   * Escouade (#1467) : un raccourci d'une seule touche (`characterKey`) se coupe dans les réglages
   * (RGAA 12.10). Coupé, il n'est plus qu'une majuscule : la touche suit son cours. Lu à chaque
   * touche (`coupeRef`), car l'écoute est posée avant que les préférences arrivent, et reste posée
   * quand la personne bascule l'interrupteur. Tant qu'elles ne sont pas lues (chargement, erreur),
   * le raccourci marche, comme par défaut.
   */
  const coupe =
    useUserPreferences().data?.characterKeyShortcuts === "off" &&
    getHotkey(id).characterKey === true;
  const coupeRef = useRef(coupe);
  coupeRef.current = coupe;

  useEffect(() => {
    const { combo } = getHotkey(id);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesHotkey(event, combo) || coupeRef.current) {
        return;
      }
      // Escouade (#1449) : pendant une composition (un IME, pour le japonais ou le coréen), la
      // touche appartient au texte qu'on compose.
      if (event.isComposing) {
        return;
      }
      if (!combo.mod && !combo.alt && isEditable(event.target)) {
        return;
      }
      if (handlerRef.current(event) === false) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [id]);
}
