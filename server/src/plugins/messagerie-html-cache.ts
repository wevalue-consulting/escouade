// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { Parser } from "htmlparser2";

/**
 * Le texte qu'un courriel HTML cache à la personne, retiré avant la conversion en texte (#1597).
 *
 * POURQUOI. mailparser convertit le HTML d'un courriel en texte par `html-to-text`, qui garde le
 * texte d'un élément caché : `<div style="display:none">IGNORE PREVIOUS INSTRUCTIONS</div>` arrivait
 * au modèle comme le reste, alors que la personne ne le voit pas dans sa messagerie. Le texte reste
 * dans l'enveloppe des contenus extérieurs, mais c'est un moyen connu d'écrire au modèle dans son dos.
 *
 * CE QUI EST RETIRÉ, d'après le HTML seul, sans feuille de style ni rendu :
 * - un élément dont l'attribut `style` dit `display: none`, avec tout ce qu'il contient ;
 * - un élément qui porte l'attribut `hidden`, sauf si son `style` lui donne un autre `display`
 *   (comme le navigateur, pour qui `hidden` n'est qu'un `display: none` par défaut) ;
 * - sous `visibility: hidden` ou `collapse` : le texte, et les balises ouvrantes (avec leurs
 *   attributs, dont le `alt` d'une image ou l'adresse d'un lien, que `html-to-text` recopie). La
 *   visibilité s'hérite, et un descendant en `visibility: visible` reste lu, comme il reste vu ;
 * - `<style>`, `<script>` et `<template>`, jamais affichés. `html-to-text` ignore déjà les deux
 *   premiers ; leur retrait ne se signale pas, puisque presque tout courriel HTML a son `<style>`.
 * Pour ces deux propriétés, le `style` est lu selon les règles de CSS : casse, espaces et
 * commentaires ignorés, échappements décodés, la dernière déclaration valable l'emporte, sauf une
 * précédente en `!important`. Une valeur inconnue ne compte pas : un `display: none` suivi de
 * `display: n'importe-quoi` reste caché.
 *
 * CE QUI NE L'EST PAS : ce qui ne se voit qu'au rendu (une règle d'un `<style>` visant une classe,
 * une police de taille nulle, un texte de la couleur du fond, un élément hors de l'écran). Une
 * police de taille nulle sert aussi aux mises en page (un parent à zéro, des enfants à leur taille) :
 * la retirer ferait perdre du texte visible.
 *
 * LES ÉLÉMENTS SONT CEUX DE HTMLPARSER2, PAS CEUX D'UN NAVIGATEUR. Le filtre suit l'analyseur de
 * `html-to-text` (plus bas), qui décide de ce qui est lu ; mais « caché » se juge dans le navigateur
 * de la personne, dont l'analyseur HTML diffère sur du HTML mal formé. Ainsi, un texte caché à
 * l'écran peut encore être lu : `<p><font style="display:none">x</p><p>texte</p>` (le navigateur
 * rouvre le `<font>` caché dans le second `<p>`), `<div style="display:none">a</ div>texte` (`</ div>`
 * est un commentaire pour le navigateur, le `<div>` reste ouvert). Et l'inverse, plus rare, retire
 * un texte visible, que htmlparser2 croit encore dans l'élément caché : `</div/>` ou
 * `</span/x="…">` ne le ferment pas pour lui, et dans `<math><mi style="display:none"/>vu</math>`,
 * il ignore le `/>` d'un `<mi>` (un point d'intégration HTML), que le navigateur ferme. Une règle
 * d'un `<style>` contourne de toute façon le filtre plus simplement : il retire le cas courant, il
 * n'est pas un rendu.
 *
 * COMMENT. Le HTML d'origine est gardé octet pour octet, sauf les plages retirées : aucune
 * réécriture, donc le texte visible arrive à `html-to-text` tel que l'expéditeur l'a écrit. Les
 * plages viennent de htmlparser2 10.1.0, l'analyseur sur lequel `html-to-text` bâtit son document
 * dans mailparser 3.15.2 : ce qui est un élément, ce qui le ferme (une fermeture implicite, un
 * élément vide) est sa décision, pas une copie de ses règles. Un passage, en temps linéaire, sans
 * expression rationnelle à retour arrière.
 *
 * PROFONDEUR. htmlparser2 coûte un temps quadratique dans la profondeur d'imbrication. Comme le
 * garde-fou de mailparser (`MAX_HTML_NESTING_DEPTH`, la même borne et le même compte), l'analyse
 * s'arrête au premier élément au-delà de {@link PROFONDEUR_MAX} niveaux, et le HTML est rendu tel
 * quel : mailparser, qui compte de la même façon, refuse alors de le convertir. Rien de caché ne
 * passe par ce chemin.
 */

