// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type Extension, fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { APPROVAL_PREVIEW_CHARS } from "../approvals/types";
import { sansEchappementMarkdown } from "./markdown-link";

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
 *  - un titre `## X` devient `X`, le gras et l'italique perdent leurs signes ;
 *  - `[texte](adresse)` devient `texte (adresse)` : l'adresse n'est jamais cachée ;
 *  - chaque ligne d'un tableau devient `- Action : Chiffrer ; Échéance : 20 janvier`, ou, dans un long
 *    texte, `Chiffrer ; 20 janvier` sous une ligne de titres.
 *
 * LE TEXTE NE S'ALLONGE PAS AU-DELÀ DE CE QUE LA CARTE MONTRE EN ENTIER. Sinon, un texte montré en
 * entier serait coupé sur sa carte, ou refusé pour une longueur que le modèle n'a pas écrite.
 *
 * RESTENT, ET C'EST VOULU : les puces, les numéros, `>` et `---`, qu'un courriel en texte brut emploie
 * aussi ; un titre souligné ; le code, dont chaque signe compte ; `~~barré~~`, dont le texte se lirait
 * comme valable sans ses signes ; une étoile entre deux lettres ou deux chiffres (`2*3*4`) ;
 * `__init__` ; un lien ou une image dont l'adresse s'écrit avec une entité ou un échappement, que
 * l'analyseur décode : `&#x202E;` deviendrait un caractère qui renverse l'affichage de la carte.
 */
export function sansMiseEnForme(texte: string): string {
  const limite = Math.max(texte.length, APPROVAL_PREVIEW_CHARS);
  return (
    jusquAuBout(texte, limite, true) ??
    jusquAuBout(texte, limite, false) ??
    texte
  );
}

/**
 * Un signe peut en cacher un autre (`**# Titre**`). La reprise d'un appel validé repart du texte de la
 * carte et repasse par ici, après le retrait des barres obliques : rien ne doit plus y changer, sans
 * quoi l'accord ne vaudrait plus. Null : pas de forme stable, ou un texte trop long.
 */
function jusquAuBout(
  texte: string,
  limite: number,
  titresRepetes: boolean,
): string | null {
  let ecrit = texte;
  for (let tour = 0; tour < MAX_TOURS; tour++) {
    // À chaque tour : retirer un signe ou une barre oblique peut découvrir ce que l'analyse craint.
    if (horsBornes(ecrit)) return null;
    let suivant: string;
    try {
      suivant = unTour(ecrit, titresRepetes);
    } catch {
      // Des citations très imbriquées débordent l'analyseur ; un tableau dépasserait la limite.
      return null;
    }
    if (suivant === ecrit) return ecrit;
    ecrit = sansEchappementMarkdown(suivant);
    if (ecrit.length > limite || !ecrit.trim()) return null;
  }
  return null;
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

/**
 * L'agenda CalDAV, dont les notes (`description`) partent en texte brut. La lecture avant la carte
 * reçoit déjà le texte sans signes, et ce qu'elle rend le porte : elle n'a rien à en savoir.
 */
export function notesEnTexteBrut<Reste extends unknown[], Rendu>(
  lire: (
    outil: string,
    args: Record<string, unknown>,
    ...reste: Reste
  ) => Promise<Rendu>,
) {
  return async (
    outil: string,
    args: Record<string, unknown>,
    ...reste: Reste
  ): Promise<Rendu | { args: Record<string, unknown> }> => {
    const ecrits = champSansMiseEnForme(args, "description");
    const rendu = await lire(outil, ecrits ?? args, ...reste);
    return rendu === null && ecrits ? { args: ecrits } : rendu;
  };
}

const MAX_ANALYSE = 20_000;
const MAX_SIGNES = 1_500;
/** Un tableau se lit en un temps qui croît plus vite que ses lignes. */
const MAX_LIGNES = 1_000;
const MAX_TOURS = 5;
/** Une ligne qui ouvre dix listes ou citations l'une dans l'autre : l'analyse coûterait des secondes. */
const IMBRIQUE = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|>[ \t]*){10}/m;

