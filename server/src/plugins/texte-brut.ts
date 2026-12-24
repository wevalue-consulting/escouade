// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type Extension, fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

type Racine = ReturnType<typeof fromMarkdown>;
type Nodes = Racine | Racine["children"][number];
type Table = Extract<Nodes, { type: "table" }>;

/**
 * Escouade (#2111) : le corps d'un courriel, d'un brouillon ou d'une invitation part en texte brut. Le
 * modèle y recopie volontiers le Markdown du compte rendu qu'il vient d'écrire, et le destinataire
 * lisait `## Décisions`, `**adopté**` et `|---|---|`. Ces signes sont retirés AVANT la carte de
 * validation (`readBeforeApproval`), comme les barres obliques d'échappement (#412) : la personne
 * valide exactement ce qui part.
 *
 * SEULS LES SIGNES PARTENT. Le texte est lu comme l'écran le lit (CommonMark et GFM), puis coupé aux
 * positions trouvées : les lignes, les espaces et tout ce qui n'est pas une mise en forme restent.
 *  - un titre `## X` devient `X`, le gras, l'italique et le code en ligne perdent leurs signes ;
 *  - `[texte](adresse)` devient `texte (adresse)` : l'adresse n'est jamais cachée ;
 *  - chaque ligne d'un tableau devient `- Action : Chiffrer ; Échéance : 20 janvier`.
 *
 * RESTENT, ET C'EST VOULU : les puces, les numéros, `>` et `---`, qu'un courriel en texte brut emploie
 * aussi ; un titre souligné ; un bloc de code ; `~~barré~~`, dont le texte se lirait comme valable
 * sans ses signes ; une étoile entre deux lettres ou deux chiffres (`2*3*4`) ; `__init__`.
 */
export function sansMiseEnForme(texte: string): string {
  // Aucun courriel ni brouillon de la messagerie n'est plus long, et l'analyse coûterait trop au-delà.
  if (texte.length > MAX_ANALYSE) return texte;
  // Un signe peut en cacher un autre (`**# Titre**`). La reprise d'un appel validé repasse par ici :
  // elle ne doit plus rien changer à ce que la carte a montré.
  let ecrit = texte;
  for (let tour = 0; tour < MAX_TOURS; tour++) {
    let suivant: string;
    try {
      suivant = unTour(ecrit);
    } catch {
      // Des milliers de citations imbriquées débordent l'analyseur : le texte reste celui du modèle.
      return texte;
    }
    if (suivant === ecrit) return ecrit;
    ecrit = suivant;
  }
  // Pas de forme stable : rien n'est changé, et la carte montre le texte du modèle.
  return texte;
}

/** Les arguments d'une écriture, `cle` passée par {@link sansMiseEnForme}, ou null si rien ne change. */
export function champSansMiseEnForme(
  args: Record<string, unknown>,
  cle: string,
): Record<string, unknown> | null {
  const texte = args[cle];
  if (typeof texte !== "string") return null;
  const ecrit = sansMiseEnForme(texte);
  return ecrit === texte ? null : { ...args, [cle]: ecrit };
}

/** Dit au modèle, dans la description du champ : le mieux est qu'il n'écrive pas ces signes. */
export const TEXTE_BRUT =
  "Sent as plain text: no Markdown (no #, **, tables or [text](link)).";
export const CORPS_EN_TEXTE_BRUT = `The text of the message. ${TEXTE_BRUT}`;

const MAX_ANALYSE = 20_000;
const MAX_TOURS = 5;

/** `texte.slice(debut, fin)` remplacé par `par`. */
type Coupe = { debut: number; fin: number; par: string };

const LETTRE = /[\p{L}\p{N}]/u;

function unTour(texte: string): string {
  const racine = fromMarkdown(texte, {
    // `~30 à ~40` n'est pas barré.
    extensions: [gfm({ singleTilde: false })],
    // `mdast-util-gfm` a ses propres types, d'une autre version du même analyseur.
    mdastExtensions: [gfmFromMarkdown() as unknown as Extension[]],
  });
  const coupes: Coupe[] = [];
  relever(racine, texte, coupes, false);
  return appliquer(texte, 0, texte.length, coupes);
}

