// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1, « Ce que les outils admettent ») : ce que le modèle demande à Légifrance,
 * vérifié champ par champ avant tout envoi.
 *
 * CHAQUE CHAMP A SA FORME. Un identifiant, un numéro d'article, un numéro de texte et une date ont un
 * motif ; une nature vient d'une liste fermée ; le nom d'un code se cherche dans la liste que rend
 * Légifrance, et n'est jamais envoyé tel que le modèle l'a écrit (`./legifrance.ts`). Une valeur hors de
 * sa forme refuse l'appel entier, sans aucune requête : une phrase de la conversation glissée dans un
 * numéro ne part donc pas. Le refus nomme le champ, jamais la valeur, que le registre garderait.
 *
 * CE QU'UN IDENTIFIANT DÉSIGNE NE SE LIT PAS DANS SA FORME (spec 25, « Mots de cette spec ») : c'est
 * pourquoi le modèle dit lui-même, par le nom du champ, s'il donne celui d'un article ou d'un texte.
 */

import { RefusLegifrance } from "./legifrance-acces";
import { type Jour, jourReel } from "./legifrance-etats";

/** Les natures qu'un texte peut avoir, avec celles que l'API leur connaît et le mot français. */
export const NATURES = Object.freeze({
  loi: {
    api: ["LOI", "LOI_ORGANIQUE", "LOI_CONSTIT", "LOI_PROGRAMME"],
    mot: "loi",
  },
  ordonnance: { api: ["ORDONNANCE"], mot: "ordonnance" },
  decret: { api: ["DECRET", "DECRET_LOI"], mot: "décret" },
  arrete: { api: ["ARRETE"], mot: "arrêté" },
  decision: { api: ["DECISION"], mot: "décision" },
  deliberation: { api: ["DELIBERATION"], mot: "délibération" },
} as const);

export type Nature = keyof typeof NATURES;

export type TexteDemande =
  | { par: "identifiant"; id: string }
  | { par: "numero"; nature: Nature; numero: string; date?: Jour };

export type Cible =
  | { genre: "article"; id: string }
  | { genre: "article-de-code"; code: string; numero: string }
  | { genre: "article-de-texte"; texte: TexteDemande; numero: string }
  | { genre: "code"; code: string }
  | { genre: "texte"; texte: TexteDemande };

export type Demande = {
  cible: Cible;
  /** Le jour pour lequel la version est demandée. */
  date: Jour;
};

/**
 * Les identifiants de la DILA : quatre lettres pour la base, quatre pour l'objet, douze chiffres. Entiers :
 * d'après le code public de Légifrance, un texte se cherche par le DÉBUT de son identifiant, et un
 * identifiant tronqué en rendrait un autre.
 */
const IDENTIFIANT_DE_TEXTE = /^[A-Z]{4}TEXT\d{12}$/;
const IDENTIFIANT_D_ARTICLE = /^[A-Z]{4}ARTI\d{12}$/;

/** L'identifiant d'un texte, sans la date que l'API ajoute à celui d'une version (`…_01-10-2026`). */
export function sansDate(id: string): string {
  return id.replace(/_\d{2}-\d{2}-\d{4}$/, "");
}

/** « 78-17 », « 2005-1309 », « 58-1100 », et le numéro nu de quelques arrêtés. */
const NUMERO_DE_TEXTE = /^\d{1,4}(?:-\d{1,6}){0,2}$/;
/** « 199 terdecies-0 AA bis », du code général des impôts, en fait 22. */
export const NUMERO_MAX = 30;
/** Un nom de code est cherché dans une liste fermée : la borne évite seulement de comparer un document. */
const CODE_MAX = 200;

/** Un ordinal latin d'un numéro d'article, dans une liste fermée : « bis », « undecies », « sexies-0 ». */
const ORDINAL =
  "(?:bis|ter|quater|quinquies|sexies|septies|octies|nonies|novies|(?:un|duo|ter|quater|quin|quinque|sex|sept|septem|octo|novo|nono)?(?:decies|vicies|tricies|quadragies|quinquagies|sexagies|septuagies|octogies|nonagies))(?:-0)?";
/** Les lettres d'un numéro du code général des impôts : « 39 AH », « 235 ter ZCA », « 80 B-1 ». */
const LETTRES = "[A-Z]{1,3}(?:-\\d{1,3})?";
/** « L2121-7 », « R*123-4 », « 199 » ; ou « 2.1.0 », comme les arrêtés, toujours sans lettre. */
const CHIFFRES =
  "(?:(?:LO|[A-Z])?\\*{0,2}\\d{1,5}(?:-\\d{1,5}){0,6}(?:-?[A-Z]{1,2})?|\\d{1,3}(?:\\.\\d{1,3}){1,3})";

