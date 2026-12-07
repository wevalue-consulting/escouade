// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type ComponentType, createElement, isValidElement } from "react";

/**
 * Escouade (#463) : une valeur écrite par le modèle dans une interface générée (A2UI) ne fait charger
 * aucune adresse par le CSS. Suite de #433, qui avait mis les médias en texte (`a2ui-medias.tsx`).
 *
 * POURQUOI. Plusieurs propriétés des composants du SDK de CopilotKit (1.85.0) sont des chaînes libres
 * que le SDK pose telles quelles dans le style, sans les lire : `background` (conteneurs, `Card`,
 * `Pressable`…), `hoverBackground` (`Pressable`, au survol), `color` et `pulseColor`
 * (`PulseIndicator`, posées en `background`), `fill` et `stroke` (`Svg` et ses formes)…
 * (`backgroundColor()` et `textColor()` de `@copilotkit/shared` rendent toute valeur qui n'est pas un
 * jeton). Écrite `url(https://…)` par le modèle, une de ces valeurs fait demander l'adresse par le
 * navigateur dès l'affichage, avec ce que la requête porte (un morceau de la conversation, par
 * exemple). Mesuré dans Chromium (`images-exterieures-navigateur.test.tsx`) : un `Box`, une `Card`, le
 * survol d'un `Pressable`, un `PulseIndicator`, et la peinture d'un `Svg`, pour laquelle Chromium va
 * chercher le document SVG qu'elle nomme.
 *
 * LA RÈGLE. Chaque composant du catalogue d'Escouade passe par `sansAdresseCss` : avant l'affichage,
 * toute chaîne de ses propriétés, à toute profondeur, qui chargerait une adresse en CSS est retirée :
 * elle devient une chaîne vide, que le SDK lit comme une valeur absente (pas de fond, pas de lien).
 * Une chaîne vide plutôt qu'`undefined` : un composant qui attend une chaîne (`Link` et son `href`)
 * ne tombe pas. Les propriétés sont lues après leur résolution par le SDK : une valeur liée au modèle
 * de données (`{ "@path": … }`) passe aussi.
 *
 * TOUTES LES PROPRIÉTÉS, SAUF LE TEXTE AFFICHÉ. Une liste de propriétés « de style » manquerait la
 * prochaine qu'une montée du SDK ajoute : la règle vaut donc pour toutes, sauf pour les clés dont la
 * valeur s'affiche en texte (`TEXTES` : `text`, `label`, `title`…). Un exemple de CSS dans un `Code`
 * ou un `Markdown` reste ainsi lisible. `app/tests/a2ui-css.test.tsx` dessine chaque composant du
 * catalogue avec une adresse dans chacune de ses propriétés, ces textes compris, et vérifie qu'aucune
 * n'arrive dans un style. Cette sonde ne survole rien : un style posé au survol (`hoverBackground`)
 * n'est gardé que par le test du navigateur réel (`images-exterieures-navigateur.test.tsx`).
 *
 * CE QUI CHARGE. `url(`, `src(`, `image(`, `image-set(` (et `-webkit-image-set(`, qui charge aussi une
 * simple chaîne entre guillemets), `cross-fade(`, `element(` et `@import`, quelle que soit la casse,
 * avec les échappements CSS décodés (`u\72l(`), et, en plus, les commentaires retirés (`u/**\/rl(`),
 * dans les deux ordres, un `/*` entre guillemets n'en étant pas un. Les couleurs, `rgb()`, `var()`,
 * `color-mix()` et les dégradés passent.
 */

/** Les clés dont la valeur s'affiche en texte, jamais dans un style : elles gardent leur valeur. */
export const TEXTES: ReadonlySet<string> = new Set([
  "text",
  "label",
  "title",
  "subtitle",
  "description",
  "caption",
  "meta",
  "message",
  "placeholder",
  "value",
  "hint",
  "front",
  "back",
  "emptyLabel",
  "totalLabel",
]);

const CHARGE = /(?:url|src|image|image-set|cross-fade|element)\(|@import/;

/** Décode les échappements CSS : `\72` (un à six chiffres hexadécimaux), `\r`, une fin de ligne échappée. */
function sansEchappements(css: string): string {
  return css.replace(
    /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S])|$)/g,
    (
      _echappement,
      hexa: string | undefined,
      _ligne,
      autre: string | undefined,
    ) => {
      if (hexa) {
        const point = Number.parseInt(hexa, 16);
        return point === 0 ||
          point > 0x10ffff ||
          (point >= 0xd800 && point <= 0xdfff)
          ? "\uFFFD"
          : String.fromCodePoint(point);
      }
      return autre ?? "";
    },
  );
}

