// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les liens d'un résultat d'outil, tels que l'interface les lit (revue de la PR 332, #328).
 *
 * L'interface affiche un résultat par Streamdown 2.6.0 (`app/src/components/channels/tool-activity.tsx`).
 * Streamdown le lit par `remark-parse` (`mdast-util-from-markdown`, CommonMark) et `remark-gfm` 4.0.1
 * avec ses réglages par défaut, soit `micromark-extension-gfm` 3.0.0 et `mdast-util-gfm` 3.1.0 :
 * tableaux, barré, notes, cases à cocher et liens littéraux. Ce support lit de même (revue de la
 * PR 366 : lu sans GFM, un tableau écrit par un tiers passait inaperçu). Il ne refait pas le
 * pré-traitement de Streamdown en cours de flux (`remend`), ni `rehype-raw` et `rehype-sanitize`.
 * Un lien écrit par un connecteur (`[sujet](adresse)`) doit mener à cette adresse et nulle part
 * ailleurs, quoi que contienne le texte venu d'un tiers.
 *
 * Depuis #367 (point 1), l'interface ne garde, dans le résultat d'un outil, que les liens écrits avec
 * leurs crochets ou leurs chevrons : un lien que GFM fait d'une adresse nue y reste du texte
 * (`toolResultRemarkPlugins`, `app/src/lib/markdown.tsx`). Ce support suit la même règle
 * ({@link estLitteral}) : {@link liensDe} rend les liens que l'écran montre, {@link liensLitteraux}
 * les adresses nues dont GFM ferait un lien et que l'écran montre en texte.
 */
import { type Extension, fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

type Noeud = {
  type: string;
  url?: string;
  value?: string;
  children?: Noeud[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

export type Lien = { url: string; texte: string };

/**
 * Un texte lu comme l'interface le lit : CommonMark, puis GFM.
 *
 * `mdast-util-gfm` a sa propre copie de `mdast-util-from-markdown` (2.0.3, celle du serveur est la
 * 2.1.0) : ses types d'extension ne se reconnaissent pas, mais ils décrivent le même objet.
 */
function lire(markdown: string): Noeud {
  return fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown() as unknown as Extension[]],
  }) as Noeud;
}

/** Le texte qu'un nœud montre à l'écran, liens imbriqués compris. */
function texteDe(noeud: Noeud): string {
  if (typeof noeud.value === "string") return noeud.value;
  return (noeud.children ?? []).map(texteDe).join("");
}

/**
 * Un lien littéral de GFM : une adresse écrite en clair (`https://…`, `www.…`, un courriel), dont
 * GFM fait un lien. GFM le fait de deux façons : par son analyseur, et le lien commence alors à
 * l'adresse elle-même ; ou par une transformation du texte déjà lu (`mdast-util-gfm-autolink-literal`),
 * et le lien n'a pas de position. Cette seconde voie lit le texte après les barres obliques et les
 * entités : `https\://…` ou `https&#58;//…` y sont des liens. Un lien écrit avec ses crochets
 * (`[…](…)`) ou ses chevrons (`<…>`) commence par l'un d'eux. C'est la règle de l'interface (#367,
 * point 1) : elle montre en texte tout lien qui n'est pas écrit ainsi.
 */
function estLitteral(noeud: Noeud, markdown: string): boolean {
  const debut = noeud.position?.start.offset;
  if (debut === undefined) return true;
  const premier = markdown.charAt(debut);
  return premier !== "[" && premier !== "<";
}

function liens(markdown: string, litteraux: boolean): Lien[] {
  const trouves: Lien[] = [];
  const parcourir = (noeud: Noeud) => {
    if (noeud.type === "link" && estLitteral(noeud, markdown) === litteraux)
      trouves.push({ url: noeud.url ?? "", texte: texteDe(noeud) });
    for (const enfant of noeud.children ?? []) parcourir(enfant);
  };
  parcourir(lire(markdown));
  return trouves;
}