/**
 * Un numéro d'article : un premier mot qui porte un chiffre, puis des ordinaux latins et des lettres
 * (« 7 bis », « 199 undecies B », « 46 quater-0 ZZ bis A ») ; ou un article nommé (« Annexe II-4 »,
 * « unique »). La spec borne ce champ pour qu'une phrase ne parte pas à la place d'un numéro ; elle
 * proposait 20 caractères de lettres et de chiffres. Le motif est plus étroit : un nom, un prénom ou une
 * adresse n'y entrent pas, hors un ou deux mots de trois majuscules au plus. Une suite de chiffres et de
 * tirets y entre, quoi qu'elle désigne.
 */
const NUMERO_D_ARTICLE = new RegExp(
  `^(?:${CHIFFRES}(?: ${ORDINAL})?(?: ${LETTRES}(?: ${ORDINAL}(?: ${LETTRES})?)?)?|(?:Annexe|unique|liminaire|préliminaire)(?: (?:[A-Z]{1,3}|[IVXL]{1,7}|\\d{1,4})(?:-\\d{1,4}){0,3})?(?: ${ORDINAL})?)$`,
);

function refus(champ: string, attendu: string): RefusLegifrance {
  return new RefusLegifrance(
    "forme",
    `${champ} n'a pas la forme attendue (${attendu}) : rien n'est parti vers Légifrance.`,
  );
}

function ecrite(valeur: unknown): string | undefined {
  return typeof valeur === "string" && valeur.trim()
    ? valeur.normalize("NFC").trim()
    : undefined;
}

/** Les tirets typographiques deviennent des tirets, les espaces de toute sorte une seule. */
function typographie(valeur: string): string {
  return valeur.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ");
}

/**
 * Le numéro tel que Légifrance l'écrit : « art. L. 2121-7 » devient « L2121-7 », « 1er » devient « 1 ».
 * Une écriture, pas une interprétation : le résultat passe ensuite par le motif.
 */
export function numeroNormalise(brut: string): string {
  return typographie(brut)
    .replace(/^(?:article|art\.?) ?/i, "")
    .replace(
      /^(\*{0,2}) ?(L\.? ?O|[A-Z])\.? ?(\*{0,2}) ?(?=\d)/i,
      (_tout, avant: string, lettres: string, apres: string) =>
        `${lettres.replace(/[. ]/g, "").toUpperCase()}${avant}${apres}`,
    )
    .replace(new RegExp(`(?<= )${ORDINAL}(?= |$)`, "gi"), (ordinal) =>
      ordinal.toLowerCase(),
    )
    .replace(/^annexe(?= |$)/i, "Annexe")
    .replace(/^(?:unique|liminaire|préliminaire)(?= |$)/i, (nom) =>
      nom.toLowerCase(),
    )
    .replace(/^(?:1 ?er|premier)(?= |$)/i, "1")
    .replace(/\.$/, "");
}

/**
 * Les écritures d'un même numéro que la recherche exacte de l'API distingue : « 1 » et « 1er » ; et
 * l'astérisque des décrets pris en Conseil d'État ou en conseil des ministres, que les actes omettent
 * souvent (« R. 421-1 » pour « R*421-1 »).
 */
export function ecrituresDuNumero(numero: string): string[] {
  if (/^1(?= |$)/.test(numero)) return [numero, `1er${numero.slice(1)}`];
  const [, lettre, etoiles, reste] =
    /^([RDA])(\*{0,2})(\d.*)$/.exec(numero) ?? [];
  if (!lettre) return [numero];
  return [
    numero,
    ...["", "*", "**"]
      .filter((autres) => autres !== etoiles)
      .map((autres) => `${lettre}${autres}${reste}`),
  ];
}

const etoilesDe = (numero: string) => numero.split("*").length - 1;

/**
 * Les articles rendus qui portent ce numéro : sans espaces ni casse, « 1er » comme « 1 ». Un point compte
 * (« 1.1 » n'est pas « 11 »).
 *
 * L'ASTÉRISQUE. Il peut distinguer deux articles d'un même code : R*123-11 du code de l'urbanisme,
 * abrogé, n'est pas R123-11, venu après lui. Leurs versions ne se mêlent donc jamais. L'écriture demandée
 * passe d'abord. `doute` dit pourquoi elle ne suffit pas : l'acte a pu omettre l'astérisque d'un numéro
 * que Légifrance écrit des deux façons, ou en mettre un que Légifrance n'écrit pas.
 */
