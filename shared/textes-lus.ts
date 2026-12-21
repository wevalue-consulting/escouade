// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1 et §3) : la partie structurée des résultats de l'application
 * « Légifrance ». C'EST UN CONTRAT : le serveur l'écrit (`server/src/plugins/legifrance.ts`), la
 * compétence qui cite un texte et la mention « Lu à la source » de l'écran s'appuient dessus. Un champ
 * peut s'y ajouter, facultatif ; aucun ne change de sens ni de nom sans changer ses lecteurs.
 *
 * CE QUE C'EST. À la fin de chaque résultat réussi de `get_article` et de `check_references`, une ligne
 * fixe : la marque de `./sources-lues` (la même, que l'écran retire déjà de l'affichage), puis un objet
 * JSON, `{"textes":[…]}`, avec un {@link TexteLu} par version que l'API a rendue. Une référence
 * introuvable, refusée ou non vérifiée n'y est pas : elle n'a pas de lien. `search_texts` n'écrit pas
 * cette ligne : un résultat de recherche n'est ni lu ni vérifié.
 *
 * POURQUOI ELLE NE SE CONTREFAIT PAS : comme pour les données ouvertes (`./sources-lues`), seule la
 * dernière ligne de l'enveloppe des contenus extérieurs est lue, collée à sa fermeture, et le serveur
 * l'écrit après tout contenu. Le texte d'un article qui recopierait la marque ne donne rien.
 *
 * CE QUI Y EST ÉCRIT EST CE QUE L'API DIT AVOIR RENDU. Rien n'y est déduit de la forme d'un
 * identifiant. `lien` est composé par le serveur ; l'écran compare des adresses, il n'en lit aucune.
 */
import { lienNormalise, MARQUE_SOURCES_LUES } from "./sources-lues";

/** Le préfixe des outils de l'application intégrée, tel que les nomme le fil. */
export const OUTILS_LEGIFRANCE_PREFIXE = "mcp__legifrance__";

/** Les trois outils, tels que le catalogue les nomme. */
export const OUTILS_LEGIFRANCE = Object.freeze({
  lireArticle: "get_article",
  verifier: "check_references",
  chercher: "search_texts",
} as const);

/** Le seul site d'un lien permanent. */
export const SITE_LEGIFRANCE = "https://www.legifrance.gouv.fr";

/** La base où l'API a trouvé le texte : consolidée (LEGI), ou le seul Journal officiel (JORF). */
export type BaseLegifrance = "LEGI" | "JORF";

/**
 * Le résultat de la table des états (spec 25 §1). Seul `en-vigueur`, sans `nota`, laisse un visa tel quel
 * sans le relire ; les trois autres se marquent « à vérifier », avec leur `detail`. Un code peut avoir un
 * nota que rien ne rend : voir {@link TexteLu.nota}.
 */
export type ResultatDuTexte =
  | "en-vigueur"
  | "pas-en-vigueur"
  | "a-verifier"
  | "non-consolide";

/** Une version d'un article, d'un texte ou d'un code, telle que l'API dit l'avoir rendue. */
export type TexteLu = {
  /**
   * `lu` : `get_article` a rendu le texte de cette version. `verifie` : `check_references` a vu qu'elle
   * existe, et son état ; son texte n'a pas été lu.
   */
  lecture: "lu" | "verifie";
  /** Le texte lu dépassait la place d'un résultat : le collègue IA n'en a eu que le début. */
  coupe?: true;
  /**
   * L'adresse permanente, sur {@link SITE_LEGIFRANCE} : celle de la version rendue pour un article, celle
   * du texte ou du code, sans sa version, pour un texte entier.
   */
  lien: string;
  /** La référence en clair : « article L2121-7 du code général des collectivités territoriales ». */
  reference: string;
  base: BaseLegifrance;
  /** L'identifiant commun de toutes les versions de l'objet. */
  cid: string;
  /**
   * L'identifiant de la version rendue. Pour un texte entier, l'API le date d'un jour à elle
   * (`LEGITEXT…_01-01-2027`), qui n'est pas forcément `debut` : lire les dates dans `debut` et `fin`.
   */
  version: string;
  /** Le premier jour de la version, `AAAA-MM-JJ` ; absent quand l'API n'en donne pas. */
  debut?: string;
  /** Le jour où la version cesse, exclu, `AAAA-MM-JJ` ; absent quand elle court encore. */
  fin?: string;
  /** Le jour de la publication, pour un texte du seul Journal officiel. */
  publication?: string;
  /**
   * L'état juridique, tel que l'API l'écrit (`VIGUEUR`, `ABROGE_DIFF`…) ; absent si elle n'en dit pas, et
   * pour un texte du seul Journal officiel, dont elle ne suit pas l'état.
   */
  etat?: string;
  resultat: ResultatDuTexte;
  /**
   * Le résultat en français, à dire après lui : « abrogé le 3 mars 2024 », « transféré », « cette
   * version prend fin le 1er janvier 2028 ». Absent pour une version simplement en vigueur.
   */
  detail?: string;
  /**
   * Légifrance attache un nota à cette version. Il peut en limiter la vigueur (un territoire, une date
   * d'application) sans que l'état le dise : `en-vigueur` avec un nota demande de lire l'article ou, pour
   * un texte entier, dont aucun outil ne rend le nota, de le lire sur le site, par `lien`.
   *
   * SON ABSENCE N'EST PAS TOUJOURS « PAS DE NOTA » (#1790). L'API ne le rend qu'avec un article lu ou un
   * texte consulté. Il manque donc, même s'il existe :
   * - pour un code : la liste des codes n'en rend pas. Le texte du résultat le dit (#1794) ;
   * - pour un texte consolidé demandé par sa nature et son numéro, quand il n'est pas `en-vigueur` : il n'est
   *   alors que cherché. En vigueur, il est aussi consulté, et porte le nota que l'API rend (#1794) ; si la
   *   consultation échoue, il est `a-verifier`. À confronter au bac d'essai (#1785) : le nota d'un texte
   *   entier est vide dans toutes les réponses enregistrées ;
   * - pour un article du seul Journal officiel : `get_article` l'écrit dans son texte, mais il n'est pas
   *   repris ici. Son résultat n'est jamais `en-vigueur`.
   * Le nota d'un texte n'est pas reporté sur ses articles.
   */
  nota?: true;
  /** Le jour pour lequel la référence a été demandée. */
  dateDemandee: string;
  /** Le jour de la lecture sur Légifrance, à l'heure de Paris. */
  luLe: string;
};

