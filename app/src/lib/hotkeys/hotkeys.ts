import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
/**
 * Every app-wide keyboard shortcut, in one place.
 *
 * One place on purpose: the binding a listener matches against and the combo the settings page
 * shows a person are the same entry, so they cannot drift apart. Adding a shortcut is adding an
 * entry here and one `useHotkey` call where it acts; the settings list picks it up by itself.
 *
 * Browsers reserve their own combos. Cmd/Ctrl+N — the obvious key for "new chat" — opens a new
 * browser window before the page ever sees the keystroke, and `preventDefault` is ignored for
 * reserved shortcuts, so no entry here can use one. Plain Shift+letter combos work everywhere,
 * at the cost that they are also just how capital letters are typed — which is why `useHotkey`
 * ignores them while focus is in anything editable.
 *
 * Escouade (#1449, #1467) : un raccourci neuf prend Ctrl ou ⌘. Une majuscule seule (Maj+lettre)
 * est un raccourci à une seule touche pour le critère 12.10 du RGAA (2.1.4 des WCAG, « upper- and
 * lower-case letters ») : il porte `characterKey`, et la personne peut le couper dans les réglages.
 * Pas de ponctuation ni de chiffre non plus : sur un clavier AZERTY, « / » et les chiffres
 * demandent Maj, que `matchesHotkey` compare à l'identique.
 */

export type HotkeyCombo = {
  /** KeyboardEvent.key, lowercase. */
  key: string;
  shift?: boolean;
  /** Cmd on macOS, Ctrl elsewhere. */
  mod?: boolean;
  alt?: boolean;
};

/** Escouade (#1449) : un texte des réglages, en français et en anglais, choisi au rendu (`t`). */
export type HotkeyText = { fr: string; en: string };

export type Hotkey = {
  id: string;
  /** What the shortcut does, as the settings page says it. */
  label: HotkeyText;
  description: HotkeyText;
  combo: HotkeyCombo;
  /**
   * Escouade (#1467) : une seule touche au sens du critère 12.10 du RGAA (2.1.4 des WCAG), une
   * majuscule comprise. La personne peut la couper dans les réglages (`characterKeyShortcuts`).
   */
  characterKey?: boolean;
};

export const HOTKEYS = [
  {
    id: "new-chat",
    // Escouade (#1449) : le nom du bouton + de la barre, qui mène au même endroit (glossaire).
    label: { fr: "Nouveau message", en: "New conversation" },
    description: {
      fr: `Écrire un nouveau message depuis n'importe où dans ${PRODUCT}.`,
      en: `Start a new conversation from anywhere in ${PRODUCT}.`,
    },
    combo: { key: "n", shift: true },
    // Escouade (#1467) : Maj+N, une majuscule. Ctrl/⌘+N et Ctrl/⌘+Maj+N sont réservés.
    characterKey: true,
  },
  {
    /*
     * Escouade (#1449) : la recherche de la barre de gauche, depuis toute page, pour qu'elle
     * s'atteigne au clavier sans la chercher au Tab. Ctrl/⌘+K, que les navigateurs pris en charge
     * laissent à la page, et que beaucoup d'applications donnent déjà à leur recherche. Il n'écrit
     * aucun caractère : il ne vole rien à une saisie, et marche aussi depuis la zone de message,
     * où le focus est à l'ouverture d'un sujet. Le brouillon reste. Depuis un formulaire d'une
     * page sans la barre, il ne fait rien (`AppHotkeys`).
     */
    id: "search",
    label: { fr: "Rechercher", en: "Search" },
    description: {
      fr: "Aller à la recherche de la barre de gauche : collègues IA, sujets et groupes.",
      en: "Go to the sidebar search: Bots, topics and groups.",
    },
    combo: { key: "k", mod: true },
  },
] as const satisfies readonly Hotkey[];

export type HotkeyId = (typeof HOTKEYS)[number]["id"];

export function getHotkey(id: HotkeyId): Hotkey {
  const hotkey = HOTKEYS.find((candidate) => candidate.id === id);
  if (!hotkey) {
    throw new Error(`Unknown hotkey "${id}".`);
  }
  return hotkey;
}

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The key a keystroke names, spelled the way a combo spells it.
 *
 * `key` first, because it follows the layout: on Dvorak the letter N is not where QWERTY puts it, and
 * the key a person presses when told "N" is the one that writes an N. A layout that writes another
 * script has no such key. Shift and the N key write "Т" on Russian and "Ν" (Greek capital nu, not a
 * Latin N) on Greek, so a shortcut read from `key` alone never fired there. When `key` is a single
 * character outside ASCII, the physical key in `code` is the only N there is.
 */
export function keyOf(event: KeyboardEvent): string {
  const written = event.key.toLowerCase();
  if (written.length !== 1 || written.charCodeAt(0) < 0x80) return written;
  const physical = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code);
  return physical?.[1]?.toLowerCase() ?? written;
}

/**
 * Whether this keystroke is this combo — exactly, not at-least.
 *
 * Every modifier is compared, including the ones the combo does not ask for: Shift+N must not
 * fire on Cmd+Shift+N, or the combo would shadow whatever that means to the browser. `mod` is
 * Cmd on a Mac and Ctrl elsewhere, and the one it is not still has to be up.
 */
export function matchesHotkey(
  event: KeyboardEvent,
  combo: HotkeyCombo,
): boolean {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const otherMod = isMac ? event.ctrlKey : event.metaKey;
  return (
    keyOf(event) === combo.key &&
    event.shiftKey === Boolean(combo.shift) &&
    mod === Boolean(combo.mod) &&
    !otherMod &&
    event.altKey === Boolean(combo.alt)
  );
}

/**
 * The combo as a person's keyboard writes it, one part per key: symbols on a Mac (["⇧", "N"]),
 * names everywhere else (["Shift", "N"]). One entry per physical key so each can be drawn as
 * its own keycap.
 */
export function formatHotkey(combo: HotkeyCombo): string[] {
  const parts: string[] = [];
  if (combo.mod) parts.push(isMac ? "⌘" : "Ctrl");
  if (combo.alt) parts.push(isMac ? "⌥" : "Alt");
  // Escouade (#1449) : la touche que les claviers français marquent « Maj ».
  if (combo.shift) parts.push(isMac ? "⇧" : t("Maj", "Shift"));
  parts.push(combo.key.toUpperCase());
  return parts;
}

/**
 * Escouade (#1449) : la combinaison telle que `aria-keyshortcuts` l'écrit, pour qu'un lecteur d'écran
 * l'annonce sur le contrôle qu'elle atteint : les noms de `KeyboardEvent.key`, joints par « + »
 * (« Control+K », « Meta+K » sur un Mac).
 */
export function ariaKeyshortcuts(combo: HotkeyCombo): string {
  const parts: string[] = [];
  if (combo.mod) parts.push(isMac ? "Meta" : "Control");
  if (combo.alt) parts.push("Alt");
  if (combo.shift) parts.push("Shift");
  parts.push(combo.key.toUpperCase());
  return parts.join("+");
}