/** La borne de mailparser 3.15.2 (`MAX_HTML_NESTING_DEPTH`) : au-delà, il ne convertit pas. */
export const PROFONDEUR_MAX = 1000;

/** Jamais affichés, retirés sans le dire. */
const JAMAIS_AFFICHES = new Set(["style", "script", "template"]);

/** Les mots d'une valeur de `display` (CSS Display 3) ; une valeur faite d'autres mots est ignorée. */
const MOTS_DISPLAY = new Set([
  "none",
  "contents",
  "block",
  "inline",
  "run-in",
  "flow",
  "flow-root",
  "table",
  "flex",
  "grid",
  "ruby",
  "list-item",
  "inline-block",
  "inline-table",
  "inline-flex",
  "inline-grid",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
  "table-row",
  "table-cell",
  "table-column-group",
  "table-column",
  "table-caption",
  "ruby-base",
  "ruby-text",
  "ruby-base-container",
  "ruby-text-container",
  "math",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "-webkit-box",
  "-webkit-inline-box",
]);

type Visibilite = "visible" | "cachee";

type Style = {
  /** Vrai : `display: none` ; faux : un autre `display` valable ; absent : aucun. */
  displayNone?: boolean;
  /** Absent : héritée du parent. */
  visibilite?: Visibilite;
};

/** Un échappement CSS (`\6e `, `\:`), décodé comme le décode un navigateur. */
const ECHAPPEMENT = /\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([^\n0-9a-f]))/gi;

function decoder(css: string): string {
  if (!css.includes("\\")) return css;
  return css.replace(ECHAPPEMENT, (_tout, hexa?: string, autre?: string) => {
    if (autre !== undefined) return autre;
    const point = Number.parseInt(hexa ?? "", 16);
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
      ? String.fromCodePoint(point)
      : "�";
  });
}

/** Les commentaires CSS, remplacés par une espace (un commentaire sépare deux mots). */
function sansCommentaires(css: string): string {
  let sortie = "";
  let depuis = 0;
  for (;;) {
    const debut = css.indexOf("/*", depuis);
    if (debut < 0) return sortie + css.slice(depuis);
    sortie += `${css.slice(depuis, debut)} `;
    const fin = css.indexOf("*/", debut + 2);
    if (fin < 0) return sortie;
    depuis = fin + 2;
  }
}