/**
 * Retire les commentaires CSS comme le CSS les lit (CSS Syntax, § 4.3) : un `/*` dans une chaîne
 * (`"/*"`) ou échappé (`\/*`) n'en ouvre pas ; une chaîne finit à son guillemet ou à une fin de ligne,
 * et un guillemet ou une fin de ligne échappés ne la ferment pas ; un commentaire jamais fermé va
 * jusqu'à la fin. Revue de la PR 475 : une expression qui ignorait les chaînes prenait le `"/*"` de
 * `env(…, "/*") u\72l(…)` pour un commentaire jamais fermé, et effaçait le `url(` qui le suivait.
 */
function sansCommentaires(css: string): string {
  let sortie = "";
  let guillemet: string | undefined;
  let i = 0;
  while (i < css.length) {
    const c = css[i] as string;
    if (c === "\\") {
      sortie += css.slice(i, i + 2);
      i += 2;
    } else if (guillemet) {
      if (c === guillemet || c === "\n" || c === "\r" || c === "\f")
        guillemet = undefined;
      sortie += c;
      i++;
    } else if (c === '"' || c === "'") {
      guillemet = c;
      sortie += c;
      i++;
    } else if (c === "/" && css[i + 1] === "*") {
      const fin = css.indexOf("*/", i + 2);
      i = fin < 0 ? css.length : fin + 2;
    } else {
      sortie += c;
      i++;
    }
  }
  return sortie;
}

/**
 * Vrai si la valeur, posée dans un style, ferait charger une adresse par le navigateur.
 *
 * Plusieurs lectures, et il suffit d'une : la valeur telle quelle ; ses échappements décodés, sans
 * rien retirer ; puis, pour la règle des commentaires (`u/**\/rl(`), sans ses commentaires, avant et
 * après le décodage. La lecture qui ne retire rien est toujours faite : une lecture qui retire (les
 * commentaires) ne peut qu'ajouter un refus, jamais en cacher un. En CSS, un commentaire ne coupe
 * pas un nom de fonction : un `url(` que le navigateur lirait est d'un seul tenant une fois les
 * échappements décodés.
 */
export function chargeUneAdresse(valeur: string): boolean {
  const decodee = sansEchappements(valeur);
  return [
    valeur,
    decodee,
    sansCommentaires(decodee),
    sansEchappements(sansCommentaires(valeur)),
  ].some((forme) =>
    CHARGE.test(forme.toLowerCase().replace(/[\s\p{Cc}]+/gu, "")),
  );
}

function estObjetSimple(valeur: object): boolean {
  const prototype = Object.getPrototypeOf(valeur);
  return prototype === Object.prototype || prototype === null;
}

/**
 * La valeur sans ce qui chargerait une adresse en CSS, à toute profondeur. Les éléments React (les
 * enfants que le SDK a déjà dessinés) et les fonctions passent tels quels. Rend la même valeur quand
 * rien ne change.
 */
function nettoyer(valeur: unknown, cle: string | undefined): unknown {
  if (typeof valeur === "string") {
    if (cle !== undefined && TEXTES.has(cle)) return valeur;
    return chargeUneAdresse(valeur) ? "" : valeur;
  }
  if (Array.isArray(valeur)) {
    let change = false;
    const nettoye = valeur.map((element) => {
      const propre = nettoyer(element, cle);
      if (propre !== element) change = true;
      return propre;
    });
    return change ? nettoye : valeur;
  }
  if (
    valeur !== null &&
    typeof valeur === "object" &&
    !isValidElement(valeur) &&
    estObjetSimple(valeur)
  ) {
    let change = false;
    const nettoye: Record<string, unknown> = {};
    for (const [nom, element] of Object.entries(valeur)) {
      const propre = nettoyer(element, nom);
      if (propre !== element) change = true;
      nettoye[nom] = propre;
    }
    return change ? nettoye : valeur;
  }
  return valeur;
}

/** Les propriétés d'un composant, sans ce qui chargerait une adresse en CSS. */
export function proprietesSansAdresseCss<P extends object>(proprietes: P): P {
  return nettoyer(proprietes, undefined) as P;
}

const ORIGINAUX = new WeakMap<object, ComponentType<never>>();

/**
 * Le composant, qui reçoit ses propriétés sans ce qui chargerait une adresse en CSS. Le catalogue
 * d'Escouade (`OPENBOT_UI`, `a2ui.ts`) passe chacun de ses composants par ici.
 */
export function sansAdresseCss<P extends object>(
  Composant: ComponentType<P>,
): ComponentType<P> {
  function SansAdresseCss(proprietes: P) {
    return createElement(Composant, proprietesSansAdresseCss(proprietes));
  }
  SansAdresseCss.displayName = `SansAdresseCss(${Composant.displayName ?? Composant.name ?? "A2UI"})`;
  ORIGINAUX.set(SansAdresseCss, Composant as ComponentType<never>);
  return SansAdresseCss;
}

/** Le composant que `sansAdresseCss` enveloppe, ou `undefined` s'il ne l'a pas enveloppé. */
export function composantEnveloppe(
  composant: unknown,
): ComponentType<never> | undefined {
  return typeof composant === "function" ? ORIGINAUX.get(composant) : undefined;
}
