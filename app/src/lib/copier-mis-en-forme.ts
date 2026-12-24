// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { type Extension, fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

type Racine = ReturnType<typeof fromMarkdown>;
type Noeud = Racine["children"][number];

/**
 * Escouade (#2110) : une réponse en Markdown, copiée sous deux formes. Un traitement de texte ou un
 * courriel prend la version mise en forme (`text/html`) : titres, gras, listes, tableaux, liens. Un
 * champ de texte simple prend le Markdown (`text/plain`), comme avant.
 *
 * RIEN DU MODÈLE N'EST DU HTML. Le Markdown est lu en arbre, par l'analyseur de l'écran, et seul cet
 * arbre est écrit : une balise devient du texte, sauf `<br>`, qui va à la ligne ; un lien qui n'est ni
 * web ni courriel perd son adresse. Une image chargerait une adresse extérieure à l'ouverture du
 * document (#387) : il n'en sort que son texte et son adresse.
 */
export function reponseEnHtml(markdown: string): string {
  const racine = fromMarkdown(markdown, {
    extensions: [gfm()],
    // `mdast-util-gfm` a ses propres types, d'une autre version du même analyseur.
    mdastExtensions: [gfmFromMarkdown() as unknown as Extension[]],
  });
  // Un document à part ne charge rien et n'exécute rien.
  const page = document.implementation.createHTMLDocument("");
  const adresses = new Map<string, string>();
  for (const noeud of racine.children)
    if (noeud.type === "definition") adresses.set(noeud.identifier, noeud.url);
  page.body.append(...ecrire(racine.children, { page, adresses }));
  return page.body.innerHTML;
}

type Ecriture = {
  page: Document;
  adresses: ReadonlyMap<string, string>;
  /** Dans une liste serrée, un point n'a pas de paragraphe : son texte suit la puce. */
  serre?: boolean;
};

function ecrire(noeuds: readonly Noeud[], ecriture: Ecriture): Node[] {
  return noeuds.flatMap((noeud) => ecrireUn(noeud, ecriture));
}

function ecrireUn(noeud: Noeud, ecriture: Ecriture): Node[] {
  const { page, adresses } = ecriture;
  const element = (
    nom: string,
    enfants: readonly (Node | string)[],
    attributs: Record<string, string> = {},
  ): Node[] => {
    const cree = page.createElement(nom);
    for (const [cle, valeur] of Object.entries(attributs))
      cree.setAttribute(cle, valeur);
    cree.append(...enfants);
    return [cree];
  };
  /** L'écran montre un retour à la ligne simple : la copie le garde. */
  const enLignes = (texte: string): Node[] =>
    texte
      .split("\n")
      .flatMap((ligne, rang) => [
        ...(rang ? element("br", []) : []),
        page.createTextNode(ligne),
      ]);
  const dedans = (nom: string, attributs?: Record<string, string>) =>
    element(
      nom,
      ecrire("children" in noeud ? (noeud.children as Noeud[]) : [], ecriture),
      attributs,
    );
  const lien = (adresse: string | undefined) =>
    adresse && /^(?:https?:|mailto:)/i.test(adresse)
      ? dedans("a", { href: adresse })
      : ecrire(
          "children" in noeud ? (noeud.children as Noeud[]) : [],
          ecriture,
        );

  switch (noeud.type) {
    case "text":
      return enLignes(noeud.value);
    case "html":
      return /^<br\s*\/?>$/i.test(noeud.value.trim())
        ? element("br", [])
        : enLignes(noeud.value);
    case "break":
      return element("br", []);
    case "paragraph":
      return ecriture.serre ? ecrire(noeud.children, ecriture) : dedans("p");
    case "heading":
      return dedans(`h${noeud.depth}`);
    case "strong":
      return dedans("strong");
    case "emphasis":
      return dedans("em");
    case "delete":
      return dedans("del");
    case "inlineCode":
      return element("code", [noeud.value]);
    case "code":
      return element("pre", element("code", [noeud.value]));
    case "blockquote":
      return element(
        "blockquote",
        ecrire(noeud.children, { ...ecriture, serre: false }),
      );
    case "thematicBreak":
      return element("hr", []);
    case "link":
      return lien(noeud.url);
    case "linkReference":
      return lien(adresses.get(noeud.identifier));
    case "image":
      return enLignes([noeud.alt, noeud.url].filter(Boolean).join(" : "));
    case "imageReference":
      return enLignes(noeud.alt ?? "");
    case "list": {
      const serre =
        !noeud.spread && noeud.children.every((point) => !point.spread);
      return element(
        noeud.ordered ? "ol" : "ul",
        ecrire(noeud.children, { ...ecriture, serre }),
        noeud.ordered && noeud.start !== 1 ? { start: `${noeud.start}` } : {},
      );
    }
    case "listItem": {
      const point = ecrire(noeud.children, ecriture);
      // Une case à cocher est un champ de formulaire : un document garde son signe.
      const texte = ecriture.serre ? undefined : point[0];
      if (typeof noeud.checked === "boolean") {
        const signe = page.createTextNode(noeud.checked ? "☑ " : "☐ ");
        if (texte?.nodeName === "P")
          texte.insertBefore(signe, texte.firstChild);
        else point.unshift(signe);
      }
      return element("li", point);
    }
    case "table":
      // Sans bordure écrite, Writer et Word collent un tableau sans traits.
      return element(
        "table",
        noeud.children.flatMap((ligne, rang) =>
          element(
            "tr",
            ligne.children.flatMap((cellule, colonne) => {
              const cote = noeud.align?.[colonne];
              return element(
                rang ? "td" : "th",
                ecrire(cellule.children, ecriture),
                cote ? { align: cote } : {},
              );
            }),
          ),
        ),
        { border: "1", cellpadding: "4", style: "border-collapse:collapse" },
      );
    case "footnoteReference":
      return element("sup", [`[${noeud.label ?? noeud.identifier}]`]);
    case "footnoteDefinition":
      return element("p", [
        `[${noeud.label ?? noeud.identifier}] `,
        ...ecrire(noeud.children, { ...ecriture, serre: true }),
      ]);
    default:
      return [];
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
