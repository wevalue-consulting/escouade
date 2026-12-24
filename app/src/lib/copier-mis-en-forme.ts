// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

/**
 * Escouade (#2110) : une réponse en Markdown, copiée sous deux formes. Un traitement de texte ou un
 * courriel prend la version mise en forme (`text/html`) : titres, gras, listes, tableaux, liens. Un
 * champ de texte simple prend le Markdown (`text/plain`), comme avant.
 *
 * LE HTML EST SÛR SANS NETTOYAGE À PART : `micromark` écrit une balise du modèle comme du texte et vide
 * une adresse `javascript:`. Reste ce que l'application collée ferait seule. Une image chargerait une
 * adresse extérieure à l'ouverture du document (#387) : il n'en sort que son texte et son adresse.
 */
export function reponseEnHtml(markdown: string): string {
  const html = micromark(markdown, {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
  // Un document de `DOMParser` ne charge rien et n'exécute rien.
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const image of page.querySelectorAll("img")) {
    const texte = [image.alt, image.getAttribute("src")].filter(Boolean);
    image.replaceWith(texte.join(" : "));
  }
  for (const case_ of page.querySelectorAll('input[type="checkbox"]'))
    case_.replaceWith(case_.hasAttribute("checked") ? "☑" : "☐");
  retoursALaLigne(page);
  // Sans bordure écrite, Writer et Word collent un tableau sans traits.
  for (const tableau of page.querySelectorAll("table")) {
    tableau.setAttribute("border", "1");
    tableau.setAttribute("cellpadding", "4");
    tableau.setAttribute("style", "border-collapse:collapse");
  }
  return page.body.innerHTML;
}

const BLOC = /^(?:P|UL|OL|PRE|TABLE|BLOCKQUOTE|H[1-6]|HR|SECTION|BR)$/;

/**
 * Les lignes telles que l'écran les montre : un retour simple va à la ligne, et `<br>`, écrit dans une
 * cellule de tableau, aussi. Le reste du blanc sépare les balises, et un bloc de code garde le sien.
 */
function retoursALaLigne(page: Document): void {
  const textes: Text[] = [];
  const parcours = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
  while (parcours.nextNode()) textes.push(parcours.currentNode as Text);
  for (const texte of textes) {
    const parent = texte.parentElement;
    if (!parent?.closest("p, li, td, th, h1, h2, h3, h4, h5, h6")) continue;
    if (parent.closest("pre, code") || /^(?:UL|OL|T.*)$/.test(parent.tagName))
      if (!/^T[DH]$/.test(parent.tagName)) continue;
    const auBord = (voisin: ChildNode | null) =>
      BLOC.test(voisin?.nodeName ?? "") ||
      (!voisin && /^(?:LI|BLOCKQUOTE)$/.test(parent.tagName));
    let dit = texte.data;
    if (auBord(texte.previousSibling)) dit = dit.replace(/^\n/, "");
    if (auBord(texte.nextSibling)) dit = dit.replace(/\n$/, "");
    const lignes = dit.split(/\n|<br\s*\/?>/i);
    texte.replaceWith(
      ...lignes.flatMap((ligne, rang) =>
        rang ? [page.createElement("br"), ligne] : [ligne],
      ),
    );
  }
}

/**
 * Met la réponse au presse-papiers. Rejette quand le navigateur refuse la copie.
 *
 * Rien n'est attendu avant l'écriture : Safari n'accepte la copie que dans le geste de la personne.
 * Firefox n'a `ClipboardItem` que depuis la version 127, et nous promettons la 121 : là, et hors d'un
 * contexte sûr, c'est l'évènement `copy` de la page qui porte les deux formes.
 */
export async function copierMisEnForme(markdown: string): Promise<void> {
  const html = reponseEnHtml(markdown);
  if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([markdown], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    return;
  }
  if (copierParEvenement(markdown, html)) return;
  await navigator.clipboard.writeText(markdown);
}

function copierParEvenement(markdown: string, html: string): boolean {
  let pose = false;
  const poser = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", markdown);
    event.clipboardData.setData("text/html", html);
    // Sans cela, le navigateur copie la sélection, ou rien, à la place.
    event.preventDefault();
    event.stopImmediatePropagation();
    pose = true;
  };
  document.addEventListener("copy", poser, { capture: true });
  try {
    return document.execCommand("copy") && pose;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", poser, { capture: true });
  }
}