/** L'analyse est synchrone : un texte que personne n'écrit dans un courriel reste tel quel. */
const horsBornes = (texte: string) =>
  texte.length > MAX_ANALYSE ||
  (texte.match(/[*_`[\]|<>~]/g)?.length ?? 0) > MAX_SIGNES ||
  (texte.match(/\r\n|\r|\n/g)?.length ?? 0) > MAX_LIGNES ||
  IMBRIQUE.test(texte);

/** `texte.slice(debut, fin)` remplacé par `par`. */
type Coupe = { debut: number; fin: number; par: string };

const LETTRE = /[\p{L}\p{N}]/u;

function unTour(texte: string, titresRepetes: boolean): string {
  const racine = fromMarkdown(texte, {
    // `~30 à ~40` n'est pas barré.
    extensions: [gfm({ singleTilde: false })],
    // `mdast-util-gfm` a ses propres types, d'une autre version du même analyseur.
    mdastExtensions: [gfmFromMarkdown() as unknown as Extension[]],
  });
  const coupes: Coupe[] = [];
  relever(racine, texte, coupes, { cite: false, titresRepetes });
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
  lecture: { cite: boolean; titresRepetes: boolean },
): void {
  const place = bornes(noeud);
  if (!place) return;
  const [debut, fin] = place;
  if (noeud.type === "table") {
    // Les lignes d'un tableau cité portent les `>` de la citation : il reste tel quel.
    if (!lecture.cite)
      coupes.push({
        debut,
        fin,
        par: tableauEnLignes(noeud, texte, lecture.titresRepetes),
      });
    return;
  }
  if (noeud.type === "image") {
    if (noeud.alt && telQuel(texte, debut, fin, noeud.alt, noeud))
      coupes.push({ debut, fin, par: avecAdresse(noeud.alt, noeud.url) });
    return;
  }
  if (!("children" in noeud)) return;
  // Les signes se lisent dans la source, pas aux bornes des enfants : une adresse nue n'en a pas.
  const source = texte.slice(debut, fin);
  const retirer = (tete: number, queue: number, suite = "") =>
    coupes.push(
      { debut, fin: debut + tete, par: "" },
      { debut: fin - queue, fin, par: suite },
    );
  if (noeud.type === "heading") {
    // Un titre souligné (`Titre` puis `-----`) se lit bien en texte brut.
    const tete = /^#{1,6}[ \t]+(?=\S)/.exec(source)?.[0].length;
    const queue = /[ \t]+#+[ \t]*$/.exec(source)?.[0].length ?? 0;
    if (tete && tete + queue < source.length) retirer(tete, queue);
  } else if (noeud.type === "strong" || noeud.type === "emphasis") {
    const colle =
      LETTRE.test(texte[debut - 1] ?? "") || LETTRE.test(texte[fin] ?? "");
    // `__init__` est un nom de fichier.
    const signes = noeud.type === "strong" ? 2 : 1;
    if (!colle && !/^__\w+__$/.test(source)) retirer(signes, signes);
  } else if (noeud.type === "link" && source.startsWith("[")) {
    const dernier = noeud.children.at(-1);
    const bord = dernier && bornes(dernier)?.[1];
    if (bord !== undefined && telQuel(texte, bord, fin, "", noeud)) {
      const dit = texte.slice(debut + 1, bord);
      retirer(1, fin - bord, avecAdresse(dit, noeud.url).slice(dit.length));
    }
  }
  for (const enfant of noeud.children)
    relever(enfant, texte, coupes, {
      ...lecture,
      cite: lecture.cite || noeud.type === "blockquote",
    });
}

/** L'adresse, et le texte d'une image, écrits en toutes lettres dans la source ; sans titre à perdre. */
function telQuel(
  texte: string,
  debut: number,
  fin: number,
  alt: string,
  lien: { url: string; title?: string | null },
): boolean {
  const source = texte.slice(debut, fin);
  return (
    !!lien.url &&
    !lien.title &&
    source.includes(alt) &&
    source.includes(lien.url)
  );
}

/** `texte (adresse)` ; l'adresse seule quand le texte la dit déjà. */
function avecAdresse(texte: string, adresse: string): string {
  const nue = adresse.replace(/^mailto:/i, "");
  if (!nue || texte === nue || texte === adresse) return texte;
  return texte ? `${texte} (${nue})` : nue;
}

function tableauEnLignes(
  tableau: Table,
  texte: string,
  titresRepetes: boolean,
): string {
  const [entetes = [], ...lignes] = tableau.children.map((ligne) => {
    const place = bornes(ligne);
    // GFM prend pour une ligne du tableau celle qui le suit sans ligne vide : elle reste une phrase.
    if (place && !texte.slice(...place).includes("|"))
      return texte.slice(...place).trim();
    return ligne.children.map((cellule) => celluleEnTexte(cellule, texte));
  });
  // Dans une puce, les lignes suivantes gardent son retrait.
  const saut = `\n${" ".repeat((tableau.position?.start.column ?? 1) - 1)}`;
  if (
    !titresRepetes ||
    typeof entetes === "string" ||
    lignes.every((ligne) => typeof ligne === "string")
  )
    return [entetes, ...lignes]
      .map((ligne) => (typeof ligne === "string" ? ligne : ligne.join(" ; ")))
      .join(saut);
  // Mesuré avant d'être écrit : un long titre répété à chaque ligne remplirait la mémoire.
  if (entetes.join(" :  ; ").length * lignes.length > 2 * MAX_ANALYSE)
    throw new RangeError("tableau trop long");
  return lignes
    .map((ligne) =>
      typeof ligne === "string"
        ? ligne
        : `- ${Array.from(
            { length: Math.max(ligne.length, entetes.length) },
            (_, rang) => ligne[rang] ?? "–",
          )
            .map((valeur, rang) =>
              entetes[rang] ? `${entetes[rang]} : ${valeur}` : valeur,
            )
            .join(" ; ")}`,
    )
    .join(saut);
}

/** Le texte d'une cellule, sur une ligne ; `–` quand elle est vide, pour que les autres se comptent. */
function celluleEnTexte(
  cellule: Table["children"][number]["children"][number],
  texte: string,
): string {
  const coupes: Coupe[] = [];
  for (const enfant of cellule.children)
    relever(enfant, texte, coupes, { cite: false, titresRepetes: false });
  const place = bornes(cellule);
  if (!place) return "–";
  return (
    appliquer(texte, ...place, coupes)
      .trim()
      // Les barres qui bordent la cellule, puis celles que son texte échappe.
      .replace(/^\|/, "")
      .replace(/(?<!\\)\|$/, "")
      .replaceAll("\\|", "|")
      .replace(/<br\s*\/?>/gi, ", ")
      .trim() || "–"
  );
}