function appliquer(
  texte: string,
  debut: number,
  fin: number,
  coupes: readonly Coupe[],
): string {
  let ecrit = "";
  let ici = debut;
  for (const coupe of [...coupes].sort((a, b) => a.debut - b.debut)) {
    if (coupe.debut < ici || coupe.fin > fin) continue;
    ecrit += texte.slice(ici, coupe.debut) + coupe.par;
    ici = coupe.fin;
  }
  return ecrit + texte.slice(ici, fin);
}

function bornes(noeud: Nodes): [number, number] | null {
  const debut = noeud.position?.start.offset;
  const fin = noeud.position?.end.offset;
  return debut === undefined || fin === undefined ? null : [debut, fin];
}

function relever(
  noeud: Nodes,
  texte: string,
  coupes: Coupe[],
  cite: boolean,
): void {
  const place = bornes(noeud);
  if (!place) return;
  const [debut, fin] = place;
  if (noeud.type === "table") {
    // Les lignes d'un tableau cité portent les `>` de la citation : il reste tel quel.
    if (!cite) coupes.push({ debut, fin, par: tableauEnLignes(noeud, texte) });
    return;
  }
  if (noeud.type === "inlineCode") {
    const signes = /^`+/.exec(texte.slice(debut, fin))?.[0].length ?? 0;
    coupes.push(
      { debut, fin: debut + signes, par: "" },
      { debut: fin - signes, fin, par: "" },
    );
    return;
  }
  if (noeud.type === "image") {
    coupes.push({ debut, fin, par: avecAdresse(noeud.alt ?? "", noeud.url) });
    return;
  }
  if (!("children" in noeud)) return;
  const dedans = [
    noeud.children[0] && bornes(noeud.children[0]),
    noeud.children.at(-1) && bornes(noeud.children.at(-1) as Nodes),
  ];
  const premier = dedans[0]?.[0];
  const dernier = dedans[1]?.[1];
  if (premier !== undefined && dernier !== undefined) {
    const garder = (suite = "") =>
      coupes.push(
        { debut, fin: premier, par: "" },
        { debut: dernier, fin, par: suite },
      );
    if (noeud.type === "heading") {
      // Un titre souligné (`Titre` puis `-----`) se lit bien en texte brut.
      if (texte[debut] === "#") garder();
    } else if (noeud.type === "strong" || noeud.type === "emphasis") {
      const colle =
        LETTRE.test(texte[debut - 1] ?? "") || LETTRE.test(texte[fin] ?? "");
      // `__init__` est un nom de fichier.
      const nom = /^__\w+__$/.test(texte.slice(debut, fin));
      if (!colle && !nom) garder();
    } else if (noeud.type === "link" && texte[debut] === "[") {
      const dit = texte.slice(premier, dernier);
      garder(avecAdresse(dit, noeud.url).slice(dit.length));
    }
  }
  for (const enfant of noeud.children)
    relever(enfant, texte, coupes, cite || noeud.type === "blockquote");
}

/** `texte (adresse)` ; l'adresse seule quand le texte la dit déjà. */
function avecAdresse(texte: string, adresse: string): string {
  const nue = adresse.replace(/^mailto:/i, "");
  if (!nue || texte === nue || texte === adresse) return texte;
  return texte ? `${texte} (${nue})` : nue;
}

function tableauEnLignes(tableau: Table, texte: string): string {
  const [entetes = [], ...lignes] = tableau.children.map((ligne) =>
    ligne.children.map((cellule) => {
      const coupes: Coupe[] = [];
      for (const enfant of cellule.children)
        relever(enfant, texte, coupes, false);
      const debut = cellule.children[0] && bornes(cellule.children[0])?.[0];
      const dernier = cellule.children.at(-1);
      const fin = dernier && bornes(dernier)?.[1];
      if (debut === undefined || fin === undefined) return "";
      return appliquer(texte, debut, fin, coupes)
        .replaceAll("\\|", "|")
        .replace(/<br\s*\/?>/gi, ", ")
        .trim();
    }),
  );
  if (lignes.length === 0) return entetes.filter(Boolean).join(" ; ");
  return lignes
    .map((ligne) =>
      ligne
        .map((valeur, rang) => {
          const entete = entetes[rang];
          return valeur && entete ? `${entete} : ${valeur}` : valeur;
        })
        .filter(Boolean)
        .join(" ; "),
    )
    .filter(Boolean)
    .map((ligne) => `- ${ligne}`)
    .join("\n");
}
