// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les liens d'un résultat d'outil, tels que l'interface les lit (revue de la PR 332, #328).
 *
 * L'interface affiche un résultat par streamdown, qui le lit avec `mdast-util-from-markdown`
 * (CommonMark) : c'est le même analyseur, celui que le serveur utilise déjà (`channels/text.ts`).
 * Un lien écrit par un connecteur (`[sujet](adresse)`) doit mener à cette adresse et nulle part
 * ailleurs, quoi que contienne le texte venu d'un tiers.
 */
import { fromMarkdown } from "mdast-util-from-markdown";

type Noeud = {
  type: string;
  url?: string;
  value?: string;
  children?: Noeud[];
};

export type Lien = { url: string; texte: string };

/** Le texte qu'un nœud montre à l'écran, liens imbriqués compris. */
function texteDe(noeud: Noeud): string {
  if (typeof noeud.value === "string") return noeud.value;
  return (noeud.children ?? []).map(texteDe).join("");
}

/** Chaque lien du texte, dans l'ordre, avec l'adresse où il mène et le texte qu'il montre. */
export function liensDe(markdown: string): Lien[] {
  const liens: Lien[] = [];
  const parcourir = (noeud: Noeud) => {
    if (noeud.type === "link")
      liens.push({ url: noeud.url ?? "", texte: texteDe(noeud) });
    for (const enfant of noeud.children ?? []) parcourir(enfant);
  };
  parcourir(fromMarkdown(markdown) as Noeud);
  return liens;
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
  const racine = fromMarkdown(markdown) as Noeud;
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
  parcourir(fromMarkdown(markdown) as Noeud);
  return compte;
}

/** Ce qu'un champ court d'un tiers ne doit jamais écrire à l'écran (#346). */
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