/** Au plus, par résultat : `check_references` en vérifie quinze. */
const TEXTES_MAX = 50;
const TEXTE_MAX = 300;
const FERMETURE = "\n</untrusted_data>";
const JOUR = /^\d{4}-\d{2}-\d{2}$/;

const BASES: readonly unknown[] = ["LEGI", "JORF"];
const RESULTATS: readonly unknown[] = [
  "en-vigueur",
  "pas-en-vigueur",
  "a-verifier",
  "non-consolide",
];

/** La ligne à écrire à la fin d'un résultat, ou rien si l'API n'a rendu aucune version. */
export function ligneDesTextesLus(textes: readonly TexteLu[]): string {
  if (textes.length === 0) return "";
  return `${MARQUE_SOURCES_LUES} ${JSON.stringify({ textes: textes.slice(0, TEXTES_MAX) })}`;
}

function mot(valeur: unknown): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const propre = valeur.replace(/\s+/g, " ").trim();
  return propre ? propre.slice(0, TEXTE_MAX) : undefined;
}

function jour(valeur: unknown): string | undefined {
  return typeof valeur === "string" && JOUR.test(valeur) ? valeur : undefined;
}

/** Un texte relu champ par champ, ou `null` s'il lui manque ce sans quoi une mention mentirait. */
function texteLu(brut: unknown): TexteLu | null {
  if (!brut || typeof brut !== "object") return null;
  const t = brut as Record<string, unknown>;
  const lien = lienNormalise(t.lien);
  const reference = mot(t.reference);
  const cid = mot(t.cid);
  const version = mot(t.version);
  const dateDemandee = jour(t.dateDemandee);
  const luLe = jour(t.luLe);
  if (!lien || new URL(lien).origin !== SITE_LEGIFRANCE) return null;
  if (!reference || !cid || !version || !dateDemandee || !luLe) return null;
  if (t.lecture !== "lu" && t.lecture !== "verifie") return null;
  if (!BASES.includes(t.base) || !RESULTATS.includes(t.resultat)) return null;
  const debut = jour(t.debut);
  const fin = jour(t.fin);
  const publication = jour(t.publication);
  const etat = mot(t.etat);
  const detail = mot(t.detail);
  return {
    lecture: t.lecture,
    lien,
    reference,
    base: t.base as BaseLegifrance,
    cid,
    version,
    ...(debut ? { debut } : {}),
    ...(fin ? { fin } : {}),
    ...(publication ? { publication } : {}),
    ...(etat ? { etat } : {}),
    resultat: t.resultat as ResultatDuTexte,
    ...(detail ? { detail } : {}),
    ...(t.nota === true ? { nota: true as const } : {}),
    ...(t.coupe === true ? { coupe: true as const } : {}),
    dateDemandee,
    luLe,
  };
}

/**
 * Les textes d'un résultat de l'application, lus dans sa dernière ligne seulement, et seulement si
 * cette ligne est collée à la fermeture de l'enveloppe qui termine le texte. Toute autre forme : rien.
 * `resultat` est le texte tel que le fil le garde, déjà décodé s'il arrivait en chaîne JSON.
 */
