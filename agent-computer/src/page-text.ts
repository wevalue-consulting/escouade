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
    // Leur contenu ne s'affiche que si le navigateur ne sait pas les montrer.
    "audio",
    "canvas",
    "iframe",
    "video",
  ]);
  /*
   * Un formulaire répond par son champ « matches » ou « childNodes » s'il en a un de ce nom, et une page peut
   * avoir son propre `Text` : ces lectures passent donc par le prototype du navigateur, et le genre d'un nœud par
   * son numéro.
   */
  const native = (
    name: string,
    of: object = document.documentElement,
  ): PropertyDescriptor => {
    let from: object | null = of;
    while (from && !Object.hasOwn(from, name))
      from = Object.getPrototypeOf(from);
    return (from && Object.getOwnPropertyDescriptor(from, name)) ?? {};
  };
  const localName = native("localName").get;
  const childNodes = native("childNodes").get;
  const matches = native("matches").value;
  const checkVisibility = native("checkVisibility").value;
  /** Ce qu'un texte occupe à l'écran, ligne par ligne. */
  const rectsOf = (node: Text): DOMRect[] => {
    // Sur le prototype : une image nommée « createRange » passerait devant.
    const range: Range = native(
      "createRange",
      Object.getPrototypeOf(document),
    ).value.call(document);
    range.selectNodeContents(node);
    return Array.from(range.getClientRects());
  };

  let text = "";
  /** Ce qui sépare du texte précédent, écrit seulement si du texte suit. */
  let lines = 0;
  let tabs = 0;
  let space = false;
  /** Dans une cellule où rien n'est encore écrit : ses blocs n'y ouvrent pas de ligne. */
  let freshCell = false;
  /** Les cellules déjà vues dans la ligne du tableau. */
  let cells = 0;
  /** Le dernier texte écrit, pour voir si la page écarte le suivant. */
  let last: Text | undefined;
  /** Une image, une case ou un dessin depuis ce texte. */
  let pictured = false;

  const newLine = (count: number) => {
    if (freshCell || count === 0) return;
    lines = Math.max(lines, count);
    tabs = 0;
  };
  const write = (piece: string) => {
    if (lines > 0 && text) text += "\n".repeat(lines);
    if (tabs > 0) text += "\t".repeat(tabs);
    else if (space && lines === 0 && text) text += " ";
    text += piece;
    lines = 0;
    tabs = 0;
    space = false;
    freshCell = false;
  };
  /** La boîte où un texte se met à la ligne : le bloc, la cellule ou le bouton qui le contient. */
  const boxOf = ({ parentElement }: Text): Element | null => {
    let box = parentElement;
    while (
      box?.parentElement &&
      /^(inline|contents)$/.test(getComputedStyle(box).display)
    )
      box = box.parentElement;
    return box;
  };
  /** La page laisse-t-elle un blanc entre la fin d'un texte et le début du suivant ? */
  const apart = (before: Text, after: Text): boolean => {
    const one = rectsOf(before).at(-1);
    const two = rectsOf(after)[0];
    if (!one || !two) return false;
    // Le milieu du plus petit est dans la hauteur du plus grand : deux lignes serrées se chevauchent
    // sans aller jusque-là, et un exposant ou une petite unité y est.
    const sameLine =
      Math.abs(one.top + one.bottom - two.top - two.bottom) <
      Math.max(one.height, two.height);
    if (sameLine)
      return Math.max(two.left - one.right, one.left - two.right) > 1;
    // À la ligne : un mot ou une adresse qui se poursuit dans sa boîte, ou un autre bouton, une image.
    return pictured || boxOf(before) !== boxOf(after);
  };

  const readText = (node: Text, style: CSSStyleDeclaration) => {
    if (style.visibility !== "visible") return;
    // Seuls ces blancs se replient : une espace insécable sépare « 12 » de « 450 € ».
    const kept = /^(pre|break-spaces)/.test(style.whiteSpace);
    const raw = kept ? node.data : node.data.replace(/[ \t\n\r\f]+/g, " ");
    // Entre deux cases d'une grille, des blancs gardés ne s'affichent pas.
    if (kept && !raw.trim() && rectsOf(node).length === 0) return;
    const words = kept ? raw : raw.replace(/^ | $/g, "");
    if (!words) {
      if (raw) space = true;
      return;
    }
    if (!kept && raw.startsWith(" ")) space = true;
    if (last && last.nextSibling !== node && !space && lines + tabs === 0)
      space = apart(last, node);
    write(words);
    last = node;
    pictured = false;
    if (!kept && raw.endsWith(" ")) space = true;
  };

  const readChoice = (list: HTMLSelectElement) => {
    const open = list.multiple || list.size > 1;
    // Fermée, une liste ne montre que son choix.
    for (const { label } of open ? list.options : list.selectedOptions) {
      if (open) newLine(1);
      else space = true;
      if (label.trim()) write(label.trim());
    }
    if (open) newLine(1);
    else space = true;
    last = undefined;
  };

  const readInside = (
    element: Element,
    name: string,
    style: CSSStyleDeclaration,
  ) => {
    const masked = hidden.find(({ selector }) =>
      matches.call(element, selector),
    );
    if (masked) {
      // Un champ n'a pas de texte à lui : sa valeur se lit dans l'instantané, qui la masque aussi.
      if (name === "input" || name === "select") return;
      space = true;
      write(masked.instead);
      space = true;
      last = undefined;
      return;
    }
    if (name === "select") {
      if (style.visibility === "visible")
        readChoice(element as HTMLSelectElement);
      return;
    }
    const folded = name === "details" && !element.hasAttribute("open");
    for (const child of (childNodes?.call(element) ?? []) as ChildNode[])
      if (child.nodeType === 1) {
        if (!folded || localName?.call(child) === "summary")
          read(child as Element);
      } else if (child.nodeType === 3 && !folded)
        readText(child as Text, style);
  };

  const read = (element: Element) => {
    if (text.length > enough) return;
    const name: string = localName?.call(element);
    if (/^(img|input|svg|video|canvas|iframe)$/.test(name)) pictured = true;
    if (NEVER.has(name)) return;
    if (name === "br") {
      // Deux de suite laissent une ligne vide.
      newLine(Math.min(lines + 1, 2));
      return;
    }
    const style = getComputedStyle(element);
    const { display } = style;
    // `contents` n'a pas de boîte à lui, et ses enfants en ont une.
    if (display !== "contents" && !checkVisibility.call(element)) return;
    if (style.contentVisibility === "hidden") return;

    if (display === "table-cell") {
      // Une tabulation par cellule, vide ou non : la suivante reste dans sa colonne.
      if (cells > 0) tabs += 1;
      const before = { cells, freshCell, length: text.length };
      cells = 0;
      freshCell = true;
      readInside(element, name, style);
      if (text.length > before.length) {
        lines = 0;
        tabs = 0;
        space = false;
      }
      freshCell = before.freshCell && text.length === before.length;
      cells = before.cells + ((element as HTMLTableCellElement).colSpan || 1);
      tabs += ((element as HTMLTableCellElement).colSpan || 1) - 1;
      return;
    }
    const around = /^(inline|contents|ruby)/.test(display)
      ? 0
      : name === "p"
        ? 2
        : 1;
    newLine(around);
    const before = cells;
    if (display === "table-row") cells = 0;
    readInside(element, name, style);
    cells = before;
    newLine(around);
  };

  if (document.body) read(document.body);
  return text;
}

/** La page a-t-elle du texte, affiché ou pas encore ? Sérialisée dans la page, elle aussi. */
export function hasText(): boolean {
  if (!document.body) return false;
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { nodeValue, parentNode } = texts.currentNode;
    if (
      nodeValue?.trim() &&
      !/^(script|style|noscript|template)$/i.test(parentNode?.nodeName ?? "")
    )
      return true;
  }
  return false;
}
