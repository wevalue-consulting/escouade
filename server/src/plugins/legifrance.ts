// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1 et §2) : l'application « Légifrance », les codes, lois et règlements que
 * publie la DILA, lus à la source dans leur version en vigueur à une date.
 *
 * TROIS OUTILS, QUI LISENT. `get_article` rend un article avec son texte ; `check_references` dit pour
 * quinze références au plus, articles, textes ou codes, si elles existent et leur état, sans texte ;
 * `search_texts` cherche par mots et ne rend que des références. Aucun ne rend un texte entier.
 *
 * CE QUI SORT. Voir `./legifrance-acces.ts` (les deux adresses, les champs, le plafond) et
 * `./legifrance-demande.ts` (la forme de chaque champ). L'adresse de la ligne en base n'est pas lue.
 *
 * TROUVER UN ARTICLE. Par son identifiant : sa version, puis celle qui vaut à la date, parmi celles que
 * l'API lui connaît. Par son numéro : la recherche de l'API dans toutes les versions (fonds `…_ETAT`),
 * puis la version retenue. `getArticleWithIdAndNum` n'est pas employé : le Swagger dit qu'il ne rend que
 * la version en vigueur au jour de l'appel, et un article abrogé y serait « introuvable » à tort. Le
 * Journal officiel n'est lu que si LEGI n'a rien.
 *
 * TROUVER UN TEXTE ENTIER par son numéro : la même recherche, puis sa consultation s'il est en vigueur, car
 * elle seule rend le nota qui peut limiter cette vigueur (#1794).
 *
 * RIEN QUE L'OUTIL AURAIT DÉDUIT. La base, le CID, la version, ses dates et son état sont ceux de la
 * réponse. Une réponse d'une autre forme est dite telle, jamais lue comme « introuvable ». Un résultat
 * de recherche dont le numéro ou la nature n'est pas celui demandé est laissé de côté : jamais l'article
 * voisin. Plusieurs textes ou versions possibles : « à vérifier », sans choisir.
 *
 * LE REGISTRE garde l'outil, les références et le nombre de résultats (`identifiers`), ou le code du
 * refus ; ni les mots d'une recherche, ni le texte rendu.
 *
 * LE RÉSULTAT se termine par la partie structurée (`@openbot/shared/textes-lus`), un contrat : la
 * compétence et la mention « Lu à la source » de l'écran la lisent.
 *
 * À CONFRONTER AU BAC D'ESSAI (#1785) : les réponses de `getArticleByCid`, la recherche combinée d'un
 * texte et d'un article, un article du seul Journal officiel, les adresses des liens permanents, et le
 * nota d'un texte entier.
 */
import {
  ligneDesTextesLus,
  OUTILS_LEGIFRANCE,
  SITE_LEGIFRANCE,
  type TexteLu,
} from "@openbot/shared/textes-lus";
import { cutAtCodeUnits } from "../channels/text";
import { cleanText } from "../documents/pdf-text";
import { avecArret } from "./arret-des-appels";
import {
  type Appel,
  type CodeDeRefus,
  chercher,
  type Filtre,
  type Fonds,
  lireArticle,
  lireTexteConsolide,
  lireTexteDuJournalOfficiel,
  lireVersionsDUnArticle,
  listerCodes,
  ouvrirAppel,
  RefusLegifrance,
} from "./legifrance-acces";
import {
  type CHAMPS_D_UNE_REFERENCE,
  articlesDeCeNumero,
  type Demande,
  ecrituresDuNumero,
  lireDemande,
  NATURES,
  sansDate,
  type TexteDemande,
} from "./legifrance-demande";
import {
  dateLue,
  abrogeLe,
  enFrancais,
  etatDuLibelle,
  etatEnClair,
  type Jour,
  jourDeParis,
  jourReel,
  type Position,
  type Verdict,
  type VersionDatee,
  verdict,
  versionDatee,
  versionPour,
} from "./legifrance-etats";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import { plainQuery } from "./searxng";

/** Le nom qui figure dans les phrases d'un appel arrêté. */
const FOURNISSEUR = "Légifrance";

/** Ce que `check_references` vérifie au plus en un appel. */
export const REFERENCES_MAX = 15;
/** Une recherche, pas un document. */
export const MOTS_MAX = 200;
export const RESULTATS_MAX = 10;

/**
 * Ce qu'une référence peut coûter : la chercher, lire sa version, puis le Journal officiel si LEGI n'a
 * rien. Aucun chemin de ce fichier n'en demande plus (test « le compte des requêtes »).
 */
export const REQUETES_PAR_REFERENCE = 3;
/** La liste des codes : 108 au relevé, par pages de 100, le maximum que dit le Swagger. */
export const PAGES_DE_CODES = 2;
const CODES_PAR_PAGE = 100;
const CODES_VALABLES_MS = 24 * 3_600_000;
/** Les versions d'un même numéro : un article fiscal en a plus de trente. */
const VERSIONS_PAR_PAGE = 100;

const REFERENCE_MAX = 200;
const COUPE = "[…coupé : la suite se lit sur Légifrance]";

const REFERENCE_SCHEMA = {
  code: {
    type: "string",
    description:
      "The code's full title in French, exactly as Légifrance writes it, such as Code général des collectivités territoriales. No abbreviation.",
  },
  article: {
    type: "string",
    description:
      "The article's number alone, such as L2121-7, R*123-4 or 7 bis, without its paragraph (I, 2°, alinéa 3). With code, or with the text's fields.",
  },
  text_nature: {
    type: "string",
    enum: Object.keys(NATURES),
    description:
      "The nature of a text that is not a code (loi also covers organic laws). With text_number.",
  },
  text_number: {
    type: "string",
    description:
      "The text's number, such as 78-17 or 2005-1309. A text without a number is named by text_id.",
  },
  text_date: {
    type: "string",
    description:
      "The date in the text's title, AAAA-MM-JJ (6 janvier 1978 is 1978-01-06). It is compared with the title found, never sent.",
  },
  text_id: {
    type: "string",
    description:
      "The Légifrance identifier of a text or a code, from search_texts or a previous result. The Constitution is only named this way.",
  },
  article_id: {
    type: "string",
    description:
      "The Légifrance identifier of an article (its CID or one of its versions), from search_texts or a previous result. Alone.",
  },
  date: {
    type: "string",
    description:
      "The day the reference must be in force, AAAA-MM-JJ: the date of a council meeting, of a fact. Default: today in Paris.",
  },
} satisfies Record<(typeof CHAMPS_D_UNE_REFERENCE)[number], unknown>;

const FONDS_DE_RECHERCHE = Object.freeze({
  codes: "CODE_DATE",
  consolidated_texts: "LODA_DATE",
  official_journal: "JORF",
} as const satisfies Record<string, Fonds>);

/**
 * Les natures cherchées au Journal officiel : toujours envoyées. Le Journal officiel publie aussi des
 * mesures nominatives sous des natures à elles (délégations, citations, élections…), qui ne se cherchent
 * donc pas par nom. Un arrêté, un décret ou une décision nominatifs gardent la nature des autres : la
 * compétence demande, elle, de ne mettre aucun nom dans une recherche.
 */
const NATURES_DU_JOURNAL_OFFICIEL: readonly string[] = Object.freeze([
  ...Object.values(NATURES).flatMap(({ api }) => api),
  "CIRCULAIRE",
]);

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: OUTILS_LEGIFRANCE.lireArticle,
    description:
      "Read one article of French law on Légifrance (DILA), in the version in force on a given day. Name it by code and article, by the text's nature and number and article, or by its identifier. Returns the article's text, its version, dates, legal state and permanent link. Read an article here before quoting or summarising it: never quote a law from memory. If it answers introuvable, say so and do not substitute another article.",
    inputSchema: {
      type: "object",
      properties: REFERENCE_SCHEMA,
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_LEGIFRANCE.verifier,
    description: `Check that references to French law exist and are in force on a given day, without reading their text: up to ${REFERENCES_MAX} at once, each an article, a whole text (loi, décret, arrêté…) or a code. Returns, for each one: en vigueur, pas en vigueur, à vérifier with the reason, non consolidé, or introuvable, with its permanent link. Use it for the citations of a draft (« Vu … »).`,
    inputSchema: {
      type: "object",
      properties: {
        references: {
          type: "array",
          // Escouade (#1786) : la date est dans chaque référence, pas à côté de la liste. Un modèle
          // l'oublie souvent sans cette phrase, et la réponse vaut alors pour aujourd'hui, pas pour la
          // séance (essai du 21 décembre 2026, dans la PR 1792).
          description:
            "One entry per reference. Put date in every entry when the draft has a meeting or signature date: without it, the answer is for today.",
          minItems: 1,
          maxItems: REFERENCES_MAX,
          items: {
            type: "object",
            properties: REFERENCE_SCHEMA,
            additionalProperties: false,
          },
        },
      },
      required: ["references"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_LEGIFRANCE.chercher,
    description: `Search French law on Légifrance by words, when the reference is unknown. Returns at most ${RESULTATS_MAX} references with their identifiers, without any text: read the ones you keep with get_article. Send only legal terms (at most ${MOTS_MAX} characters), never a person's name nor anything from the case at hand: the words leave this deployment for the State's API.`,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: `Legal terms, in French, at most ${MOTS_MAX} characters.`,
        },
        collection: {
          type: "string",
          enum: Object.keys(FONDS_DE_RECHERCHE),
          description:
            "codes (default), consolidated_texts (laws, ordinances, decrees and orders kept up to date) or official_journal (texts as published).",
        },
        date: {
          type: "string",
          description:
            "codes and consolidated_texts only: the day the text must be in force, AAAA-MM-JJ. Default: today in Paris.",
        },
        published_from: {
          type: "string",
          description:
            "consolidated_texts and official_journal only: published on or after this day, AAAA-MM-JJ.",
        },
        published_to: {
          type: "string",
          description:
            "consolidated_texts and official_journal only: published on or before this day, AAAA-MM-JJ.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
]);

/** La liste est ce fichier : aucun identifiant n'est nécessaire pour la connaître. */
export const listNeedsCredential = false;

/** Ramenée à jour à chaque démarrage, comme celle de SearXNG. */
export const listIsThisCode = true;

export async function listTools(): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({
    ...tool,
    inputSchema: structuredClone(tool.inputSchema),
  }));
}

