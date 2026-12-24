// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Locator, Page } from "playwright";
import type { SnapshotElement } from "./aria-snapshot";
import { cutAtCodeUnits } from "./aria-snapshot";
import { FieldValueError } from "./enter-text";
import { HIDDEN_FIELD_SELECTOR, MASKED_VALUE } from "./secret-masking";

/**
 * Le texte déjà présent dans une zone d'édition (#1987).
 *
 * Remplir une zone d'édition, c'est remplacer tout ce qu'elle contient : dans un éditeur de document,
 * un paragraphe demandé effaçait le document entier. L'ordinateur refuse donc de remplir une zone qui
 * contient déjà quelque chose, sauf si l'appel dit quoi en faire : le remplacer, ou écrire à la suite.
 * Un champ ordinaire se remplace comme avant, sauf un grand texte dont l'instantané ne montre que le
 * début ({@link SHOWN_VALUE}) : le collègue IA ne saurait pas ce qu'il efface.
 */
/** Ce que l'instantané montre d'une valeur, en signes. */
const SHOWN_VALUE = 200;

export const ALREADY_FILLED =
  'That field already contains text, and filling it would erase all of it, so nothing was typed. To keep that text and add yours at the end, call this again with existing set to "append", starting your text with a line break for a new paragraph. Set existing to "replace" only if the person asked for that text to be replaced, or if you wrote it yourself.';

export const CANNOT_APPEND =
  "Text cannot be added at the end of this field, so nothing was typed and what it holds is unchanged. Take a snapshot to see what it holds. Fill it without existing only if that can be replaced.";

/**
 * Ce que contient une zone d'édition, ou undefined pour tout autre élément. Exécutée dans la page.
 *
 * Le texte d'invite de Slate est dans la zone elle-même ; celui des autres éditeurs est à côté, ou
 * dessiné par la feuille de style. Un tableau ou une image sans un mot est un contenu aussi.
 */
function editorContent(
  element: Element,
  { hidden, limit }: { hidden: string; limit: number },
): { text: string; filled: boolean; hidden: boolean } | undefined {
  if (!(element as HTMLElement).isContentEditable) return undefined;
  const copy = element.cloneNode(true) as Element;
  for (const extra of Array.from(
    copy.querySelectorAll(
      "[data-slate-placeholder], .ProseMirror-separator, script, style",
    ),
  ))
    extra.remove();
  // Un bloc ou un saut de ligne sépare deux mots, que `textContent` collerait.
  for (const block of Array.from(
    copy.querySelectorAll(
      "p, div, li, br, tr, td, th, pre, h1, h2, h3, h4, h5, h6",
    ),
  ))
    block.after(" ");
  const text = (copy.textContent ?? "")
    .replace(/[\u200b\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    text: text.slice(0, limit),
    filled:
      text !== "" ||
      copy.querySelector(
        "img, video, audio, canvas, iframe, object, embed, table, hr, input",
      ) !== null,
    hidden:
      element.querySelector(hidden) !== null ||
      element.closest(hidden) !== null,
  };
}

/** Vrai quand remplir ce champ effacerait un texte que le collègue IA n'a pas dit de remplacer. */
export async function wouldErase(
  field: Locator,
  timeout: number,
): Promise<boolean> {
  const content = await field.evaluate(
    editorContent,
    { hidden: HIDDEN_FIELD_SELECTOR, limit: 1 },
    { timeout },
  );
  if (content) return content.filled;
  return field.evaluate(
    (element, shown) =>
      element instanceof HTMLTextAreaElement && element.value.length > shown,
    SHOWN_VALUE,
    { timeout },
  );
}

/**
 * Le curseur à la fin du champ, qui prend le focus. Exécutée dans la page. Faux quand on n'écrit pas à
 * la suite dans cet élément : une liste, une case, une date.
 */
function caretAtEnd(element: Element): boolean {
  const html = element as HTMLElement;
  /** La page peut donner le focus à un autre champ, où le texte irait. */
  const holdsFocus = (): boolean => {
    const active = (element.getRootNode() as Document | ShadowRoot)
      .activeElement as HTMLElement | null;
    return (
      active === element ||
      (active?.isContentEditable === true &&
        (active.contains(element) || element.contains(active)))
    );
  };
  if (html.isContentEditable) {
    // Un lien dans la zone ne prend pas le focus : c'est la zone qui le prend.
    let host = html;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    host.focus();
    if (!holdsFocus()) return false;
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = element.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }
  if (
    !(element instanceof HTMLTextAreaElement) &&
    !(element instanceof HTMLInputElement)
  )
    return false;
  try {
    // Lève une erreur sur un champ sans curseur de texte (date, nombre, case).
    element.setSelectionRange(element.value.length, element.value.length);
  } catch {
    return false;
  }
  if (element.selectionEnd === null) return false;
  html.focus();
  return holdsFocus();
}

/**
 * Écrit `text` à la suite de ce que le champ contient, sans rien effacer. Ce qu'une personne y a tapé
 * pendant qu'elle avait la main y est toujours : le champ garde donc sa marque (secret-masking.ts).
 */
export async function addText(
  target: Page,
  field: Locator,
  text: string,
  acting: { timeout: number; signal?: AbortSignal },
): Promise<void> {
  const { timeout, signal } = acting;
  // `isEditable` lève une erreur sur un élément qui n'est pas un champ : `caretAtEnd` le dit mieux.
  const editable = await field.isEditable({ timeout }).catch(() => true);
  signal?.throwIfAborted();
  if (!editable || !(await field.evaluate(caretAtEnd, undefined, { timeout })))
    throw new FieldValueError(CANNOT_APPEND);
  signal?.throwIfAborted();
  await target.keyboard.insertText(text);
}

/**
 * Les éléments de l'instantané, chaque zone d'édition avec le début de son texte. L'arbre
 * d'accessibilité ne le donne pas comme valeur : elle se lisait comme un champ vide.
 */
export async function withEditorContents(
  target: Page,
  elements: SnapshotElement[],
): Promise<SnapshotElement[]> {
  return Promise.all(
    elements.map(async (element) => {
      if (
        element.value !== undefined ||
        !["textbox", "searchbox", "combobox"].includes(element.role)
      )
        return element;
      const content = await target
        .locator(`aria-ref=${element.ref}`)
        .evaluate(
          editorContent,
          { hidden: HIDDEN_FIELD_SELECTOR, limit: SHOWN_VALUE + 1 },
          { timeout: 1_000 },
        )
        .catch(() => undefined);
      if (!content?.filled) return element;
      if (content.hidden) return { ...element, value: MASKED_VALUE };
      return {
        ...element,
        value:
          cutAtCodeUnits(content.text, SHOWN_VALUE) || "[contains no text]",
      };
    }),
  );
}
