// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2220) : le total qu'un collègue IA écrit, refait par l'application.
 *
 * Un modèle de langage additionne mal de tête. Un tableau juste peut finir par un total faux, que rien
 * ne signalait. Ce module relit le Markdown d'une réponse terminée, refait la somme de chaque colonne
 * d'euros et rend les totaux écrits qui ne tombent pas juste :
 * - la dernière ligne d'un tableau, quand elle s'appelle « Total » ;
 * - un total écrit dans une phrase, seulement quand la réponse n'a qu'un tableau et qu'une colonne
 *   d'euros : sinon, rien ne dit de quelle somme la phrase parle.
 *
 * AU MOINDRE DOUTE, IL SE TAIT. Une alerte fausse apprend à ne plus lire les vraies. Une phrase n'est lue
 * que dans une forme reconnue ({@link PHRASE_TOTAL}), dont chaque mot est connu : une liste de mots à
 * exclure serait toujours incomplète. Un tableau n'est jugé que si ses lignes s'additionnent : ni
 * rubrique, ni sous-total, ni remise, ni ligne coupée, ni recettes mêlées aux dépenses.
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
type Colonne = {
  titre: string;
  nombres: Nombre[];
  unite: string;
  /** Les autres colonnes entièrement chiffrées : une quantité, une durée, qui multiplie peut-être celle-ci. */
  facteurs: number[][];
};
type Tableau = {
  titres: string[];
  lignes: string[][];
  /** La première cellule de chaque ligne telle qu'elle est écrite, gras et retrait compris. */
  bruts: string[];
};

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

function morceauxDe(ligne: string): string[] {
  return ligne
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/);
}

/** La puce d'une liste : « - Total : 40 150 € ». */
const PUCE = /^\s*(?:[-*+]|\d+[.)])\s+/;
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
      const titres = morceauxDe(ligne).map(nu);
      const corps: string[][] = [];
      const bruts: string[] = [];
      i += 2;
      while (i < lignes.length && (lignes[i] ?? "").includes("|")) {
        const morceaux = morceauxDe(lignes[i] ?? "");
        corps.push(morceaux.map(nu));
        bruts.push((morceaux[0] ?? "").trim());
        i += 1;
      }
      i -= 1;
      tableaux.push({ titres, lignes: corps, bruts });
      continue;
    }
    phrases.push(...nu(ligne.replace(PUCE, "")).split(/(?<=[.!?;])\s+/));
  }
  return { tableaux, phrases: phrases.filter((phrase) => phrase !== "") };
}

const LIGNE_TOTAL =
  /^total(?: général| des (?:lignes|montants|demandes))?\s*:?$/i;