export function articlesDeCeNumero<A extends { num?: unknown }>(
  articles: readonly A[],
  numero: string,
): { retenus: A[]; doute?: string } {
  const cle = (brut: string) =>
    numeroNormalise(brut).replace(/[ *]/g, "").toLowerCase();
  const parEcriture = new Map<number, { ecrit: string; articles: A[] }>();
  for (const article of articles) {
    if (typeof article.num !== "string" || cle(article.num) !== cle(numero))
      continue;
    const etoiles = etoilesDe(article.num);
    const connus = parEcriture.get(etoiles);
    if (connus) connus.articles.push(article);
    else
      parEcriture.set(etoiles, {
        ecrit: numeroNormalise(article.num),
        articles: [article],
      });
  }
  const exacte = parEcriture.get(etoilesDe(numero));
  const [premiere] = parEcriture.values();
  const retenue = exacte ?? premiere;
  if (!retenue) return { retenus: [] };
  const retenus = retenue.articles;
  if (exacte && etoilesDe(numero) > 0) return { retenus };
  if (parEcriture.size > 1) {
    const ecrits = [...parEcriture.values()].map(({ ecrit }) => ecrit);
    return {
      retenus,
      doute: `Légifrance a plusieurs articles de ce numéro, que l'astérisque distingue : ${ecrits.join(", ")}`,
    };
  }
  return exacte || etoilesDe(numero) === 0
    ? { retenus }
    : {
        retenus,
        doute: `demandé ${numero}, que Légifrance n'écrit que ${retenue.ecrit}`,
      };
}

/** Un numéro d'article seul, tel que le champ `article` l'admet. */
const unNumero = (numero: string) =>
  numero.length <= NUMERO_MAX && NUMERO_D_ARTICLE.test(numero);

/**
 * Escouade (#1800) : PLUSIEURS ARTICLES DANS LE CHAMP D'UN SEUL, comme un visa les écrit : « articles
 * L. 2121-1 et suivants », « L. 2121-1 à L. 2121-3 », « L. 2121-29, L. 2121-7 ». Ces formes restent
 * refusées, sans rien envoyer ; elles ne sont lues que pour dire quoi faire à la place. Chaque morceau
 * doit être un numéro d'article : « Mme Martin a droit à quoi » garde la phrase de tout refus. Une annexe
 * ou un article nommé ne compte pas : « Annexe à R. 122-2 » se demande par `article_id`, et non par l'article
 * R. 122-2.
 *
 * `partielle` : une plage ou « et suivants » couvre des articles qu'elle ne nomme pas, et qu'aucune
 * référence ne vérifiera.
 */
const ARTICLES_DEVANT = /^(?:les )?(?:articles?|arts?\.?) ?/i;
const PONCTUATION_FINALE = / ?[.;,]+$/;
const ET_SUIVANTS = / et (?:suivants|suiv|s|ss|seq|sq)$/i;
/** Un numéro fait de chiffres (« L2121-7 », « R*123-4 », « 7 bis »), pas une annexe ni un article nommé. */
const NUMERO_CHIFFRE = /^(?:LO|[A-Z])?\*{0,2}\d/;
const ENTRE_DEUX_ARTICLES = /,|;| et | à | au /i;
const PLAGE = / à | au /i;

function plusieursArticles(brut: string): "liste" | "partielle" | undefined {
  const ecrit = typographie(brut)
    .trim()
    .replace(ARTICLES_DEVANT, "")
    .replace(PONCTUATION_FINALE, "");
  const fin = ecrit.search(ET_SUIVANTS);
  const nommes = fin < 0 ? ecrit : ecrit.slice(0, fin);
  const morceaux = nommes.split(ENTRE_DEUX_ARTICLES);
  if (
    (fin < 0 && morceaux.length < 2) ||
    !morceaux.every((morceau) => {
      const numero = numeroNormalise(morceau.trim());
      return unNumero(numero) && NUMERO_CHIFFRE.test(numero);
    })
  )
    return undefined;
  return fin >= 0 || PLAGE.test(nommes) ? "partielle" : "liste";
}

const PLUSIEURS: Record<"liste" | "partielle", string> = {
  liste:
    "article ne porte qu'un numéro : demander chaque article nommé à part, avec le même code ou le même texte. Rien n'est parti vers Légifrance.",
  partielle:
    "article ne porte qu'un numéro : demander chaque article nommé à part, avec le même code ou le même texte. Ceux qu'une plage (« à ») ou « et suivants » couvre sans les nommer ne sont ni lus ni vérifiés : le dire dans la réponse. Rien n'est parti vers Légifrance.",
};