export function textesLusDuResultat(resultat: unknown): TexteLu[] {
  if (typeof resultat !== "string") return [];
  const fin = resultat.trimEnd();
  if (!fin.endsWith(FERMETURE)) return [];
  const contenu = fin.slice(0, -FERMETURE.length);
  const derniere = contenu.slice(contenu.lastIndexOf("\n") + 1);
  if (!derniere.startsWith(`${MARQUE_SOURCES_LUES} `)) return [];
  let corps: unknown;
  try {
    corps = JSON.parse(derniere.slice(MARQUE_SOURCES_LUES.length + 1));
  } catch {
    return [];
  }
  const liste =
    corps && typeof corps === "object"
      ? (corps as { textes?: unknown }).textes
      : undefined;
  if (!Array.isArray(liste)) return [];
  return liste
    .slice(0, TEXTES_MAX)
    .map(texteLu)
    .filter((texte): texte is TexteLu => texte !== null);
}

/** Ce qu'un état oppose à qui veut citer : 2, à ne pas citer tel quel ; 1, en vigueur avec un terme ; 0, rien. */
function reserve({ resultat, detail, fin }: TexteLu): 0 | 1 | 2 {
  if (resultat !== "en-vigueur") return 2;
  return detail || fin ? 1 : 0;
}

/** Une version lue et vérifiée : voir {@link textesLusDuFil}, « Lue et vérifiée ». */
function lueEtVerifiee(lu: TexteLu, verifie: TexteLu): TexteLu {
  return {
    ...(reserve(lu) > reserve(verifie) ? lu : verifie),
    lecture: "lu",
    luLe: lu.luLe,
    ...(lu.coupe ? { coupe: true as const } : {}),
    ...(lu.nota || verifie.nota ? { nota: true as const } : {}),
  };
}

/**
 * Ce qu'un fil a lu ou vérifié sur Légifrance : chaque lien permanent normalisé, avec la version qu'il
 * désigne. `appels` : chaque appel d'outil du fil, avec son nom et son résultat s'il en a un.
 *
 * Seuls `get_article` et `check_references` de l'application intégrée comptent, jamais un outil du même
 * nom chez un autre serveur, ni `search_texts`. Une lecture faite par un collègue consulté n'y est pas
 * (spec 25, question 5).
 *
 * D'UN MÊME OUTIL, la dernière réponse gagne, et garde le `nota` déjà vu de la même version ou à la même
 * date, que toute vérification ne rend pas ({@link TexteLu.nota}).
 *
 * LUE ET VÉRIFIÉE (#1796). Une version lue le reste, avec le jour de sa lecture (`luLe`), sa coupe et son
 * nota. Son état, lui, vaut pour la date demandée, et les deux outils ont pu répondre pour deux dates :
 * l'article lu aujourd'hui, puis vérifié au jour d'une séance où il ne valait pas encore. Rien ne dit ici
 * pour laquelle la réponse le cite. L'état rendu, avec sa `dateDemandee`, est donc le plus réservé des
 * deux, et celui de la vérification à réserve égale, dans quelque ordre qu'aient été faits les appels :
 * - la réserve d'une vérification se voit, même si une lecture à une autre date la suit ;
 * - celle d'une lecture reste, même si une vérification à une autre date n'a rien à redire.
 * Une réserve se lève en redemandant la version au même outil, à la date qui compte. La limite : d'ici là,
 * elle peut rester à côté d'un lien cité pour une date où la version vaut. Le détail dit pour quel jour.
 */
export function textesLusDuFil(
  appels: Iterable<{ nom: string; resultat?: unknown }>,
): Map<string, TexteLu> {
  const lus = new Map<string, TexteLu>();
  const verifies = new Map<string, TexteLu>();
  for (const { nom, resultat } of appels) {
    const lecture =
      nom === `${OUTILS_LEGIFRANCE_PREFIXE}${OUTILS_LEGIFRANCE.lireArticle}`
        ? "lu"
        : nom === `${OUTILS_LEGIFRANCE_PREFIXE}${OUTILS_LEGIFRANCE.verifier}`
          ? "verifie"
          : null;
    if (lecture === null) continue;
    const dernieres = lecture === "lu" ? lus : verifies;
    for (const texte of textesLusDuResultat(resultat)) {
      if (texte.lecture !== lecture) continue;
      const avant = dernieres.get(texte.lien);
      // Le lien d'un texte entier ne dit pas sa version, et l'API date l'identifiant de celle-ci
      // autrement par la consultation et par la recherche : la même date demandée la désigne aussi.
      const memeVersion =
        avant?.version === texte.version ||
        avant?.dateDemandee === texte.dateDemandee;
      dernieres.set(
        texte.lien,
        avant?.nota && memeVersion ? { ...texte, nota: true } : texte,
      );
    }
  }
  const textes = new Map(verifies);
  for (const [lien, lu] of lus) {
    const verifie = verifies.get(lien);
    textes.set(lien, verifie ? lueEtVerifiee(lu, verifie) : lu);
  }
  return textes;
}