// --- Lire une réponse ------------------------------------------------------------------------------

type Objet = Record<string, unknown>;

function inattendue(): RefusLegifrance {
  return new RefusLegifrance("reponse-inattendue");
}

function estObjet(valeur: unknown): valeur is Objet {
  return !!valeur && typeof valeur === "object" && !Array.isArray(valeur);
}

/** Une liste que la réponse doit porter : son absence est une autre forme, pas « aucun résultat ». */
function listeAttendue(valeur: unknown): Objet[] {
  if (!Array.isArray(valeur)) throw inattendue();
  return valeur.filter(estObjet);
}

/** Une liste qui peut manquer. */
function liste(valeur: unknown): Objet[] {
  return Array.isArray(valeur) ? valeur.filter(estObjet) : [];
}

/** Un mot court d'une réponse, sur une ligne et sans rien d'invisible. */
function mot(valeur: unknown, max = REFERENCE_MAX): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const propre = cleanText(
    valeur.replace(/<\/?mark>/gi, "").replace(/\p{Cc}+/gu, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (!propre) return undefined;
  return propre.length > max ? `${cutAtCodeUnits(propre, max)}…` : propre;
}

const IDENTIFIANT_RENDU = /^[A-Za-z0-9_-]{1,60}$/;

/** Un identifiant rendu par l'API : il entre dans une adresse et dans la requête suivante. */
function identifiantRendu(valeur: unknown): string {
  if (typeof valeur !== "string" || !IDENTIFIANT_RENDU.test(valeur))
    throw inattendue();
  return valeur;
}

const ENTITE =
  /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp|laquo|raquo));/gi;
const NOMMEES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  laquo: "«",
  raquo: "»",
};

/** Ce qu'une abréviation met en exposant : « 1er », « 2e », « nos », « Mme ». Le sens tient sans l'exposant. */
const ABREGE =
  /^(?:er|ers|re|res|ère|ères|e|es|ème|èmes|eme|me|mes|nd|nde|d|de|o|os|r|lle|lles)$/i;

/** Une balise. Un « < » suivi d'autre chose est du texte : « < 10 mg et > 5 mg ». */
const BALISE = /<[a-z/!][^<>]*>/gi;

/**
 * Un exposant et ce qu'il contient, sur une ligne ou, à défaut, sur plusieurs : un `<br/>` y est déjà
 * devenu une fin de ligne (#1790). Sur plusieurs, il s'arrête au début d'un autre : une balise jamais
 * fermée n'avale pas la suite.
 */
const EXPOSANT = /<sup\b[^<>]*>(.*?|(?:(?!<sup\b)[\s\S])*?)<\/sup>/gi;

/**
 * Un exposant, sans sa balise : « 10<sup>6</sup> » vaut 10^6, et « 106 » serait un autre nombre. L'espace
 * que Légifrance met souvent dans la balise (« 1<sup>er </sup>janvier ») reste, comme une fin de ligne au
 * bord ; à l'intérieur, une fin de ligne devient une espace.
 */
function exposant(contenu: string): string {
  const sansBalise = contenu.replace(BALISE, "");
  const dedans = sansBalise.trim();
  if (!dedans) return sansBalise;
  const debut = sansBalise.indexOf(dedans);
  const avant = sansBalise.slice(0, debut);
  const apres = sansBalise.slice(debut + dedans.length);
  const nu = dedans.replace(/\s+/g, " ");
  // Une abréviation, un appel de note « (1) », ou un signe seul.
  const telQuel =
    ABREGE.test(nu) || /^\(.*\)$/.test(nu) || !/[\p{L}\d]/u.test(nu);
  const simple = /^[-+\u2212]?[\p{L}\d]+$/u.test(nu);
  const lisible = telQuel ? nu : simple ? `^${nu}` : `^(${nu})`;
  return avant + lisible + apres;
}

/**
 * Le texte d'un article, d'après son HTML : une ligne par paragraphe, sans balise. Les entités sont
 * décodées en une passe, après les balises : `&lt;b&gt;` reste du texte. Une image, souvent une formule,
 * est dite.
 */