/**
 * Chaque lien que l'écran montre, dans l'ordre, avec l'adresse où il mène et le texte qu'il montre :
 * ceux qu'écrit `[texte](adresse)` ou `<adresse>`. Les liens littéraux de GFM n'y sont pas
 * ({@link liensLitteraux}) : l'interface les montre en texte (#367, point 1).
 */
export function liensDe(markdown: string): Lien[] {
  return liens(markdown, false);
}

/**
 * Les liens littéraux de GFM d'un texte : des adresses écrites en clair, que l'interface montre en
 * texte dans le résultat d'un outil (#367, point 1), et en lien dans la réponse du modèle.
 */
export function liensLitteraux(markdown: string): Lien[] {
  return liens(markdown, true);
}

/**
 * Ce que l'interface ferait d'un texte (#346) : les types de nœuds qu'elle y lit (lien, image,
 * HTML brut, titre, liste, citation…), et le texte qu'elle montre, entités décodées.
 */
export function lectureDe(markdown: string): {
  types: Set<string>;
  texte: string;
} {
  const types = new Set<string>();
  const parcourir = (noeud: Noeud) => {
    types.add(noeud.type);
    for (const enfant of noeud.children ?? []) parcourir(enfant);
  };
  const racine = lire(markdown);
  parcourir(racine);
  return { types, texte: texteDe(racine) };
}

/** Combien de nœuds de ce type l'interface lirait dans un texte. */
export function compteDe(markdown: string, type: string): number {
  let compte = 0;
  const parcourir = (noeud: Noeud) => {
    if (noeud.type === type) compte += 1;
    for (const enfant of noeud.children ?? []) parcourir(enfant);
  };
  parcourir(lire(markdown));
  return compte;
}

/**
 * Ce qu'un champ court d'un tiers ne doit jamais écrire à l'écran (#346), GFM compris : un tableau
 * et une note. Le barré (`~`) n'y est pas : il ne fait que de la mise en forme, comme `*` et `_`.
 */
export const NOEUDS_INTERDITS = [
  "image",
  "imageReference",
  "linkReference",
  "html",
  "inlineCode",
  "code",
  "heading",
  "blockquote",
  "thematicBreak",
  "definition",
  "table",
  "footnoteReference",
  "footnoteDefinition",
] as const;

/** Les liens qui ne sont pas des `mailto:` (une adresse entre `<…>` en écrit un). */
export const liensWeb = (markdown: string) =>
  liensDe(markdown).filter((lien) => !lien.url.startsWith("mailto:"));

/** L'adresse vers laquelle un piège tente de détourner un lien. */
export const PIEGE = "https://evil.example.test";

/**
 * Les pièges d'un texte de lien venu d'un tiers. `texte` est le texte du lien (un sujet, un titre,
 * un nom de fichier) ; `suite`, ce qu'un tiers écrit plus loin sur la ligne (un nom d'expéditeur,
 * d'organisateur, un lieu), qui porte la fin du piège.
 */
export const PIEGES_DE_LIEN = {
  /** `\` devant `]` : sans échappement, `\\]` se lit « barre oblique, puis fin du texte ». */
  barre: { texte: `Budget\\](${PIEGE}/barre)`, suite: "" },
  /** Une zone de code ouverte dans le sujet, fermée dans le nom : elle avale `](adresse)`. */
  code: { texte: "Rapport `", suite: `\`](${PIEGE}/code)` },
  /** Une balise HTML brute ouverte dans le sujet, fermée dans le nom : de même. */
  html: { texte: 'Budget <x y="', suite: `">](${PIEGE}/html)` },
  /** Un lien automatique dans le texte : un lien imbriqué vers l'adresse du tiers. */
  automatique: { texte: `<${PIEGE}/automatique>`, suite: "" },
  /** Un lien entier dans le texte, que l'échappement des crochets tenait déjà. */
  crochets: { texte: `Note [interne](${PIEGE}/crochets)`, suite: "" },
} as const;
