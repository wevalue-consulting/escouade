// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le texte d'une page tel qu'elle est affichée (#1968).
 *
 * Il se lisait par `innerText` sur une copie de la page, pour en retirer les scripts et les champs à
 * masquer sans toucher à la page elle-même. Une copie n'est pas affichée : le navigateur n'y met ni saut
 * de ligne ni tabulation, et « Lot 1 », « 12 » et « 450 € » se lisaient « Lot 112450 € ». `innerText` sur
 * la page ne suffit pas : il colle deux étiquettes voisines, saute ce que la page n'a pas encore dessiné
 * plus bas (`content-visibility`), et montrerait ce qui doit rester masqué.
 *
 * La page est donc parcourue sur place, sans y rien changer : un saut de ligne entre deux blocs, une
 * tabulation entre deux cellules, une espace entre deux textes que la page écarte.
 *
 * Fonction sérialisée dans la page (`evaluate`) : elle n'utilise rien de ce module.
 */
export function pageText({
  hidden,
  enough,
}: {
  /** Ce qui se dit rempli sans dire de quoi (secret-masking.ts). */
  hidden: { selector: string; instead: string }[];
  /** S'arrêter une fois tant de signes lus : une page peut faire des mégaoctets. */
  enough: number;
}): string {
  const NEVER = new Set([
    "script",
    "style",
    "noscript",
    "svg",
    "template",
    "textarea",
  ]);
  let text = "";
  /** Ce qui sépare du texte précédent, écrit seulement si du texte suit. */
  let gap = "";
  /** Le bout du dernier texte, pour voir si la page écarte le suivant. */
  let last: Text | undefined;

  const wider = (wanted: string) => {
    const weight = (each: string) =>
      ["", " ", "\t", "\n", "\n\n"].indexOf(each);
    if (weight(wanted) > weight(gap)) gap = wanted;
  };
  const write = (piece: string) => {
    if (text) text += gap;
    text += piece;
    gap = "";
  };
  /** La page laisse-t-elle un blanc entre la fin d'un texte et le début du suivant ? */
  const apart = (before: Text, after: Text): boolean => {
    const range = document.createRange();
    range.selectNodeContents(before);
    const left = [...range.getClientRects()].at(-1);
    range.selectNodeContents(after);
    const right = range.getClientRects()[0];
    if (!left || !right) return false;
    return right.left - left.right > 1 || right.top >= left.bottom;
  };

  const readText = (node: Text, style: CSSStyleDeclaration) => {
    if (style.visibility !== "visible") return;
    const kept = /^(pre|break-spaces)/.test(style.whiteSpace);
    const raw = kept ? node.data : node.data.replace(/[ \t\n\r\f]+/g, " ");
    const words = kept ? raw : raw.trim();
    if (!words) {
      if (raw) wider(" ");
      return;
    }
    if (!kept && raw.startsWith(" ")) wider(" ");
    if (
      !gap &&
      last &&
      last.parentNode !== node.parentNode &&
      apart(last, node)
    )
      wider(" ");
    write(words);
    last = node;
    if (!kept && raw.endsWith(" ")) wider(" ");
  };

  const read = (element: Element) => {
    if (text.length > enough) return;
    const name = element.localName;
    if (NEVER.has(name)) return;
    if (name === "br") {
      wider("\n");
      return;
    }
    const style = getComputedStyle(element);
    const { display } = style;
    // `contents` n'a pas de boîte à lui, et ses enfants en ont une.
    if (display !== "contents" && !element.checkVisibility()) return;
    const around = /^(inline|contents|ruby)/.test(display)
      ? ""
      : display === "table-cell"
        ? "\t"
        : name === "p"
          ? "\n\n"
          : "\n";
    wider(around);
    const masked = hidden.find(({ selector }) => element.matches(selector));
    if (masked) {
      // Un champ n'a pas de texte à lui : sa valeur se lit dans l'instantané, qui la masque aussi.
      if (!["input", "select"].includes(name)) {
        wider(" ");
        write(masked.instead);
        wider(" ");
        last = undefined;
      }
    } else if (element instanceof HTMLSelectElement) {
      // Fermée, une liste ne montre que son choix.
      for (const { label } of element.selectedOptions)
        if (label.trim()) {
          wider(" ");
          write(label.trim());
          wider(" ");
        }
      last = undefined;
    } else {
      const slotted =
        element instanceof HTMLSlotElement ? element.assignedNodes() : [];
      for (const child of slotted.length
        ? slotted
        : (element.shadowRoot ?? element).childNodes)
        if (child instanceof Text) readText(child, style);
        else if (child instanceof Element) read(child);
    }
    wider(around);
  };

  if (document.body) read(document.body);
  return text;
}