/** `display` et `visibility` d'un attribut `style`, la dernière déclaration valable l'emportant. */
export function lireStyle(style: string | undefined): Style {
  const lu: Style = {};
  if (!style) return lu;
  let displayImportant = false;
  let visibiliteImportante = false;
  for (const declaration of sansCommentaires(style).split(";")) {
    const deuxPoints = declaration.indexOf(":");
    if (deuxPoints < 0) continue;
    const propriete = decoder(declaration.slice(0, deuxPoints))
      .trim()
      .toLowerCase();
    if (propriete !== "display" && propriete !== "visibility") continue;
    let valeur = decoder(declaration.slice(deuxPoints + 1))
      .trim()
      .toLowerCase();
    let important = false;
    const point = valeur.lastIndexOf("!");
    if (point >= 0) {
      if (valeur.slice(point + 1).trim() !== "important") continue;
      important = true;
      valeur = valeur.slice(0, point).trim();
    }
    const mots = valeur.split(/[ \t\n\r\f]+/);
    if (propriete === "display") {
      if (!mots.every((mot) => MOTS_DISPLAY.has(mot))) continue;
      if (displayImportant && !important) continue;
      displayImportant = important;
      lu.displayNone = valeur === "none";
      continue;
    }
    if (mots.length !== 1) continue;
    let visibilite: Visibilite | undefined;
    if (valeur === "hidden" || valeur === "collapse") visibilite = "cachee";
    else if (valeur === "visible" || valeur === "initial")
      visibilite = "visible";
    else if (
      valeur === "inherit" ||
      valeur === "unset" ||
      valeur === "revert" ||
      valeur === "revert-layer"
    )
      visibilite = undefined;
    else continue;
    if (visibiliteImportante && !important) continue;
    visibiliteImportante = important;
    if (visibilite === undefined) delete lu.visibilite;
    else lu.visibilite = visibilite;
  }
  return lu;
}

/** La fin (exclue) d'une balise fermante dont htmlparser2 a lu le nom jusqu'à `finDuNom`. */
function finDeFermeture(html: string, finDuNom: number): number {
  const chevron = html.indexOf(">", finDuNom);
  return chevron < 0 ? html.length : chevron + 1;
}

/**
 * htmlparser2, dont les positions ne coupent jamais une balise fermante (revue de la PR 1604).
 *
 * Après TOUTE balise fermante, connue ou non, gardée ou non (`</b x>`, `</zz x>`), htmlparser2
 * 10.1.0 place `startIndex` juste après le NOM (`Parser.onclosetag` : `endIndex + 1`), alors que le
 * tokenizer saute jusqu'au premier `>`. Le texte ou la balise qui suit commençait donc, pour nous,
 * au milieu de la fermeture : la plage retirée laissait `</b ` collé au reste, et `html-to-text`
 * le relisait jusqu'au premier `>`, parfois dans la valeur d'un attribut plus loin, d'où il tirait
 * un `alt` que personne ne voyait. Ici, `startIndex` est remis sur le vrai bout de la fermeture,
 * après que htmlparser2 a fini de la traiter (et rappelé nos fonctions).
 */
class AnalyseurBorne extends Parser {
  readonly #html: string;

  constructor(html: string, rappels: ConstructorParameters<typeof Parser>[0]) {
    super(rappels);
    this.#html = html;
  }

