// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2220) : le total qu'un collègue IA écrit, refait par l'application.
 *
 * Un modèle de langage additionne mal de tête. Un tableau juste peut finir par un total faux, que rien
 * ne signalait. Ce module relit le Markdown d'une réponse terminée, refait la somme de chaque colonne
 * et rend les totaux écrits qui ne tombent pas juste :
 * - la dernière ligne d'un tableau, quand elle s'appelle « Total » ;
 * - un total écrit dans une phrase, seulement quand la réponse n'a qu'un tableau et qu'une colonne de
 *   montants en euros : sinon, rien ne dit de quelle somme la phrase parle.
 *
 * AU MOINDRE DOUTE, IL SE TAIT. Une alerte fausse apprend à ne plus lire les vraies. Sous-totaux,
 * lignes « dont », lignes coupées, pourcentages, unités mêlées, nombre qui se lit de deux façons
 * (« 1.200 », « 1,200 ») : la colonne ou le tableau n'est pas jugé.
 */

export type TotalFaux = {
  /** Le total tel que la réponse l'écrit. */
  ecrit: string;
  /** L'en-tête de la colonne additionnée. */
  colonne: string;
  somme: number;
  /** Ce qui suit le nombre dans la colonne (« € », « k€ », « h »), ou rien. */
  unite: string;
  decimales: number;
};

type Nombre = { valeur: number; decimales: number; unite: string };
type Colonne = { titre: string; nombres: Nombre[]; unite: string };
type Tableau = { titres: string[]; lignes: string[][] };

const ESPACES = /[\s\u00a0\u202f]+/g;
/** `1200`, `1 200`, `1 200,50`, `1200.5`. Pas `1.200` ni `1,200`, qui se lisent de deux façons. */
const NOMBRE =
  /^([-+−–]?)\s?(\d{1,3}(?: \d{3})+|\d+)(?:[.,](\d{1,2}))?(?![\d.,])/;