/** Une ligne qui répète, résume ou retranche : la somme de la colonne ne veut plus rien dire. */
const LIGNE_A_PART =
  /^(?:[-–—↳•>]|\(?dont\b|y compris\b|sous[- ]?tota|(?:grand )?total|cumul|moyenne|médiane|solde|reste\b|écart\b|résultat\b|\d+\.\d)|\b(?:remises?|rabais|réductions?|déductions?|déduire|avoirs?|acomptes?|escomptes?|retenues?|remboursements?|moins|excédent|déficit)\b/i;
const RECETTE = /\b(?:recettes?|produits?|ressources?|entrées?|crédits?)\b/i;
const DEPENSE = /\b(?:dépenses?|charges?|emplois?|sorties?|débits?)\b/i;
/** Une ligne montrée mais pas comptée. */
const NON_COMPTEE =
  /(?<!\p{L})(?:annulée?s?|refusée?s?|rejetée?s?|inclus(?:es?)?|comprise?s?|offerte?s?|gratuite?s?|option(?:nel(?:le)?s?|s)?)(?!\p{L})/iu;
const COUPURE = /^(?:…|\.{3}|\[…\])$|\bautres lignes\b/i;
const GRAS = /^(?:\*\*|__)/;
const RETRAIT = /^&(?:nbsp|emsp|ensp);/i;

/** Les lignes à additionner et la ligne « Total », ou null quand le tableau ne se juge pas. */
function partager(tableau: Tableau) {
  const nom = (ligne: string[]) =>
    ligne.find((cellule) => cellule !== "") ?? "";
  const derniere = tableau.lignes.at(-1);
  const total = derniere && LIGNE_TOTAL.test(nom(derniere)) ? derniere : null;
  const lignes = total ? tableau.lignes.slice(0, -1) : tableau.lignes;
  const bruts = tableau.bruts.slice(0, lignes.length);
  const enGras = bruts.filter((brut) => GRAS.test(brut)).length;
  const noms = lignes.map(nom);
  if (
    // Des lignes en gras parmi d'autres sont des rubriques, qui comptent déjà les suivantes.
    (enGras > 0 && enGras < bruts.length) ||
    bruts.some((brut) => RETRAIT.test(brut)) ||
    (noms.some((n) => RECETTE.test(n)) && noms.some((n) => DEPENSE.test(n))) ||
    lignes.some(
      (ligne, rang) =>
        ligne.length !== tableau.titres.length ||
        LIGNE_A_PART.test(noms[rang] ?? "") ||
        ligne.some(
          (cellule) => COUPURE.test(cellule) || NON_COMPTEE.test(cellule),
        ),
    )
  )
    return null;
  return { lignes, total };
}

/** Une colonne d'euros qui ne s'additionne pas : son « total » se calcule autrement. */
const NON_ADDITIVE =
  /médian|median|moyen|average|\btaux\b|\brate\b|unitaire|unit price|\bprix\b|\bprice\b|\bp\.?\s?u\b|\btarifs?\b|\bcumul|\bsoldes?\b|\bdisponibles?\b|\btrésorerie\b|\bbalance\b|\breste\b|\bratio\b|\bmax|\bmin(?:imum)?\b|\bplafonds?\b|\bseuils?\b|\bpar\b|\bper\b|\//i;
// `\b` ne voit pas la fin d'un mot après « é » : la lettre suivante est exclue autrement.
const QUANTITE =
  /(?<!\p{L})(?:quantités?|qtés?|qty|quantity|nombre|nb|heures?|jours?|nuits?|mois|durées?|exemplaires?|unités?|surfaces?|volumes?|m²)(?!\p{L})/iu;
/** À côté d'une quantité, une colonne d'euros peut être un prix : seules celles-ci se jugent. */
const MONTANT_DE_LIGNE = /\bmontants?\b|\btotal\b|\bamount\b/i;

/** Les lignes qui valent la somme d'au moins deux lignes voisines : des rubriques, peut-être. */
function rubriquesDe(valeurs: readonly number[]): number[] {
  return valeurs.filter((valeur, rang) =>
    [1, -1].some((sens) => {
      let somme = 0;
      for (let n = 1; ; n += 1) {
        const voisine = valeurs[rang + sens * n];
        if (voisine === undefined) return false;
        somme += voisine;
        if (n >= 2 && valeur !== 0 && Math.abs(somme - valeur) < 0.005)
          return true;
      }
    }),
  );
}

/** La colonne `rang`, si elle ne porte que des euros, de même unité, qui s'additionnent. */
function colonneDe(
  tableau: Tableau,
  lignes: readonly string[][],
  rang: number,
): Colonne | null {
  const titre = tableau.titres[rang] ?? "";
  if (NON_ADDITIVE.test(titre)) return null;
  if (
    tableau.titres.some((autre) => QUANTITE.test(autre)) &&
    !MONTANT_DE_LIGNE.test(titre)
  )
    return null;
  const nombres: Nombre[] = [];
  for (const ligne of lignes) {
    const cellule = ligne[rang] ?? "";
    if (!/\d/.test(cellule)) continue;
    const nombre = nombreDe(cellule);
    if (!nombre) return null;
    nombres.push(nombre);
  }
  const ecrite = nombres[0]?.unite ?? "";
  if (nombres.length < 2 || nombres.some((n) => n.unite !== ecrite))
    return null;
  const dansLeTitre = /\bk€|\bM€|millier|million/i.test(titre)
    ? null
    : /€|\beuros?\b/i.test(titre)
      ? "€"
      : null;
  const unite = ecrite === "" ? dansLeTitre : ecrite;
  if (unite === null || !/^(?:€|k€|M€)$/.test(unite)) return null;
  const facteurs = tableau.titres.flatMap((_, autre) => {
    if (autre === rang) return [];
    const lus = lignes.map((ligne) => nombreDe(ligne[autre] ?? "")?.valeur);
    return lus.every((valeur) => valeur !== undefined) ? [lus as number[]] : [];
  });
  return { titre, nombres, unite, facteurs };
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
  const arrondis = /^[kM]/.test(colonne.unite)
    ? colonne.nombres.length * 0.5 * 10 ** -decimales
    : 0;
  const pres = Math.max(arrondi, arrondis) + 1e-6;
  const valeurs = colonne.nombres.map((n) => n.valeur);
  const rubriques = rubriquesDe(valeurs);
  const explique = [
    somme,
    // Une ligne retranchée au lieu d'être ajoutée : une remise que son nom ne dit pas.
    ...valeurs.map((valeur) => somme - 2 * valeur),
    // Des rubriques comptées avec leurs lignes. Seulement si les retirer redonne le total écrit : des
    // montants ronds se ressemblent souvent, et cacheraient de vraies erreurs.
    ...rubriques.map((valeur) => somme - valeur),
    rubriques.reduce((reste, valeur) => reste - valeur, somme),
    // Un prix à multiplier par une quantité, une durée, une surface.
    ...colonne.facteurs
      .filter((facteur) => facteur.length === valeurs.length)
      .map((facteur) =>
        valeurs.reduce((s, valeur, i) => s + valeur * (facteur[i] ?? 0), 0),
      ),
  ];
  if (explique.some((valeur) => Math.abs(valeur - total.valeur) <= pres))
    return null;
  return {
    ecrit,
    colonne: colonne.titre,
    somme,
    unite: colonne.unite,
    decimales,
  };
}

const MONTANT = String.raw`(?<montant>[-−–]?\d[\d ]*(?:,\d{1,2})? ?(?:€|euros?))`;
const EN_LETTRES =
  "zéro un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf vingt vingt-et-un vingt-deux vingt-trois vingt-quatre vingt-cinq vingt-six vingt-sept vingt-huit vingt-neuf trente".split(
    " ",
  );
const COMPTE = String.raw`(?:\d{1,4}|${EN_LETTRES.slice(1).reverse().join("|")}|quarante|cinquante|soixante|cent)`;
const LIGNES =
  "(?:demandes?|dossiers?|fichiers?|lignes?|factures?|devis|documents?|pièces?|associations?|subventions?|projets?)";
/** Combien une phrase dit qu'il y en a, ou l'infini quand elle l'écrit autrement (« cinquante »). */
const compteDe = (dit: string): number => {
  const lettres = EN_LETTRES.indexOf(dit.toLowerCase());
  return /^\d+$/.test(dit) ? Number(dit) : lettres > 0 ? lettres : Infinity;
};
/** « Le total des montants lus s'élève à 40 150 € sur seize demandes. », et rien de plus libre. */
const PHRASE_TOTAL = new RegExp(
  String.raw`^(?:soit |donc )?(?:le |un |au )?(?:montant )?total(?<precision>(?: [\p{L}'’-]+){0,8}?) ?(?::|,|=|est de|est|s['’]élève à|atteint|fait)? ${MONTANT}(?: (?:sur|pour) (?:les |ces |vos )?(?<compte>${COMPTE}) [\p{L}]+(?: lue?s)?)?[.!;]?$`,
  "iu",
);
const MOTS_NEUTRES = new Set(
  "général de des du la le les ces vos nos montant montants somme sommes ligne lignes demande demandes dossier dossiers fichier fichiers tableau colonne lu lus lue lues est".split(
    " ",
  ),
);

/** Le total que dit cette phrase, ou null. Une précision inconnue (« accordé en 2025 ») le fait taire. */
function totalDit(
  phrase: string,
  colonne: Colonne,
): { montant: string; compte: number | null } | null {
  const lu = PHRASE_TOTAL.exec(phrase)?.groups;
  if (!lu?.montant) return null;
  // « Montant HT », « Montant mensuel » : un total tout court peut être TTC, ou celui de l'année.
  const reserve =
    /\b(?:HT|TTC|mensuel|annuel|trimestriel|hebdomadaire|journalier)/i;
  if (reserve.test(colonne.titre) && !reserve.test(lu.precision ?? ""))
    return null;
  const mots = (texte: string) => texte.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  const titre = new Set(mots(colonne.titre));
  return mots(lu.precision ?? "").every(
    (mot) => MOTS_NEUTRES.has(mot) || titre.has(mot),
  )
    ? {
        montant: lu.montant.trim(),
        compte: lu.compte === undefined ? null : compteDe(lu.compte),
      }
    : null;
}

/** Une réponse qui ne montre qu'une part des lignes : son total peut être celui de toutes. */
const EXTRAIT = new RegExp(
  String.raw`(?<!\p{L})(?:extrait|aperçu|premi(?:er|ère)s|derni(?:er|ère)s|principa(?:ux|les)|exemples?|notamment|en voici|voir la suite|etc|quelques ${LIGNES}|autres ${LIGNES})(?!\p{L})`,
  "iu",
);
/** Une taxe ou des frais, dits hors du tableau, entrent peut-être dans le total écrit. */
const SUPPLEMENT =
  /(?<!\p{L})(?:TVA|HT|TTC|taxes?|frais|supplément|majoration|remise|réduction)(?!\p{L})/iu;
const COMPTES = new RegExp(
  String.raw`(?<!\p{L})(${COMPTE}) (?:autres )?${LIGNES}(?!\p{L})`,
  "giu",
);

/** Les totaux de cette réponse que l'addition ne confirme pas, dans l'ordre du texte. */
export function totauxFaux(markdown: string): TotalFaux[] {
  if (!/total/i.test(markdown) || !markdown.includes("|")) return [];
  const { tableaux, phrases } = lire(markdown);
  if (phrases.some((phrase) => EXTRAIT.test(phrase))) return [];
  const faux: TotalFaux[] = [];
  const colonnes: Colonne[] = [];
  let montrees = 0;
  for (const tableau of tableaux) {
    const parts = partager(tableau);
    if (!parts) continue;
    montrees = parts.lignes.length;
    for (const rang of tableau.titres.keys()) {
      const colonne = colonneDe(tableau, parts.lignes, rang);
      if (!colonne) continue;
      colonnes.push(colonne);
      const ecrit = parts.total?.[rang] ?? "";
      const total = nombreDe(ecrit);
      if (!total || (total.unite !== "" && total.unite !== colonne.unite))
        continue;
      const ecart = comparer(ecrit, total, colonne);
      if (ecart) faux.push(ecart);
    }
  }

  const [seule] = colonnes;
  if (
    faux.length > 0 ||
    !seule ||
    tableaux.length !== 1 ||
    colonnes.length !== 1 ||
    seule.unite !== "€"
  )
    return faux;
  const dits = phrases.map((phrase) => totalDit(phrase, seule));
  const autres = phrases.filter((_, rang) => dits[rang] === null);
  // Un autre montant ou une taxe, écrits à côté, entrent peut-être dans le total.
  if (
    autres.some(
      (phrase) => /\d ?(?:€|euros?)/i.test(phrase) || SUPPLEMENT.test(phrase),
    )
  )
    return [];
  const totaux = dits.filter((dit) => dit !== null);
  const [premier] = totaux;
  const total = premier ? nombreDe(premier.montant) : null;
  // Deux totaux différents : rien ne dit lequel est celui du tableau.
  if (
    !premier ||
    !total ||
    totaux.some((dit) => nombreDe(dit.montant)?.valeur !== total.valeur)
  )
    return [];
  /*
   * Trois lignes montrées, et le total des vingt demandes lues : juste. Le compte écrit avec le total
   * tranche ; sans lui, une réponse qui parle de plus de demandes que de lignes fait taire la note.
   */
  const comptes = totaux.flatMap(({ compte }) => compte ?? []);
  if (comptes.some((compte) => compte !== montrees)) return [];
  if (
    comptes.length === 0 &&
    autres.some((phrase) =>
      [...phrase.matchAll(COMPTES)].some(
        ([, dit = ""]) => compteDe(dit) > montrees,
      ),
    )
  )
    return [];
  const ecart = comparer(premier.montant, total, seule);
  return ecart ? [ecart] : [];
}