/** Le refus d'un numéro : la marche à suivre pour plusieurs articles, la forme attendue sinon. */
function refusDuNumero(brut: string): RefusLegifrance {
  const plusieurs = plusieursArticles(brut);
  return plusieurs
    ? new RefusLegifrance("forme", PLUSIEURS[plusieurs])
    : refus(
        "article",
        "un numéro d'article, comme L2121-7 ou 7 bis ; un numéro d'une autre forme se demande par article_id, trouvé avec search_texts",
      );
}

function numeroDArticle(brut: string): string {
  const numero = numeroNormalise(brut);
  if (numero.length > NUMERO_MAX || !NUMERO_D_ARTICLE.test(numero))
    throw refusDuNumero(brut);
  return numero;
}

function identifiantDeTexte(brut: string): string {
  const id = sansDate(brut);
  if (!IDENTIFIANT_DE_TEXTE.test(id))
    throw refus(
      "text_id",
      "l'identifiant entier d'un texte sur Légifrance, comme LEGITEXT000006070721",
    );
  return id;
}

function identifiantDArticle(brut: string): string {
  if (!IDENTIFIANT_D_ARTICLE.test(brut))
    throw refus(
      "article_id",
      "l'identifiant entier d'un article sur Légifrance, comme LEGIARTI000006438819",
    );
  return brut;
}

function jour(champ: string, brut: string): Jour {
  if (!jourReel(brut)) throw refus(champ, "AAAA-MM-JJ");
  return brut;
}

/** Les champs d'une référence, tels que le schéma les nomme. */
export const CHAMPS_D_UNE_REFERENCE = Object.freeze([
  "article",
  "code",
  "text_nature",
  "text_number",
  "text_date",
  "text_id",
  "article_id",
  "date",
] as const);

/**
 * Une référence demandée. Une référence se désigne d'une seule façon ; deux à la fois se contrediraient
 * peut-être, et sont refusées plutôt que départagées.
 */
export function lireDemande(
  args: Record<string, unknown>,
  aujourdHui: Jour,
): Demande {
  for (const champ of CHAMPS_D_UNE_REFERENCE)
    if (args[champ] !== undefined && typeof args[champ] !== "string")
      throw refus(champ, "du texte");
  const article = ecrite(args.article);
  const code = ecrite(args.code);
  const nature = ecrite(args.text_nature);
  const numero = ecrite(args.text_number);
  const dateDuTexte = ecrite(args.text_date);
  const texteId = ecrite(args.text_id);
  const articleId = ecrite(args.article_id);
  const quand = ecrite(args.date);
  const date = quand ? jour("date", quand) : aujourdHui;

  const parNumero =
    nature !== undefined || numero !== undefined || dateDuTexte !== undefined;
  const facons = [
    code !== undefined,
    parNumero,
    texteId !== undefined,
    articleId !== undefined,
  ].filter(Boolean).length;
  if (facons !== 1 || (articleId && article))
    throw new RefusLegifrance(
      "forme",
      "Désigner la référence d'une seule façon : article_id seul ; ou code, ou text_nature et text_number, ou text_id, avec article pour un article. Rien n'est parti vers Légifrance.",
    );

  if (articleId)
    return {
      date,
      cible: { genre: "article", id: identifiantDArticle(articleId) },
    };
  if (code) {
    if (code.length > CODE_MAX) throw refus("code", "le nom d'un code");
    return {
      date,
      cible: article
        ? {
            genre: "article-de-code",
            code,
            numero: numeroDArticle(article),
          }
        : { genre: "code", code },
    };
  }
  let texte: TexteDemande;
  if (texteId) texte = { par: "identifiant", id: identifiantDeTexte(texteId) };
  else {
    if (!nature || !Object.hasOwn(NATURES, nature))
      throw refus("text_nature", Object.keys(NATURES).join(", "));
    const propre = typographie(numero ?? "").replace(/^n ?[°ºo]\.? ?/i, "");
    if (!NUMERO_DE_TEXTE.test(propre))
      throw refus(
        "text_number",
        "le numéro d'un texte, comme 78-17 ; un texte sans numéro se désigne par text_id",
      );
    texte = {
      par: "numero",
      nature: nature as Nature,
      numero: propre,
      ...(dateDuTexte ? { date: jour("text_date", dateDuTexte) } : {}),
    };
  }
  return {
    date,
    cible: article
      ? {
          genre: "article-de-texte",
          texte,
          numero: numeroDArticle(article),
        }
      : { genre: "texte", texte },
  };
}