/** Le texte d'une cellule ou d'une phrase, sans sa mise en forme ni ses renvois (`[3]`). */
function nu(texte: string): string {
  return texte
    .replace(/\[\d+\](?!\()/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\\([^\w\s])/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(ESPACES, " ")
    .trim();
}

function nombreDe(texte: string): Nombre | null {
  const avant = /^€\s?/.exec(texte);
  const lu = NOMBRE.exec(avant ? texte.slice(avant[0].length) : texte);
  if (!lu) return null;
  const reste = texte.slice((avant?.[0].length ?? 0) + lu[0].length).trim();
  if (avant ? reste !== "" : !/^[\p{L}€$£%/.²³ ]{0,20}$/u.test(reste))
    return null;
  const valeur = Number(`${(lu[2] ?? "").replace(/ /g, "")}.${lu[3] ?? "0"}`);
  if (!Number.isFinite(valeur) || valeur > 1e12) return null;
  return {
    valeur: /[-−–]/.test(lu[1] ?? "") ? -valeur : valeur,
    decimales: lu[3]?.length ?? 0,
    unite: avant ? "€" : reste.replace(/^euros?$/i, "€"),
  };
}

function cellulesDe(ligne: string): string[] {
  const dedans = ligne
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return dedans.split(/(?<!\\)\|/).map(nu);
}

const SEPARATION = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Les tableaux de la réponse, et ses phrases hors des tableaux et des blocs de code. */
function lire(markdown: string): { tableaux: Tableau[]; phrases: string[] } {
  const tableaux: Tableau[] = [];
  const phrases: string[] = [];
  const lignes = markdown.split(/\r?\n/);
  let code = false;
  for (let i = 0; i < lignes.length; i += 1) {
    const ligne = lignes[i] ?? "";
    if (/^\s*(```|~~~)/.test(ligne)) {
      code = !code;
      continue;
    }
    if (code) continue;
    const suivante = lignes[i + 1] ?? "";
    if (
      ligne.includes("|") &&
      suivante.includes("|") &&
      SEPARATION.test(suivante)
    ) {
      const titres = cellulesDe(ligne);
      const corps: string[][] = [];
      i += 2;
      while (i < lignes.length && (lignes[i] ?? "").includes("|")) {
        corps.push(cellulesDe(lignes[i] ?? ""));
        i += 1;
      }
      i -= 1;
      tableaux.push({ titres, lignes: corps });
      continue;
    }
    phrases.push(...nu(ligne).split(/(?<=[.!?;])\s+/));
  }
  return { tableaux, phrases: phrases.filter((phrase) => phrase !== "") };
}

const LIGNE_TOTAL = /^total(?:\s+(?:général|des|du|de|demandé|\()|\s*:?\s*$)/i;
/** Une ligne qui répète ou résume d'autres lignes : la somme de la colonne ne veut plus rien dire. */
const LIGNE_RESUME =
  /^(?:[-–—↳•>]|\(?dont\b|y compris\b|sous[- ]?tota|total|cumul|moyenne|médiane|solde|reste\b|écart\b)/i;
const COUPURE = /^(?:…|\.{3}|\[…\])$|\bautres lignes\b/i;

/** Les lignes à additionner et la ligne « Total », ou null quand le tableau ne se juge pas. */
function partager(tableau: Tableau) {
  const nom = (ligne: string[]) =>
    ligne.find((cellule) => cellule !== "") ?? "";
  const derniere = tableau.lignes.at(-1);
  const total = derniere && LIGNE_TOTAL.test(nom(derniere)) ? derniere : null;
  const lignes = total ? tableau.lignes.slice(0, -1) : tableau.lignes;
  if (
    lignes.some(
      (ligne) =>
        ligne.length !== tableau.titres.length ||
        LIGNE_RESUME.test(nom(ligne)) ||
        ligne.some((cellule) => COUPURE.test(cellule)),
    )
  )
    return null;
  return { lignes, total };
}

/** Une colonne qui ne s'additionne pas : son « total » se calcule autrement. */
const NON_ADDITIVE =
  /médian|median|moyen|average|\btaux\b|\brate\b|unitaire|unit price|\bratio\b|\bmax|\bmin(?:imum)?\b|\bnotes?\b|\bâge\b|\brang\b|\bn°/i;

/** La colonne `rang`, si chacune de ses cellules est un nombre de même unité, ou ne dit aucun chiffre. */
function colonneDe(
  tableau: Tableau,
  lignes: readonly string[][],
  rang: number,
): Colonne | null {
  if (NON_ADDITIVE.test(tableau.titres[rang] ?? "")) return null;
  const nombres: Nombre[] = [];
  for (const ligne of lignes) {
    const cellule = ligne[rang] ?? "";
    if (!/\d/.test(cellule)) continue;
    const nombre = nombreDe(cellule);
    if (!nombre) return null;
    nombres.push(nombre);
  }
  const unite = nombres[0]?.unite ?? "";
  if (
    nombres.length < 2 ||
    unite.includes("%") ||
    nombres.some((nombre) => nombre.unite !== unite)
  )
    return null;
  return { titre: tableau.titres[rang] ?? "", nombres, unite };
}

/** Le total faux, ou null : juste, à l'arrondi près. */
function comparer(
  ecrit: string,
  total: Nombre,
  colonne: Colonne,
): TotalFaux | null {
  const decimales = Math.max(...colonne.nombres.map((n) => n.decimales));
  const somme =
    colonne.nombres.reduce((s, n) => s + Math.round(n.valeur * 100), 0) / 100;
  // Un total arrondi à l'unité sous des centimes. En milliers ou en millions, chaque ligne l'est déjà.
  const arrondi =
    total.decimales < decimales ? 0.5 * 10 ** -total.decimales : 0;
  const arrondis = /^[kM]|millier|million/.test(colonne.unite)
    ? colonne.nombres.length * 0.5 * 10 ** -decimales
    : 0;
  if (Math.abs(somme - total.valeur) <= Math.max(arrondi, arrondis) + 1e-6)
    return null;
  return {
    ecrit,
    colonne: colonne.titre,
    somme,
    unite: colonne.unite,
    decimales,
  };
}

const MONTANT =
  /(?:€\s?)?[-−–]?\d[\d ]*(?:[.,]\d+)*(?:\s?(?:€|euros?\b|k€|M€))/gi;
/** Un total qui n'est pas celui des lignes montrées, ou qui n'en compte qu'une part. */
const AUTRE_TOTAL =
  /sous[- ]total|\b(?:budget|enveloppe|coût|coûts|crédits?|plafond|maximum|hors|sauf|sans|dont|reste|avec|compris|si|serait|devrait|prévu|voté|votée|précédent|année|exercice)\b/i;
const EXTRAIT =
  /\b(?:extrait|premi(?:ers|ères)|principa(?:ux|les)|exemples?)\b/i;

/** Les totaux de cette réponse que l'addition ne confirme pas, dans l'ordre du texte. */
export function totauxFaux(markdown: string): TotalFaux[] {
  if (!/total/i.test(markdown) || !markdown.includes("|")) return [];
  const { tableaux, phrases } = lire(markdown);
  const faux: TotalFaux[] = [];
  const montants: Colonne[] = [];
  let juges = 0;
  for (const tableau of tableaux) {
    const parts = partager(tableau);
    if (!parts) continue;
    juges += 1;
    tableau.titres.forEach((titre, rang) => {
      const colonne = colonneDe(tableau, parts.lignes, rang);
      if (!colonne) return;
      const enEuros =
        colonne.unite === "€" ||
        (colonne.unite === "" &&
          /€|euros?\b/i.test(titre) &&
          !/k€|M€|millier|million/i.test(titre));
      if (enEuros) montants.push(colonne);
      const ecrit = parts.total?.[rang] ?? "";
      const total = nombreDe(ecrit);
      if (!total || (total.unite !== "" && total.unite !== colonne.unite))
        return;
      const ecart = comparer(ecrit, total, colonne);
      if (ecart) faux.push(ecart);
    });
  }

  const [seule] = montants;
  if (
    tableaux.length === 1 &&
    juges === 1 &&
    montants.length === 1 &&
    seule &&
    !phrases.some((phrase) => EXTRAIT.test(phrase))
  ) {
    const dits = phrases
      .filter(
        (phrase) => /\btotal\b/i.test(phrase) && !AUTRE_TOTAL.test(phrase),
      )
      .flatMap((phrase) => {
        const trouves = phrase.match(MONTANT) ?? [];
        return trouves.length === 1 ? trouves.map((m) => m.trim()) : [];
      });
    const [ecrit] = dits;
    const total = ecrit === undefined ? null : nombreDe(ecrit);
    // Deux totaux différents : rien ne dit lequel est celui du tableau.
    if (
      ecrit !== undefined &&
      total?.unite === "€" &&
      dits.every((dit) => nombreDe(dit)?.valeur === total.valeur)
    ) {
      const ecart = comparer(ecrit, total, seule);
      if (ecart && !faux.some((deja) => deja.colonne === ecart.colonne))
        faux.push(ecart);
    }
  }
  return faux;
}