export function texteLisible(html: unknown): string {
  if (typeof html !== "string") return "";
  const decode = html
    .replace(/\s+/g, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/table)\b[^<>]*>/gi, "\n")
    .replace(/<\/t[dh]\b[^<>]*>/gi, " | ")
    // Avant l'exposant, qui retire les balises de son contenu : une image y serait perdue sans le dire.
    .replace(/<img\b[^<>]*>/gi, " [image, à voir sur Légifrance] ")
    .replace(EXPOSANT, (_tout, contenu: string) => exposant(contenu))
    .replace(BALISE, "")
    .replace(
      ENTITE,
      (entite, decimal?: string, hexa?: string, nom?: string) => {
        if (nom) return NOMMEES[nom.toLowerCase()] ?? entite;
        const point = Number.parseInt(decimal ?? hexa ?? "", decimal ? 10 : 16);
        return point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : entite;
      },
    );
  return cleanText(decode)
    .split("\n")
    .map((ligne) => ligne.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- La liste des codes ----------------------------------------------------------------------------

type Code = VersionDatee & { cid: string; titre: string };
type ListeDesCodes = { codes: Code[]; lueLe: Jour; jusque: number };

/** Une liste par adresse de l'API : celle du bac d'essai n'est pas celle de la production. */
const codesGardes = new Map<string, ListeDesCodes>();

/** Pour les tests : oublie la liste des codes. */
export function oublierLesCodes(): void {
  codesGardes.clear();
}

/** La liste gardée la plus récente est-elle encore bonne, quelle que soit l'adresse. */
function listeAJour(maintenant: number): boolean {
  return [...codesGardes.values()].some(({ jusque }) => maintenant < jusque);
}

/** Comparer deux noms de code sans leurs accents, leur casse ni leur ponctuation. */
function plie(nom: string): string {
  return nom
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function listeDesCodes(appel: Appel): Promise<ListeDesCodes> {
  const gardee = codesGardes.get(appel.adresses.api);
  if (gardee && Date.now() < gardee.jusque) return gardee;
  const parCid = new Map<string, Code>();
  let total = 0;
  for (let page = 1; page <= PAGES_DE_CODES; page++) {
    const reponse = await listerCodes(appel, page, CODES_PAR_PAGE);
    total = Number(reponse.totalResultNumber);
    if (!Number.isInteger(total)) throw inattendue();
    for (const brut of listeAttendue(reponse.results)) {
      const cid = identifiantRendu(brut.cid);
      const titre = mot(brut.titre);
      if (!titre) throw inattendue();
      parCid.set(cid, {
        ...versionDatee(identifiantRendu(brut.id), brut),
        cid,
        titre,
      });
    }
    if (parCid.size >= total) break;
  }
  // Une liste incomplète dirait « introuvable » d'un code qui existe.
  if (parCid.size === 0 || parCid.size < total) throw inattendue();
  const liste = {
    codes: [...parCid.values()],
    lueLe: jourDeParis(),
    jusque: Date.now() + CODES_VALABLES_MS,
  };
  codesGardes.set(appel.adresses.api, liste);
  return liste;
}

/** Un titre sans la précision qui distingue deux codes : « (ancien) », « (nouveau) », « (édition 2006) ». */
function sansPrecision(titre: string): string {
  return titre.replace(/\s*\([^()]*\)\s*$/, "");
}

/**
 * Les codes qu'un nom désigne. Légifrance garde sous des titres voisins un code et celui qui l'a remplacé :
 * « Code forestier », abrogé, et « Code forestier (nouveau) ». Les actes n'écrivent pas la précision. Un
 * titre écrit avec elle n'en désigne qu'un.
 */
function codesNommes({ codes }: ListeDesCodes, nom: string): Code[] {
  const cherche = plie(nom);
  const precis = codes.filter(
    ({ titre }) =>
      plie(titre) === cherche && plie(sansPrecision(titre)) !== cherche,
  );
  return precis.length > 0
    ? precis
    : codes.filter(({ titre }) => plie(sansPrecision(titre)) === cherche);
}

/** Des codes, chacun avec l'identifiant qui le désigne sans équivoque : deux titres peuvent se confondre. */
const entreGuillemets = (codes: readonly Code[]) =>
  codes.map(({ titre, cid }) => `« ${titre} » (${cid})`).join(", ");

const aRedemander = (codes: readonly Code[]) =>
  `redemander avec le text_id du bon code : ${entreGuillemets(codes)}`;

/** Le code que ce nom désigne à cette date, et ses homonymes. */
function codeNomme(
  liste: ListeDesCodes,
  nom: string,
  date: Jour,
): { code: Code; homonymes: Code[] } | Absente {
  const codes = codesNommes(liste, nom);
  const cherche = plie(nom);
  const [seul, ...autres] = codes;
  if (!seul) return { absente: "code-inconnu" };
  if (autres.length === 0)
    return plie(seul.titre) === cherche
      ? { code: seul, homonymes: [] }
      : {
          // « Code rural » : l'ancien, ou le code rural et de la pêche maritime.
          absente: "code-ambigu",
          detail: `aucun code n'a ce titre exact ; ${aRedemander(liste.codes.filter(({ titre }) => plie(titre).startsWith(`${cherche} `)))}`,
        };
  const choix = versionPour(codes, date);
  if (
    !choix ||
    choix.position === "plusieurs" ||
    choix.position === "sans-date"
  )
    return {
      absente: "code-ambigu",
      detail: `Légifrance a plusieurs codes de ce nom à cette date ; ${aRedemander(codes)}`,
    };
  return {
    code: choix.version,
    homonymes: codes.filter((code) => code !== choix.version),
  };
}

// --- Les références en clair, et leurs liens --------------------------------------------------------

/** Comment un article se rattache à son texte, d'après la nature que son titre écrit en premier. */
const LIAISONS: readonly [RegExp, string][] = [
  [/^(?:code|livre|décret|règlement)(?!\p{L})/iu, " du "],
  [/^(?:loi|décision|délibération)(?!\p{L})/iu, " de la "],
  [/^(?:ordonnance|arrêté)(?!\p{L})/iu, " de l'"],
];

/** « article L2121-7 du code général des collectivités territoriales ». */
function referenceDArticle(numero: string | undefined, titre?: string): string {
  const article = numero ? `article ${numero}` : "article sans numéro";
  if (!titre) return article;
  const liaison = LIAISONS.find(([nature]) => nature.test(titre))?.[1];
  // Le premier mot entier : Légifrance titre les lois récentes « LOI n° … ».
  const texte = liaison
    ? `${liaison}${titre.replace(/^\p{L}+/u, (nature) => nature.toLowerCase())}`
    : `, ${titre}`;
  return mot(`${article}${texte}`) ?? article;
}

/**
 * L'adresse permanente de ce que l'API a rendu, d'après sa base et la nature du texte, jamais d'après la
 * forme de l'identifiant. À CONFRONTER à l'œil sur le site : il refuse les requêtes automatiques.
 */
const LIENS = {
  articleDeCode: (id: string) => `${SITE_LEGIFRANCE}/codes/article_lc/${id}`,
  articleDeTexte: (id: string) => `${SITE_LEGIFRANCE}/loda/article_lc/${id}`,
  articlePublie: (id: string) => `${SITE_LEGIFRANCE}/jorf/article_jo/${id}`,
  code: (id: string) => `${SITE_LEGIFRANCE}/codes/texte_lc/${sansDate(id)}`,
  texte: (id: string) => `${SITE_LEGIFRANCE}/loda/id/${sansDate(id)}`,
  textePublie: (id: string) => `${SITE_LEGIFRANCE}/jorf/id/${sansDate(id)}`,
};

// --- Résoudre une référence --------------------------------------------------------------------------

/** Une version que l'API a rendue. `texte` n'est rempli que pour un article. */
type Trouvee = {
  fiche: Omit<TexteLu, "lecture">;
  texte?: string;
  nota?: string;
  /** Un code : aucune requête de ce fichier n'en rend le nota ({@link leCode}). */
  notaNonLu?: true;
  /** Quand l'identifiant demandé est celui d'une autre version : ses dates. */
  autreVersion?: string;
};

type Absente =
  /** Ni LEGI ni le Journal officiel n'ont l'objet. `detail` dit où il a été cherché, s'il y a un doute. */
  | { absente: "introuvable"; detail?: string }
  /** Plusieurs textes portent ce numéro. */
  | { absente: "ambigue" }
  /** Le texte ou l'article existe aujourd'hui, mais l'API n'en a pas de version à la date demandée. */
  | { absente: "sans-version" }
  /** Aucun code de ce nom dans la liste de Légifrance. */
  | { absente: "code-inconnu" }
  /** Plusieurs codes répondent à ce nom, et la date ne les départage pas. */
  | { absente: "code-ambigu"; detail: string };

type Resolution = Trouvee | Absente;

function dates({ debut, fin }: VersionDatee): Pick<TexteLu, "debut" | "fin"> {
  return {
    ...(debut.jour ? { debut: debut.jour } : {}),
    ...(fin.jour ? { fin: fin.jour } : {}),
  };
}

function periode({ debut, fin }: Pick<TexteLu, "debut" | "fin">): string {
  if (!debut) return "sans date";
  return fin
    ? `du ${enFrancais(debut)} au ${enFrancais(fin)}`
    : `depuis le ${enFrancais(debut)}`;
}

function verdictPublie(publication: Jour | null): Verdict {
  return {
    resultat: "non-consolide",
    detail: publication
      ? `publié au Journal officiel le ${enFrancais(publication)}, état non suivi par Légifrance`
      : "publié au Journal officiel, état non suivi par Légifrance",
  };
}

/** Le texte dont un article fait partie, d'après `textTitles`, et si c'est un code. */
function texteDeLArticle(article: Objet): {
  cid?: string;
  titre?: string;
  deCode: boolean;
  publication: Jour | null;
} {
  const titres = liste(article.textTitles);
  const code = titres.find(({ nature }) => nature === "CODE");
  // Un article de loi consolidée y nomme aussi sa publication, sans état : le texte consolidé d'abord.
  const retenu =
    code ?? titres.find(({ etat }) => mot(etat) !== undefined) ?? titres[0];
  const titre = mot(retenu?.titreLong) ?? mot(retenu?.titre);
  const cid = mot(retenu?.cid, 40);
  return {
    ...(cid ? { cid } : {}),
    ...(titre ? { titre } : {}),
    deCode: code !== undefined,
    publication:
      titres
        .map(({ datePubli }) => dateLue(datePubli).jour)
        .find((jour) => jour !== null) ?? null,
  };
}

const estDeLegi = ({ origine }: Objet) => origine === "LEGI";
const estDuJorf = ({ origine }: Objet) => origine === "JORF";

/**
 * Un article consolidé rendu par l'API, avec le résultat de la table. Son état et ses dates sont les
 * siens : ceux de la liste où il a été choisi ne servent qu'à le choisir.
 */
function articleConsolide(
  article: Objet,
  position: Position,
  date: Jour,
): Trouvee {
  const version = versionDatee(identifiantRendu(article.id), article);
  const parent = texteDeLArticle(article);
  const nota = texteLisible(article.notaHtml) || texteLisible(article.nota);
  const placee =
    position === "plusieurs" ? position : placer(version, position, date);
  return {
    fiche: {
      lien: parent.deCode
        ? LIENS.articleDeCode(version.id)
        : LIENS.articleDeTexte(version.id),
      reference: referenceDArticle(mot(article.num, 40), parent.titre),
      base: "LEGI",
      cid: identifiantRendu(article.cid),
      version: version.id,
      ...dates(version),
      ...(version.etat ? { etat: version.etat } : {}),
      ...verdict(version, placee),
      ...(nota ? { nota: true as const } : {}),
      dateDemandee: date,
      luLe: jourDeParis(),
    },
    texte: texteLisible(article.texteHtml) || texteLisible(article.texte),
    nota,
  };
}

/** La position tirée de la liste, si les dates de l'article lu la confirment ; sinon, rien de sûr. */
function placer(
  version: VersionDatee,
  position: Position,
  date: Jour,
): Position {
  const relue = versionPour([version], date)?.position;
  return relue === position ? position : "sans-date";
}

/** Un article que seul le Journal officiel a. */
function articlePublie(
  article: Objet,
  texte: { titre?: string; publication: Jour | null },
  date: Jour,
): Trouvee {
  const id = identifiantRendu(article.id);
  return {
    fiche: {
      lien: LIENS.articlePublie(id),
      reference: referenceDArticle(mot(article.num, 40), texte.titre),
      base: "JORF",
      cid: identifiantRendu(article.cid),
      version: id,
      // L'état n'est pas repris : l'API écrit `VIGUEUR` sur tout article du Journal officiel, qu'elle ne
      // suit pourtant pas (relevé sur une réponse de production).
      ...(texte.publication ? { publication: texte.publication } : {}),
      ...verdictPublie(texte.publication),
      dateDemandee: date,
      luLe: jourDeParis(),
    },
    texte:
      texteLisible(article.texteHtml) ||
      texteLisible(article.content) ||
      texteLisible(article.texte),
    nota: texteLisible(article.notaHtml) || texteLisible(article.nota),
  };
}

/** Un article par l'identifiant d'une version, qui doit exister : l'API vient de le nommer. */
async function lireVersion(appel: Appel, id: string): Promise<Objet> {
  const { article } = await lireArticle(appel, id);
  if (!estObjet(article) || article.id !== id) throw inattendue();
  return article;
}

async function articleParIdentifiant(
  appel: Appel,
  id: string,
  date: Jour,
): Promise<Resolution> {
  const reponse = await lireArticle(appel, id);
  if (reponse.article !== null && !estObjet(reponse.article))
    throw inattendue();
  const lu = reponse.article;
  if (lu && lu.id !== id && lu.cid !== id) throw inattendue();
  if (lu && estDeLegi(lu)) {
    const versions = liste(lu.articleVersions)
      .filter((version) => typeof version.id === "string")
      .map((version) => versionDatee(identifiantRendu(version.id), version));
    const choix = versionPour(
      versions.length > 0
        ? versions
        : [versionDatee(identifiantRendu(lu.id), lu)],
      date,
    );
    if (!choix) throw inattendue();
    const { version, position } = choix;
    if (version.id === lu.id) return articleConsolide(lu, position, date);
    return {
      ...articleConsolide(await lireVersion(appel, version.id), position, date),
      autreVersion: periode(dates(versionDatee(id, lu))),
    };
  }
  // L'identifiant est peut-être celui, commun, de toutes les versions. LEGI d'abord : un article de loi
  // consolidée porte l'identifiant de sa publication, et l'API rend alors les deux.
  const cid = lu ? identifiantRendu(lu.cid) : id;
  const rendues = listeAttendue(
    (await lireVersionsDUnArticle(appel, cid)).listArticle,
  );
  if (rendues.some((article) => article.cid !== cid)) throw inattendue();
  const consolidees = rendues.filter(estDeLegi).map((article) => ({
    ...versionDatee(identifiantRendu(article.id), article),
    article,
  }));
  const choix = versionPour(consolidees, date);
  if (choix)
    return articleConsolide(choix.version.article, choix.position, date);
  const publie = lu ?? rendues[0];
  if (!publie) return { absente: "introuvable" };
  // Une autre base (une convention collective, une circulaire) n'est pas le Journal officiel.
  if (!estDuJorf(publie)) throw inattendue();
  const texte = texteDeLArticle(publie);
  const trouvee = articlePublie(publie, texte, date);
  // Les articles d'une loi consolidée ont d'ordinaire dans LEGI un CID à eux : l'article publié n'y mène
  // pas, et n'est « non consolidé » que si son texte l'est.
  const journal = texte.cid
    ? await publieAuJournalOfficiel(appel, texte.cid)
    : null;
  if (journal?.lu.hasLoda === false) return trouvee;
  return aVerifier(
    trouvee,
    journal?.lu.hasLoda === true
      ? "article tel que publié au Journal officiel ; Légifrance suit ce texte dans une version consolidée, à demander par la nature et le numéro du texte"
      : "article tel que publié au Journal officiel ; Légifrance ne dit pas si elle consolide son texte",
  );
}

/** Des versions d'un article, et ce qui fait douter que ce soit celui qu'on demande. */
type Candidates = { versions: VersionDatee[]; doute?: string };

/** Les versions d'articles de ces résultats de recherche qui portent ce numéro. */
function versionsDuNumero(
  resultats: readonly Objet[],
  numero: string,
): Candidates {
  const extraits = resultats
    .flatMap(({ sections }) => liste(sections))
    .flatMap(({ extracts }) => liste(extracts))
    .filter(({ type }) => type === "articles");
  const { retenus, doute } = articlesDeCeNumero(extraits, numero);
  const parId = new Map<string, VersionDatee>();
  for (const extrait of retenus) {
    const id = identifiantRendu(extrait.id);
    parId.set(id, versionDatee(id, { ...extrait, etat: extrait.legalStatus }));
  }
  return { versions: [...parId.values()], ...(doute ? { doute } : {}) };
}

/** Ce qui a été trouvé, dit « à vérifier » pour cette raison, quoi que disent ses dates. */
function aVerifier(trouvee: Trouvee, detail: string): Trouvee {
  return {
    ...trouvee,
    fiche: { ...trouvee.fiche, resultat: "a-verifier", detail },
  };
}

/** Lit la version de ces candidates qui vaut à la date. Null sans candidate. */
async function versionALaDate(
  appel: Appel,
  { versions, doute }: Candidates,
  date: Jour,
): Promise<Trouvee | null> {
  const choix = versionPour(versions, date);
  if (!choix) return null;
  const lu = await lireVersion(appel, choix.version.id);
  const trouvee = articleConsolide(lu, choix.position, date);
  if (doute) return aVerifier(trouvee, doute);
  // Un texte et son annexe, ou un code recodifié, donnent un même numéro à deux articles. L'API rend avec
  // un article toutes ses versions : une candidate qui n'y est pas est celle d'un autre.
  const siennes = new Set([
    lu.id,
    ...liste(lu.articleVersions).map((v) => v.id),
  ]);
  return versions.every(({ id }) => siennes.has(id))
    ? trouvee
    : aVerifier(
        trouvee,
        "un autre article de ce texte porte ou a porté ce numéro",
      );
}

/**
 * Les résultats d'une recherche de toutes les versions d'un article. Une recherche coupée est refusée :
 * il y manquerait peut-être la version qui vaut. `totalArticleResultNumber` compte les articles quand un
 * seul texte répond ; quand plusieurs répondent, l'API n'en rend que trois par texte et marque les autres.
 */
async function chercherLesVersions(
  appel: Appel,
  recherche: Parameters<typeof chercher>[1],
): Promise<Objet[]> {
  const reponse = await chercher(appel, recherche);
  const resultats = listeAttendue(reponse.results);
  const rendus = resultats
    .flatMap(({ sections }) => liste(sections))
    .flatMap(({ extracts }) => liste(extracts)).length;
  if (
    Number(reponse.totalArticleResultNumber) > rendus ||
    (reponse.typePagination !== "ARTICLE" &&
      resultats.some(({ moreArticle }) => moreArticle === true))
  )
    throw new RefusLegifrance(
      "reponse-inattendue",
      "Légifrance n'a pas rendu toutes les versions de cet article : le vérifier sur le site.",
    );
  return resultats;
}

async function articleDeCode(
  appel: Appel,
  code: Code,
  numero: string,
  date: Jour,
): Promise<Resolution> {
  const resultats = await chercherLesVersions(appel, {
    fonds: "CODE_ETAT",
    criteres: [
      {
        champ: "NUM_ARTICLE",
        mode: "EXACTE",
        valeurs: ecrituresDuNumero(numero),
      },
    ],
    filtres: [{ facette: "TEXT_NOM_CODE", valeurs: [code.titre] }],
    parPage: VERSIONS_PAR_PAGE,
    parArticle: true,
  });
  const duCode = resultats.filter(({ titles }) =>
    liste(titles).some(({ cid }) => cid === code.cid),
  );
  return (
    (await versionALaDate(appel, versionsDuNumero(duCode, numero), date)) ?? {
      absente: "introuvable",
    }
  );
}

// --- Les textes qui ne sont pas des codes -------------------------------------------------------------

/** Un texte tel qu'une recherche le nomme. */
type TexteNomme = VersionDatee & {
  cid: string;
  titre: string;
  publication: Jour | null;
};

/** Si ce résultat de recherche est de la nature et du numéro demandés. */
function estLeTexte(
  resultat: Objet,
  titre: string,
  { nature, numero }: Extract<TexteDemande, { par: "numero" }>,
): boolean {
  const natures: readonly unknown[] = NATURES[nature].api;
  if (!natures.includes(resultat.nature)) return false;
  // Certaines réponses ne rendent pas le numéro à part : c'est alors le premier du titre. Les suivants
  // sont ceux des textes qu'il modifie ou applique.
  const num =
    typeof resultat.num === "string" && resultat.num.trim()
      ? resultat.num.trim()
      : /n ?[°º] ?(\d[\d-]*)/i.exec(titre)?.[1];
  return num === numero;
}

/** Les textes de ces résultats, hors titres de sections, qui répondent à la demande. */
function textesNommes(
  resultats: readonly Objet[],
  demande: Extract<TexteDemande, { par: "numero" }>,
): { texte: TexteNomme; resultat: Objet }[] {
  const trouves: { texte: TexteNomme; resultat: Objet }[] = [];
  for (const resultat of resultats) {
    const titres = liste(resultat.titles);
    // Une recherche dans les textes consolidés y mêle les sections : seul un texte y a sa nature.
    const textes = titres.filter(({ nature }) => typeof nature === "string");
    for (const brut of textes.length > 0 ? textes : titres.slice(0, 1)) {
      const titre = mot(brut.title);
      if (!titre || !estLeTexte(resultat, titre, demande)) continue;
      trouves.push({
        resultat,
        texte: {
          ...versionDatee(identifiantRendu(brut.id), {
            etat: brut.legalStatus,
            dateDebut: brut.startDate,
            dateFin: brut.endDate,
          }),
          cid: identifiantRendu(brut.cid),
          titre,
          publication: dateLue(resultat.datePublication).jour,
        },
      });
    }
  }
  return trouves;
}

const MOIS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

/** La première date d'un titre (« Loi n° 78-17 du 6 janvier 1978 relative… »), ou null. */
export function dateDuTitre(titre: string): Jour | null {
  const lu = new RegExp(
    `(?<!\\d)(\\d{1,2})(?:er)? (${MOIS.join("|")}) (\\d{4})(?!\\d)`,
    "i",
  ).exec(titre);
  if (!lu) return null;
  const mois = MOIS.indexOf((lu[2] ?? "").toLowerCase()) + 1;
  const jour = `${lu[3]}-${String(mois).padStart(2, "0")}-${(lu[1] ?? "").padStart(2, "0")}`;
  return jourReel(jour) ? jour : null;
}

/** Si la date dite par le modèle contredit celle du titre rendu. */
function dateContredite(titre: string, date: Jour | undefined): boolean {
  const lue = dateDuTitre(titre);
  return date !== undefined && lue !== null && lue !== date;
}

/**
 * Parmi des textes du même numéro, ceux du seul texte demandé, ou null si plusieurs textes restent
 * possibles. La date du titre départage ; elle n'est jamais envoyée.
 */
function unSeulTexte<T extends { texte: TexteNomme }>(
  trouves: readonly T[],
  date: Jour | undefined,
): readonly T[] | null {
  const seul = (parmi: readonly T[]) =>
    new Set(parmi.map(({ texte }) => texte.cid)).size === 1;
  if (trouves.length === 0 || seul(trouves)) return trouves;
  const dates = date
    ? trouves.filter(({ texte }) => dateDuTitre(texte.titre) === date)
    : [];
  return seul(dates) ? dates : null;
}

type RechercheDeTexte = Extract<TexteDemande, { par: "numero" }>;

/** Cherche un texte par sa nature et son numéro, avec un article au besoin. */
async function chercherLeTexte(
  appel: Appel,
  fonds: "LODA_ETAT" | "JORF",
  demande: RechercheDeTexte,
  article?: string,
) {
  const natures = NATURES[demande.nature].api;
  const filtre: Filtre =
    fonds === "JORF"
      ? { facette: "NATURE", valeurs: natures }
      : { facette: "TEXT_NATURE", valeurs: natures.slice(0, 1) };
  const resultats = await chercherLesVersions(appel, {
    fonds,
    criteres: [
      { champ: "NUM", mode: "EXACTE", valeurs: [demande.numero] },
      ...(article === undefined
        ? []
        : [
            {
              champ: "NUM_ARTICLE" as const,
              mode: "EXACTE" as const,
              valeurs: ecrituresDuNumero(article),
            },
          ]),
    ],
    filtres: [filtre],
    parPage: VERSIONS_PAR_PAGE,
    parArticle: article !== undefined,
  });
  return textesNommes(resultats, demande);
}

/** Un texte que l'API n'a qu'au Journal officiel, tel qu'une recherche ou sa consultation le nomme. */
function textePublie(
  texte: Pick<TexteNomme, "id" | "cid" | "titre" | "publication">,
  date: Jour,
): Trouvee {
  return {
    fiche: {
      lien: LIENS.textePublie(texte.cid),
      reference: texte.titre,
      base: "JORF",
      cid: texte.cid,
      version: texte.id,
      ...(texte.publication ? { publication: texte.publication } : {}),
      ...verdictPublie(texte.publication),
      dateDemandee: date,
      luLe: jourDeParis(),
    },
  };
}

function texteConsolide(
  version: VersionDatee,
  texte: { cid: string; titre: string },
  resultat: Verdict,
  date: Jour,
): Trouvee {
  return {
    fiche: {
      lien: LIENS.texte(version.id),
      reference: texte.titre,
      base: "LEGI",
      cid: texte.cid,
      version: version.id,
      ...dates(version),
      ...(version.etat ? { etat: version.etat } : {}),
      ...resultat,
      dateDemandee: date,
      luLe: jourDeParis(),
    },
  };
}

/**
 * Un texte entier, avec la marque du nota que sa consultation rend (#1790) : comme celui d'un article, il
 * peut limiter une vigueur que l'état ne limite pas. La recherche n'en rend pas ({@link consulter}).
 * À CONFRONTER AU BAC D'ESSAI : le Swagger dit `nota`, vide dans toutes les réponses enregistrées.
 */
function avecSonNota(trouvee: Trouvee, lu: Objet): Trouvee {
  if (!texteLisible(lu.nota)) return trouvee;
  return { ...trouvee, fiche: { ...trouvee.fiche, nota: true } };
}

/** Ce qui a été trouvé, dit « à vérifier » quand la date indiquée n'est pas celle du titre du texte. */
function dateComparee(
  trouvee: Trouvee,
  titre: string,
  date: Jour | undefined,
): Trouvee {
  return dateContredite(titre, date)
    ? aVerifier(trouvee, "la date indiquée n'est pas celle du titre trouvé")
    : trouvee;
}

/** Au-delà, les textes suivants du même appel ne sont plus consultés : chaque panne peut durer 12 s. */
const CONSULTATIONS_EN_PANNE_MAX = 2;

/**
 * Un texte que la recherche dit en vigueur, avec ce que sa consultation ajoute (#1794) : son nota. Sans
 * elle, « en vigueur » se lisait « sans nota ». Si elle donne un autre état, ou un état qui annonce une fin
 * (vigueur avec terme), c'est elle qui est rendue. Sinon la fiche reste celle de la recherche, dont les
 * dates sont celles du texte entier : la fin d'une version « Vigueur », qu'un article modifié plus tard
 * suffit à donner, n'y est pas dite.
 *
 * UNE CONSULTATION QUI ÉCHOUE laisse le nota inconnu : « à vérifier », sans perdre ce que la recherche a dit
 * et sans compter dans les deux pannes de suite qui arrêtent l'appel. Un quota, le plafond, un accès refusé
 * ou un Stop valent pour l'appel entier, comme pour toute requête.
 *
 * L'identifiant envoyé est celui que la recherche vient de rendre (`LEGITEXT…`), comme dans les
 * consultations enregistrées ; aucune ne montre le CID d'une loi (`JORFTEXT…`), ni une date à venir. Les
 * deux sont À CONFRONTER AU BAC D'ESSAI.
 */
async function consulter(
  appel: Appel,
  cherche: Trouvee,
  date: Jour,
): Promise<Trouvee> {
  const { version, cid } = cherche.fiche;
  if (appel.consultationsEnPanne < CONSULTATIONS_EN_PANNE_MAX)
    try {
      const lu = await lireTexteConsolide(appel, sansDate(version), date);
      if (lu?.cid === cid) {
        const consulte = texteConsulte(lu, date);
        const { resultat, detail } = consulte.fiche;
        return resultat === "en-vigueur" && !detail
          ? avecSonNota(cherche, lu)
          : consulte;
      }
    } catch (error) {
      if (!(error instanceof RefusLegifrance)) throw error;
      if (appel.arret?.aborted) throw error;
      if (!PROPRES_A_UNE_REFERENCE.has(error.code)) throw error;
      if (error.passager) appel.consultationsEnPanne += 1;
    }
  return aVerifier(cherche, "en vigueur, mais son nota n'a pas pu être lu");
}

async function texteParNumero(
  appel: Appel,
  demande: RechercheDeTexte,
  date: Jour,
): Promise<Resolution> {
  const consolides = unSeulTexte(
    await chercherLeTexte(appel, "LODA_ETAT", demande),
    demande.date,
  );
  if (consolides === null) return { absente: "ambigue" };
  const choix = versionPour(
    consolides.map(({ texte }) => texte),
    date,
  );
  if (choix) {
    const { version, position } = choix;
    const cherche = dateComparee(
      texteConsolide(version, version, verdict(version, position), date),
      version.titre,
      demande.date,
    );
    return cherche.fiche.resultat === "en-vigueur"
      ? consulter(appel, cherche, date)
      : cherche;
  }
  const publies = unSeulTexte(
    await chercherLeTexte(appel, "JORF", demande),
    demande.date,
  );
  if (publies === null) return { absente: "ambigue" };
  const publie = publies[0]?.texte;
  if (!publie) return { absente: "introuvable" };
  const trouvee = textePublie(publie, date);
  const journal = await publieAuJournalOfficiel(appel, publie.cid);
  return dateComparee(
    journal
      ? consolideAussi(avecSonNota(trouvee, journal.lu), journal.lu)
      : aVerifier(trouvee, "Légifrance ne dit pas si elle consolide ce texte"),
    publie.titre,
    demande.date,
  );
}

/** Si l'API a bien rendu le texte demandé, et pas un autre. */
function verifierLeTexte(lu: Objet, id: string): void {
  if (![lu.id, lu.cid].some((r) => typeof r === "string" && sansDate(r) === id))
    throw inattendue();
}

/** Le texte consolidé qui vaut à cette date, par son identifiant. */
async function texteConsolideDe(
  appel: Appel,
  id: string,
  date: Jour,
): Promise<Objet | null> {
  const lu = await lireTexteConsolide(appel, id, date);
  if (lu) verifierLeTexte(lu, id);
  return lu;
}

/** Le texte lu entier, au Journal officiel, par son identifiant. */
async function publieAuJournalOfficiel(
  appel: Appel,
  id: string,
): Promise<{
  lu: Objet;
  texte: Pick<TexteNomme, "id" | "cid" | "titre" | "publication">;
} | null> {
  const lu = await lireTexteDuJournalOfficiel(appel, id);
  if (!lu) return null;
  verifierLeTexte(lu, id);
  const titre = mot(lu.title);
  if (!titre) throw inattendue();
  return {
    lu,
    texte: {
      id: identifiantRendu(lu.id),
      cid: identifiantRendu(lu.cid),
      titre,
      publication: dateLue(lu.dateParution).jour,
    },
  };
}

/**
 * L'API dit d'un texte du Journal officiel si LEGI le consolide aussi (`hasLoda`). Son état y est alors
 * suivi : ce qu'on n'a trouvé qu'au Journal officiel n'est pas « non consolidé », il n'a pas de version à
 * cette date, parce qu'il a été abrogé, ou renuméroté, ou qu'il n'existait pas encore.
 */
function consolideAussi(trouvee: Trouvee, publie: Objet): Trouvee {
  if (publie.hasLoda === false) return trouvee;
  return aVerifier(
    trouvee,
    publie.hasLoda === true
      ? "texte consolidé, mais sans version à cette date"
      : "Légifrance ne dit pas si elle consolide ce texte",
  );
}

/**
 * L'état d'un texte entier lu à une date. L'API y écrit son libellé (`jurisState`), pas son code, et
 * donne au texte abrogé une dernière version qui commence à son abrogation et ne finit pas : ses dates
 * couvrent toute date suivante, et la table la dirait « en vigueur ». La date de l'abrogation est dans
 * `jurisDate` ; sans elle, ou pour un texte « modifié » sans fin (le décret n° 2005-1309, abrogé, est
 * rendu ainsi), l'API se contredit et le résultat est « à vérifier ».
 */
function verdictDuTexte(version: VersionDatee, lu: Objet, date: Jour): Verdict {
  if (version.etat === "ABROGE" && version.fin.jour === null) {
    const abroge = dateLue(lu.jurisDate).jour;
    if (abroge && abroge <= date)
      return {
        resultat: "pas-en-vigueur",
        detail: abrogeLe(abroge),
      };
  }
  const position = versionPour([version], date)?.position ?? "sans-date";
  return verdict(version, position);
}

function texteDatee(lu: Objet): VersionDatee {
  return {
    ...versionDatee(identifiantRendu(lu.id), {
      dateDebut: lu.dateDebutVersion,
      dateFin: lu.dateFinVersion,
    }),
    etat: etatDuLibelle(lu.jurisState),
  };
}

/** Un texte consolidé tel que sa consultation à une date le rend. */
function texteConsulte(lu: Objet, date: Jour): Trouvee {
  const titre = mot(lu.title);
  if (!titre) throw inattendue();
  const version = texteDatee(lu);
  return avecSonNota(
    texteConsolide(
      version,
      { cid: identifiantRendu(lu.cid), titre },
      verdictDuTexte(version, lu, date),
      date,
    ),
    lu,
  );
}

async function texteParIdentifiant(
  appel: Appel,
  id: string,
  date: Jour,
): Promise<Resolution> {
  const codes = await listeDesCodes(appel);
  const code = codes.codes.find((c) => c.cid === id || c.id === id);
  if (code) return leCode(code, codes.lueLe, date);
  const lu = await texteConsolideDe(appel, id, date);
  if (lu) return texteConsulte(lu, date);
  const publie = await publieAuJournalOfficiel(appel, id);
  if (!publie) return absentALaDate(appel, id, date);
  return consolideAussi(
    avecSonNota(textePublie(publie.texte, date), publie.lu),
    publie.lu,
  );
}

/**
 * Un code entier, d'après la liste des codes, qui n'en rend pas le nota. Il n'est pas consulté : une table
 * des matières dépasse la borne d'une réponse (19 Mo pour le code du travail, relevé par un tiers). Le
 * résultat le dit (#1794).
 */
function leCode(code: Code, lueLe: Jour, date: Jour): Trouvee {
  const position = versionPour([code], date)?.position ?? "sans-date";
  const trouvee = texteConsolide(code, code, verdict(code, position), date);
  return {
    fiche: { ...trouvee.fiche, lien: LIENS.code(code.id), luLe: lueLe },
    notaNonLu: true,
  };
}

/** Tous les articles d'un texte entier, dans ses sections comme hors d'elles. */
function* articlesDuTexte(noeud: Objet, profondeur = 0): Generator<Objet> {
  yield* liste(noeud.articles);
  if (profondeur < 20)
    for (const section of liste(noeud.sections))
      yield* articlesDuTexte(section, profondeur + 1);
}

/** Les articles d'un texte entier qui portent ce numéro. */
function articlesDuNumero(lu: Objet, numero: string) {
  return articlesDeCeNumero([...articlesDuTexte(lu)], numero);
}

/**
 * Un texte, ou un article d'un texte, que la lecture à la date n'a pas trouvé. L'API répond la même chose
 * d'un identifiant inventé et d'un texte qui n'existait pas encore ce jour-là : pour une autre date
 * qu'aujourd'hui, la version d'aujourd'hui les départage.
 */
async function absentALaDate(
  appel: Appel,
  id: string,
  date: Jour,
  numero?: string,
): Promise<Resolution> {
  const aujourdHui = jourDeParis();
  if (date === aujourdHui) return { absente: "introuvable" };
  const actuel = await texteConsolideDe(appel, id, aujourdHui);
  return actuel &&
    (numero === undefined ||
      articlesDuNumero(actuel, numero).retenus.length > 0)
    ? { absente: "sans-version" }
    : { absente: "introuvable" };
}

/** L'article d'un texte tel que le Journal officiel l'a publié, ou null s'il n'y est pas. */
async function articleDuJournalOfficiel(
  appel: Appel,
  textCid: string,
  numero: string,
  date: Jour,
): Promise<Resolution | null> {
  const publie = await publieAuJournalOfficiel(appel, textCid);
  if (!publie) return null;
  const { retenus, doute } = articlesDuNumero(publie.lu, numero);
  // Une loi et ses annexes peuvent numéroter deux articles pareil : aucun des deux n'est « le » demandé.
  const [article, ...autres] = retenus;
  if (!article) return null;
  if (autres.length > 0) return { absente: "ambigue" };
  const trouvee = articlePublie(article, publie.texte, date);
  return consolideAussi(doute ? aVerifier(trouvee, doute) : trouvee, publie.lu);
}

async function articleDeTexte(
  appel: Appel,
  texte: TexteDemande,
  numero: string,
  date: Jour,
): Promise<Resolution> {
  if (texte.par === "numero") {
    const trouves = unSeulTexte(
      await chercherLeTexte(appel, "LODA_ETAT", texte, numero),
      texte.date,
    );
    if (trouves === null) return { absente: "ambigue" };
    const [premier] = trouves;
    const version = await versionALaDate(
      appel,
      versionsDuNumero(
        trouves.map(({ resultat }) => resultat),
        numero,
      ),
      date,
    );
    if (version && premier)
      return dateComparee(version, premier.texte.titre, texte.date);
    const publies = unSeulTexte(
      await chercherLeTexte(appel, "JORF", texte),
      texte.date,
    );
    if (publies === null) return { absente: "ambigue" };
    const publie = publies[0]?.texte;
    const article =
      publie &&
      (await articleDuJournalOfficiel(appel, publie.cid, numero, date));
    if (!publie || !article) return { absente: "introuvable" };
    return "absente" in article
      ? article
      : dateComparee(article, publie.titre, texte.date);
  }
  const codes = await listeDesCodes(appel);
  const code = codes.codes.find((c) => c.cid === texte.id || c.id === texte.id);
  if (code) return articleDeCode(appel, code, numero, date);
  const lu = await texteConsolideDe(appel, texte.id, date);
  const { retenus = [], ...reste } = lu ? articlesDuNumero(lu, numero) : {};
  const versions = retenus.map((article) =>
    versionDatee(identifiantRendu(article.id), article),
  );
  return (
    (await versionALaDate(appel, { versions, ...reste }, date)) ??
    (await articleDuJournalOfficiel(
      appel,
      sansDate(lu ? identifiantRendu(lu.cid) : texte.id),
      numero,
      date,
    )) ??
    absentALaDate(appel, texte.id, date, numero)
  );
}

async function resoudre(appel: Appel, demande: Demande): Promise<Resolution> {
  const resolution = await resoudreLaCible(appel, demande);
  // « L2121-7 I » : le motif l'admet, car « L80 I » du livre des procédures fiscales existe.
  return "absente" in resolution &&
    resolution.absente === "introuvable" &&
    !resolution.detail &&
    "numero" in demande.cible &&
    / [IVX]+$/.test(demande.cible.numero)
    ? {
        absente: "introuvable",
        detail:
          "si la fin du numéro est un paragraphe, redemander l'article sans elle",
      }
    : resolution;
}

async function resoudreLaCible(
  appel: Appel,
  { cible, date }: Demande,
): Promise<Resolution> {
  switch (cible.genre) {
    case "article":
      return articleParIdentifiant(appel, cible.id, date);
    case "article-de-texte":
      return articleDeTexte(appel, cible.texte, cible.numero, date);
    case "texte":
      return cible.texte.par === "numero"
        ? texteParNumero(appel, cible.texte, date)
        : texteParIdentifiant(appel, cible.texte.id, date);
    case "code":
    case "article-de-code": {
      const codes = await listeDesCodes(appel);
      const nomme = codeNomme(codes, cible.code, date);
      if ("absente" in nomme) return nomme;
      const { code, homonymes } = nomme;
      if (cible.genre === "code") return leCode(code, codes.lueLe, date);
      const article = await articleDeCode(appel, code, cible.numero, date);
      return "absente" in article && homonymes.length > 0
        ? {
            absente: "introuvable",
            detail: `cherché dans ${entreGuillemets([code])}, qui répond à ce nom à cette date ; Légifrance a aussi ${entreGuillemets(homonymes)}`,
          }
        : article;
    }
  }
}

/** Si cette demande lit la liste des codes. */
function litLesCodes({ cible }: Demande): boolean {
  return (
    cible.genre === "code" ||
    cible.genre === "article-de-code" ||
    ((cible.genre === "texte" || cible.genre === "article-de-texte") &&
      cible.texte.par === "identifiant")
  );
}

/** Le plus que ces demandes peuvent coûter. */
function coutMaximal(demandes: readonly Demande[]): number {
  const codes =
    demandes.some(litLesCodes) && !listeAJour(Date.now()) ? PAGES_DE_CODES : 0;
  return demandes.length * REQUETES_PAR_REFERENCE + codes;
}

// --- Ce que lit le modèle ------------------------------------------------------------------------------

/**
 * La référence demandée, en clair. Le nom d'un code n'y vient que de la liste de Légifrance : tel que le
 * modèle l'a écrit, ce serait un texte libre, que le registre garderait.
 */
function demandeEnClair({ cible }: Demande): string {
  const texte = (t: TexteDemande) =>
    t.par === "identifiant"
      ? t.id
      : `${NATURES[t.nature].mot} n° ${t.numero}${t.date ? ` du ${enFrancais(t.date)}` : ""}`;
  const code = (nom: string) => {
    for (const liste of codesGardes.values()) {
      const [connu] = codesNommes(liste, nom);
      if (connu)
        return plie(connu.titre) === plie(nom)
          ? connu.titre
          : sansPrecision(connu.titre);
    }
    return undefined;
  };
  switch (cible.genre) {
    case "article":
      return `article ${cible.id}`;
    case "article-de-code":
      return (
        referenceDArticle(cible.numero, code(cible.code)) +
        (code(cible.code) ? "" : " d'un code non reconnu")
      );
    case "article-de-texte":
      return cible.texte.par === "identifiant"
        ? `article ${cible.numero} de ${cible.texte.id}`
        : referenceDArticle(cible.numero, texte(cible.texte));
    case "code":
      return code(cible.code) ?? "code non reconnu";
    case "texte":
      return texte(cible.texte);
  }
}

const RESULTATS: Record<TexteLu["resultat"], string> = {
  "en-vigueur": "en vigueur",
  "pas-en-vigueur": "pas en vigueur",
  "a-verifier": "à vérifier",
  "non-consolide": "non consolidé",
};

function resultatEnClair({ resultat, detail }: Omit<TexteLu, "lecture">) {
  return detail ? `${RESULTATS[resultat]} (${detail})` : RESULTATS[resultat];
}

function versionEnClair(fiche: Omit<TexteLu, "lecture">): string {
  const quand = fiche.publication
    ? `publiée le ${enFrancais(fiche.publication)}`
    : periode(fiche);
  const etat =
    fiche.base === "LEGI" ? `, état : ${etatEnClair(fiche.etat ?? null)}` : "";
  return `Base ${fiche.base}, CID ${fiche.cid}, version ${fiche.version}, ${quand}${etat}.`;
}

/**
 * Ce que `check_references` dit d'un nota. Celui d'un article se lit par `get_article` ; celui d'un texte
 * entier, qu'aucun outil ne rend, se lit sur le site.
 */
function notaEnClair({ cible }: Demande): string {
  return cible.genre === "texte"
    ? " Légifrance attache un nota à ce texte, qui peut en limiter la vigueur : le lire sur le site, par le lien, avant de garder la référence."
    : " Légifrance y attache un nota, qui peut en limiter la vigueur : lire l'article avant de garder la référence.";
}

/**
 * Ce que `check_references` dit d'un code, sur sa ligne : écrit une seule fois en fin de résultat, un modèle
 * a encore rendu le code « sans nota signalé » (essai du 21 décembre 2026, #1794).
 */
const NOTA_NON_LU =
  " Cet outil ne lit pas le nota d'un code : celui-ci peut en avoir un.";

function absenceEnClair(absence: Absente): string {
  switch (absence.absente) {
    case "introuvable":
      return absence.detail ? `introuvable (${absence.detail})` : "introuvable";
    case "ambigue":
      return "à vérifier (plusieurs textes ou articles répondent à cette référence : préciser sa date, ou son identifiant)";
    case "sans-version":
      return "à vérifier (cette référence existe, mais Légifrance n'en a pas de version à cette date)";
    case "code-inconnu":
      return "introuvable (aucun code de ce nom sur Légifrance : donner son titre complet, sans abréviation)";
    case "code-ambigu":
      return `à vérifier (${absence.detail})`;
  }
}

function echec(
  refus: RefusLegifrance,
  identifiers?: McpCallResult["identifiers"],
): McpCallResult {
  return {
    text: refus.message,
    isError: true,
    truncated: false,
    ...(refus.passager
      ? { transient: true as const }
      : { definitive: true as const }),
    identifiers: { ...identifiers, refus: refus.code },
  };
}

/** Un résultat dont la dernière ligne est la partie structurée, jamais coupée, et qui dit la coupe du texte. */
function rendu(
  corps: string,
  textes: readonly TexteLu[],
  identifiers: McpCallResult["identifiers"],
): McpCallResult {
  const finir = (textesRendus: readonly TexteLu[]) => {
    const structuree = ligneDesTextesLus(textesRendus);
    return structuree ? `\n\n${structuree}` : "";
  };
  const entier = finir(textes);
  const tronque = corps.length > MAX_RESULT_CHARS - entier.length;
  const fin = tronque
    ? finir(
        textes.map((texte) =>
          texte.lecture === "lu" ? { ...texte, coupe: true as const } : texte,
        ),
      )
    : entier;
  const place = MAX_RESULT_CHARS - fin.length;
  return {
    text: `${tronque ? `${cutAtCodeUnits(corps, place - COUPE.length - 1)}\n${COUPE}` : corps}${fin}`,
    isError: false,
    truncated: tronque,
    ...(identifiers ? { identifiers } : {}),
  };
}

/**
 * Ouvre un appel pour ces références. Un refus, du plafond à la panne, garde au registre ce qui était
 * demandé.
 */
async function executer(
  demandes: readonly Demande[],
  arret: AbortSignal | undefined,
  travail: (appel: Appel) => Promise<McpCallResult>,
): Promise<McpCallResult> {
  try {
    return await ouvrirAppel(coutMaximal(demandes), arret, travail);
  } catch (error) {
    if (!(error instanceof RefusLegifrance)) throw error;
    return echec(error, { references: demandes.map(demandeEnClair) });
  }
}

async function executerLecture(
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const demande = lireDemande(args, jourDeParis());
  if (demande.cible.genre === "code" || demande.cible.genre === "texte")
    throw new RefusLegifrance(
      "forme",
      "Un texte se lit article par article : donner le numéro d'article. Rien n'est parti vers Légifrance.",
    );
  return executer([demande], arret, async (appel) => {
    const resolution = await resoudre(appel, demande);
    if ("absente" in resolution) {
      // Un code hors de la liste est une valeur refusée, pas une réponse de Légifrance.
      if (resolution.absente === "code-inconnu")
        throw new RefusLegifrance("code-inconnu");
      const reference = demandeEnClair(demande);
      return rendu(`${reference} : ${absenceEnClair(resolution)}.`, [], {
        references: [`${reference} (${resolution.absente})`],
      });
    }
    const { fiche, texte, nota, autreVersion } = resolution;
    return rendu(
      [
        fiche.reference,
        `Au ${enFrancais(fiche.dateDemandee)} : ${resultatEnClair(fiche)}.`,
        versionEnClair(fiche),
        ...(autreVersion
          ? [
              `L'identifiant demandé est celui d'une autre version de cet article (${autreVersion}) ; celle-ci est la version à la date demandée.`,
            ]
          : []),
        `Lien permanent : <${fiche.lien}>`,
        `Lu sur Légifrance (DILA) le ${enFrancais(fiche.luLe)}.`,
        "",
        ...(nota ? ["Nota de Légifrance :", nota, ""] : []),
        "Texte de l'article :",
        texte || "(Légifrance ne donne aucun texte pour cette version.)",
      ].join("\n"),
      // Sans texte rendu, rien n'a été lu.
      [{ lecture: texte ? "lu" : "verifie", ...fiche }],
      { references: [`${fiche.reference} (${fiche.version})`] },
    );
  });
}

const NON_VERIFIEE = "(non vérifiée)";

/** Les refus qui n'emportent pas les autres références du même appel. */
const PROPRES_A_UNE_REFERENCE: ReadonlySet<CodeDeRefus> = new Set([
  "reponse-inattendue",
  "reponse-trop-longue",
  "indisponible",
  "delai",
]);

async function executerVerification(
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const { references } = args;
  if (
    !Array.isArray(references) ||
    references.length < 1 ||
    references.length > REFERENCES_MAX
  )
    throw new RefusLegifrance(
      "forme",
      `references est une liste de 1 à ${REFERENCES_MAX} références : rien n'est parti vers Légifrance.`,
    );
  const aujourdHui = jourDeParis();
  const demandes = references.map((brut, rang) => {
    try {
      return lireDemande(estObjet(brut) ? brut : {}, aujourdHui);
    } catch (error) {
      if (error instanceof RefusLegifrance)
        throw new RefusLegifrance(
          "forme",
          `Référence ${rang + 1} : ${error.message}`,
        );
      throw error;
    }
  });
  return executer(demandes, arret, async (appel) => {
    const lignes: string[] = [];
    const textes: TexteLu[] = [];
    const registre: string[] = [];
    let dernierRefus: RefusLegifrance | undefined;
    let panneAvant = false;
    for (const [rang, demande] of demandes.entries()) {
      let resolution: Resolution;
      try {
        resolution = await resoudre(appel, demande);
      } catch (error) {
        if (!(error instanceof RefusLegifrance)) throw error;
        // L'arrêt du tour (bouton Stop) ferme la lecture en cours, et se lit ici comme une panne. Ce n'en
        // est pas une : l'appel entier est un échec, que `avecArret` dit et que le registre garde (#1790).
        if (arret?.aborted) throw error;
        // Une réponse illisible, ou une panne, ne dit rien des autres références. Deux pannes de suite,
        // ou le temps écoulé, arrêtent l'appel : ce qui est vérifié est rendu, et le reste est dit non
        // vérifié. Tout autre refus vaut pour l'appel entier.
        if (!PROPRES_A_UNE_REFERENCE.has(error.code)) throw error;
        const arreter =
          error.code === "delai" || (error.passager && panneAvant);
        panneAvant = error.passager;
        dernierRefus = error;
        for (const reste of demandes.slice(
          rang,
          arreter ? undefined : rang + 1,
        )) {
          const reference = demandeEnClair(reste);
          lignes.push(
            `${lignes.length + 1}. ${reference} : non vérifiée. ${error.message}`,
          );
          registre.push(`${reference} ${NON_VERIFIEE}`);
        }
        if (arreter) break;
        continue;
      }
      panneAvant = false;
      const debut = `${rang + 1}. `;
      if ("absente" in resolution) {
        const reference = demandeEnClair(demande);
        lignes.push(`${debut}${reference} : ${absenceEnClair(resolution)}.`);
        registre.push(`${reference} (${resolution.absente})`);
        continue;
      }
      const { fiche, autreVersion, notaNonLu } = resolution;
      lignes.push(
        `${debut}${fiche.reference} : ${resultatEnClair(fiche)}, au ${enFrancais(fiche.dateDemandee)}. ${versionEnClair(fiche)}${autreVersion ? ` L'identifiant demandé est celui d'une autre version (${autreVersion}).` : ""}${fiche.nota ? notaEnClair(demande) : ""}${notaNonLu ? NOTA_NON_LU : ""} <${fiche.lien}>`,
      );
      textes.push({ lecture: "verifie", ...fiche });
      registre.push(`${fiche.reference} (${fiche.version})`);
    }
    // Aucune référence n'a pu être vérifiée : c'est un échec, pas un résultat.
    if (dernierRefus && registre.every((ligne) => ligne.endsWith(NON_VERIFIEE)))
      throw dernierRefus;
    return rendu(
      [
        ...lignes,
        "",
        `Vérifié sur Légifrance (DILA) le ${enFrancais(jourDeParis())}, sans lire le texte des articles.`,
      ].join("\n"),
      textes,
      { references: registre },
    );
  });
}

function jourDemande(valeur: unknown, champ: string): Jour | undefined {
  if (valeur === undefined) return undefined;
  if (typeof valeur !== "string" || !jourReel(valeur))
    throw new RefusLegifrance(
      "forme",
      `${champ} s'écrit AAAA-MM-JJ : rien n'est parti vers Légifrance.`,
    );
  return valeur;
}

async function executerRecherche(
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const mots = typeof args.query === "string" ? plainQuery(args.query) : "";
  if (!mots || mots.length > MOTS_MAX)
    throw new RefusLegifrance(
      "forme",
      `Une recherche tient en quelques mots de droit, ${MOTS_MAX} caractères au plus : rien n'est parti vers Légifrance.`,
    );
  const collection = args.collection ?? "codes";
  if (
    typeof collection !== "string" ||
    !Object.hasOwn(FONDS_DE_RECHERCHE, collection)
  )
    throw new RefusLegifrance(
      "forme",
      `collection vaut ${Object.keys(FONDS_DE_RECHERCHE).join(", ")} : rien n'est parti vers Légifrance.`,
    );
  const fonds =
    FONDS_DE_RECHERCHE[collection as keyof typeof FONDS_DE_RECHERCHE];
  const date = jourDemande(args.date, "date");
  const du = jourDemande(args.published_from, "published_from");
  const au = jourDemande(args.published_to, "published_to");
  if (fonds === "CODE_DATE" && (du || au))
    throw new RefusLegifrance(
      "forme",
      "Un code n'a pas de date de publication : published_from et published_to ne s'appliquent pas à codes. Rien n'est parti vers Légifrance.",
    );
  if (fonds === "JORF" && date)
    throw new RefusLegifrance(
      "forme",
      "Le Journal officiel ne suit pas les versions : date ne s'applique pas à official_journal, employer published_from et published_to. Rien n'est parti vers Légifrance.",
    );
  const aujourdHui = jourDeParis();
  const filtres: Filtre[] = [
    ...(fonds === "JORF"
      ? [
          {
            facette: "NATURE" as const,
            valeurs: NATURES_DU_JOURNAL_OFFICIEL,
          },
        ]
      : [{ facette: "DATE_VERSION" as const, jour: date ?? aujourdHui }]),
    ...(du || au
      ? [
          {
            facette: "DATE_PUBLICATION" as const,
            du: du ?? "1800-01-01",
            au: au ?? aujourdHui,
          },
        ]
      : []),
  ];
  return ouvrirAppel(1, arret, async (appel) => {
    const reponse = await chercher(appel, {
      fonds,
      criteres: [
        {
          champ: "ALL",
          mode: "TOUS_LES_MOTS_DANS_UN_CHAMP",
          valeurs: [mots],
        },
      ],
      filtres,
      parPage: RESULTATS_MAX,
      parArticle: fonds === "CODE_DATE",
    });
    const trouves = referencesTrouvees(listeAttendue(reponse.results));
    return rendu(
      trouves.length === 0
        ? "Aucun résultat sur Légifrance pour cette recherche."
        : [
            ...trouves.map((reference) => `- ${reference}`),
            "",
            "Ces références viennent d'une recherche : elles ne sont ni lues, ni vérifiées. Lire un article par get_article avant de le citer.",
          ].join("\n"),
      [],
      { resultats: String(trouves.length) },
    );
  });
}

/** Au plus dix références d'une recherche, avec leur identifiant et sans aucun extrait de texte. */
function referencesTrouvees(resultats: readonly Objet[]): string[] {
  const trouvees = new Set<string>();
  for (const resultat of resultats) {
    const titres = liste(resultat.titles);
    const texte =
      titres.find(({ nature }) => typeof nature === "string") ?? titres[0];
    const titre = mot(texte?.title);
    const articles = liste(resultat.sections)
      .flatMap(({ extracts }) => liste(extracts))
      .filter(({ type, id }) => type === "articles" && typeof id === "string");
    for (const article of articles)
      trouvees.add(
        `${referenceDArticle(mot(article.num, 40), titre)} (article_id ${identifiantRendu(article.id)})`,
      );
    if (articles.length === 0 && titre)
      trouvees.add(`${titre} (text_id ${identifiantRendu(texte?.cid)})`);
  }
  return [...trouvees].slice(0, RESULTATS_MAX);
}

// --- L'appel ---------------------------------------------------------------------------------------------

type Connection = {
  /** L'adresse de la ligne : jamais lue ({@link callTool}). */
  url: string;
  signal?: AbortSignal;
};

const OUTILS: Readonly<
  Record<
    string,
    (
      args: Record<string, unknown>,
      arret: AbortSignal | undefined,
    ) => Promise<McpCallResult>
  >
> = Object.freeze({
  [OUTILS_LEGIFRANCE.lireArticle]: executerLecture,
  [OUTILS_LEGIFRANCE.verifier]: executerVerification,
  [OUTILS_LEGIFRANCE.chercher]: executerRecherche,
});

/**
 * Un appel. `connection` ne sert qu'à l'arrêt du tour : ni l'adresse de la ligne, ni la personne, ni le
 * collègue IA n'entrent dans une requête.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const outil = Object.hasOwn(OUTILS, toolName) ? OUTILS[toolName] : undefined;
  if (!outil)
    return echec(
      new RefusLegifrance("forme", `Légifrance n'a pas d'outil de ce nom.`),
    );
  return await avecArret(connection.signal, FOURNISSEUR, true, async () => {
    try {
      return await outil(args ?? {}, connection.signal);
    } catch (error) {
      if (error instanceof RefusLegifrance) return echec(error);
      throw error;
    }
  });
}