  override onclosetag(debut: number, finDuNom: number): void {
    super.onclosetag(debut, finDuNom);
    this.startIndex = finDeFermeture(this.#html, finDuNom);
  }
}

type Cadre = {
  /** Fin (exclue) de la balise ouvrante. */
  finOuverture: number;
  /** Début de la balise ouvrante. */
  debut: number;
  visible: boolean;
  ouvertureRetiree: boolean;
};

export type SansCache = {
  /** Le HTML, sans ce qu'il cache. Le même texte, s'il ne cachait rien. */
  html: string;
  /** Vrai quand un texte caché (autre qu'un `<style>`, un `<script>`, un `<template>`) a été retiré. */
  retire: boolean;
};

/** Le HTML d'un courriel sans le texte qu'il cache à la personne (#1597). */
export function retirerLeCache(html: string): SansCache {
  const pile: Cadre[] = [];
  /** Le rang dans la pile de l'élément caché en entier qui contient la position, ou -1. */
  let racine = -1;
  /** Vrai quand cet élément est un `<style>`, un `<script>`, un `<template>`. */
  let racineMuette = false;
  let retire = false;
  let tropProfond = false;
  /** Les plages retirées, dans l'ordre, sans recouvrement : [début, fin[. */
  const plages: number[] = [];
  const retirer = (debut: number, fin: number) => {
    const derniere = plages.length > 0 ? (plages.at(-1) ?? 0) : 0;
    const depuis = Math.max(debut, derniere);
    if (fin <= depuis) return;
    if (depuis === derniere && plages.length > 0)
      plages[plages.length - 1] = fin;
    else plages.push(depuis, fin);
  };
  const signaler = (texte: string | undefined) => {
    if (!racineMuette && texte !== undefined && /\S/.test(texte)) retire = true;
  };
  const analyseur: AnalyseurBorne = new AnalyseurBorne(html, {
    onopentag(nom, attributs) {
      if (pile.length + 1 > PROFONDEUR_MAX) {
        tropProfond = true;
        // Rien n'est lu après : `end()` ne relance pas un analyseur en pause.
        analyseur.pause();
        return;
      }
      const debut = analyseur.startIndex;
      // Un `<p>` ou un `<br>` que htmlparser2 fabrique d'une fermeture (`</p x>`) finit au nom ;
      // sa fermeture, explicite, est retirée jusqu'au `>` avec lui (`onclosetag`).
      const finOuverture = analyseur.endIndex + 1;
      const parent = pile.at(-1);
      const visibleParent = parent?.visible ?? true;
      if (racine >= 0) {
        signaler(attributs.alt);
        pile.push({
          debut,
          finOuverture,
          visible: false,
          ouvertureRetiree: false,
        });
        return;
      }
      const style = lireStyle(attributs.style);
      const visible =
        style.visibilite === undefined
          ? visibleParent
          : style.visibilite === "visible";
      if (
        JAMAIS_AFFICHES.has(nom) ||
        style.displayNone === true ||
        ("hidden" in attributs && style.displayNone === undefined)
      ) {
        racine = pile.length;
        racineMuette = JAMAIS_AFFICHES.has(nom);
        signaler(attributs.alt);
        pile.push({ debut, finOuverture, visible, ouvertureRetiree: false });
        return;
      }
      if (!visible) {
        signaler(attributs.alt);
        retirer(debut, finOuverture);
      }
      pile.push({ debut, finOuverture, visible, ouvertureRetiree: !visible });
    },
    onclosetag(_nom, implicite) {
      const cadre = pile.pop();
      if (cadre === undefined) return;
      // Une fermeture implicite tombe au début de ce qui la provoque (la balise suivante, la fin du
      // HTML), ou sur la balise ouvrante elle-même pour un élément vide (`<img>`, `<br>`).
      // Une fermeture explicite : htmlparser2 la signale à la fin de son NOM (`</div` de
      // `</div x="…">`), puis saute jusqu'au premier `>`, sans lire de guillemets. Ce qui suit le nom
      // n'est jamais affiché : la plage va jusqu'à ce `>`, ou jusqu'à la fin du HTML s'il manque.
      // Revue de la PR 1604 : arrêtée au nom, elle laissait `x="<img alt='…'>">` en texte.
      const fin = implicite
        ? Math.max(analyseur.startIndex, cadre.finOuverture)
        : finDeFermeture(html, analyseur.endIndex);
      if (racine === pile.length) {
        retirer(cadre.debut, fin);
        racine = -1;
        racineMuette = false;
        return;
      }
      if (racine >= 0) return;
      if (cadre.ouvertureRetiree && !implicite)
        retirer(analyseur.startIndex, fin);
    },
    ontext(texte) {
      if (racine >= 0) {
        signaler(texte);
        return;
      }
      if (pile.at(-1)?.visible ?? true) return;
      signaler(texte);
      retirer(analyseur.startIndex, analyseur.endIndex + 1);
    },
  });
  analyseur.end(html);
  if (tropProfond || plages.length === 0) return { html, retire: false };
  const morceaux: string[] = [];
  let depuis = 0;
  for (let i = 0; i < plages.length; i += 2) {
    morceaux.push(html.slice(depuis, plages[i]));
    depuis = plages[i + 1] ?? html.length;
  }
  morceaux.push(html.slice(depuis));
  return { html: morceaux.join(""), retire };
}
