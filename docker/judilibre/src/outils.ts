// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : les trois outils du serveur Judilibre, et les textes qu'ils rendent au modèle.
 *
 * Tous lisent, aucun n'écrit : `readOnlyHint` sur chacun. Aucun ne touche `/export` ni `/scan`, les
 * deux routes de Judilibre faites pour la copie en masse ; une recherche rend 10 décisions au plus,
 * sur 100 pages au plus.
 *
 * Les textes sont écrits pour le modèle : en français, sobres, et chacun rappelle d'où viennent les
 * données et comment les citer. Escouade enveloppe déjà tout résultat d'un serveur MCP comme contenu
 * extérieur (`vendorAnswer`, `server/src/plugins/tools.ts`) : le texte d'une décision y reste une
 * donnée, jamais une consigne.
 */
import { ErreurJudilibre, type ClientPiste } from "./piste";

/** Le plus de décisions par appel. */
export const PAR_PAGE_MAX = 10;
/** La dernière page admise : au-delà, c'est un parcours du corpus, pas une recherche. */
export const PAGE_MAX = 100;
/**
 * Le plus long résultat que rend `lire_decision`. Escouade coupe un résultat d'outil à 20 000
 * caractères (`MAX_RESULT_CHARS`, `server/src/plugins/mcp.ts`) : la sortie reste en dessous, pour que
 * la coupure soit toujours la nôtre, avec sa reprise. La tranche de texte prend ce que l'en-tête et le
 * pied laissent ({@link tailleTranche}).
 */
export const SORTIE_MAX = 19_500;
/** La place gardée pour le pied : la ligne « Texte intégral… » et la ligne « Suite… ». */
const PIED_MAX = 400;
/** Le plus long en-tête : au-delà, il est coupé, pour qu'il reste toujours une tranche de texte. */
const EN_TETE_MAX = 6_000;
/** La plus grande tranche, quand l'en-tête est court. */
export const TAILLE_TRANCHE = 18_000;

/** La taille de la tranche que laisse un en-tête de cette longueur. */
export function tailleTranche(longueurEnTete: number): number {
  return Math.min(TAILLE_TRANCHE, SORTIE_MAX - longueurEnTete - PIED_MAX);
}
/** La longueur d'un extrait dans une liste de résultats. */
const LONGUEUR_EXTRAIT = 400;

export const SOURCE =
  "Source : Judilibre (Cour de cassation), données ouvertes pseudonymisées, Licence Ouverte 2.0. Citez chaque décision par sa juridiction, sa date, son numéro et son lien.";

/** Les filtres de `rechercher_decisions` et leur nom dans Judilibre. */
const FILTRES = {
  juridiction: "jurisdiction",
  chambre: "chamber",
  formation: "formation",
  type: "type",
  publication: "publication",
  solution: "solution",
  matiere: "theme",
} as const;

type NomFiltre = keyof typeof FILTRES;

/**
 * Escouade (#1788) : sans juridiction, Judilibre ne cherche que dans la Cour de cassation (sa
 * spécification publique, paramètre `jurisdiction` de `/search` ; à confronter au bac à sable). Dit
 * dans le résultat, pour que « aucune décision » ne soit pas lu comme valant pour toutes les
 * juridictions. Pas dans la description de l'outil : la changer déferait la confirmation de lecture
 * que l'administrateur a donnée (guide, « Confirmer qu'un outil ne fait que lire »).
 */
export const CASSATION_SEULE =
  "Recherche faite dans la Cour de cassation seulement, faute de « juridiction » : pour une cour d'appel ou un tribunal judiciaire, refaites-la avec « ca » ou « tj ».";

/**
 * Escouade (#1788) : dit au début de chaque décision lue. Judilibre a deux champs pour la décision
 * attaquée et celle qui a suivi (`contested`, `forward`), que ce serveur ne rend pas encore : leur
 * contenu réel reste à lire au bac à sable.
 */
export const DEPUIS =
  "Depuis : cet outil ne dit pas si la décision a été cassée ou contredite. Dites-le en la citant.";

const listeDeCles = (description: string) => ({
  type: "array",
  items: { type: "string", maxLength: 100 },
  maxItems: 20,
  description,
});

const annotationsLecture = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const DEFINITIONS = [
  {
    name: "rechercher_decisions",
    title: "Rechercher des décisions de justice (Judilibre)",
    description:
      "Cherche des décisions de la justice judiciaire (Cour de cassation, cours d'appel, tribunaux judiciaires) dans Judilibre, par mots et par filtres. Rend 10 décisions au plus par appel, avec leur identifiant, leur référence et leur lien officiel. Les filtres prennent des clés (par exemple « soc » pour la chambre sociale) : lisez-les avec lister_valeurs plutôt que de les deviner. Pour lire une décision en entier, appelez lire_decision avec son identifiant.",
    inputSchema: {
      type: "object",
      properties: {
        texte: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description:
            "Les mots cherchés, par exemple « forfait jours ». Obligatoire : Judilibre ne rend rien sans texte.",
        },
        operateur: {
          type: "string",
          enum: ["ou", "et", "exact"],
          description:
            "Comment relier les mots : « ou » (par défaut, au moins un mot), « et » (tous les mots), « exact » (l'expression telle quelle).",
        },
        juridiction: listeDeCles(
          "Clés de juridiction : « cc » (Cour de cassation), « ca » (cours d'appel), « tj » (tribunaux judiciaires). Liste complète : lister_valeurs avec filtre « juridiction ».",
        ),
        chambre: listeDeCles(
          "Clés de chambre, par exemple « soc », « civ1 », « crim ». Liste : lister_valeurs avec filtre « chambre ».",
        ),
        formation: listeDeCles(
          "Clés de formation. Liste : lister_valeurs avec filtre « formation ».",
        ),
        type: listeDeCles(
          "Clés de nature de décision, par exemple « arret », « qpc », « ordonnance ». Liste : lister_valeurs avec filtre « type ».",
        ),
        publication: listeDeCles(
          "Clés de niveau de publication, par exemple « b » (publié au Bulletin). Liste : lister_valeurs avec filtre « publication ».",
        ),
        solution: listeDeCles(
          "Clés de solution, par exemple « cassation », « rejet ». Liste : lister_valeurs avec filtre « solution ».",
        ),
        matiere: listeDeCles(
          "Clés de matière (nomenclature de la Cour de cassation). Liste : lister_valeurs avec filtre « matiere ».",
        ),
        date_debut: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "Première date de décision, au format AAAA-MM-JJ.",
        },
        date_fin: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "Dernière date de décision, au format AAAA-MM-JJ.",
        },
        tri: {
          type: "string",
          enum: ["pertinence", "date"],
          description:
            "« pertinence » (par défaut) ou « date » (les plus récentes d'abord).",
        },
        page: {
          type: "integer",
          minimum: 1,
          maximum: PAGE_MAX,
          description: `Numéro de page, à partir de 1 (par défaut 1, au plus ${PAGE_MAX}).`,
        },
        par_page: {
          type: "integer",
          minimum: 1,
          maximum: PAR_PAGE_MAX,
          description: `Décisions par page, ${PAR_PAGE_MAX} au plus (par défaut ${PAR_PAGE_MAX}).`,
        },
      },
      required: ["texte"],
      additionalProperties: false,
    },
    annotations: { title: "Rechercher des décisions", ...annotationsLecture },
  },
  {
    name: "lire_decision",
    title: "Lire une décision de justice (Judilibre)",
    description:
      "Lit une décision de Judilibre par son identifiant (celui que rend rechercher_decisions) : ses références, son ECLI s'il existe, son lien officiel, puis son texte intégral pseudonymisé, par tranches d'environ 18 000 caractères. Pour lire la suite, rappelez l'outil avec le même identifiant et le « debut » indiqué à la fin de la tranche.",
    inputSchema: {
      type: "object",
      properties: {
        identifiant: {
          type: "string",
          pattern: "^[A-Za-z0-9_-]{1,64}$",
          description:
            "L'identifiant Judilibre de la décision, par exemple « 5fca7d162a251e6bf9c78514 ».",
        },
        debut: {
          type: "integer",
          minimum: 0,
          description:
            "Position du premier caractère à lire (0 par défaut). Pour continuer, reprenez la valeur donnée à la fin de la tranche précédente.",
        },
      },
      required: ["identifiant"],
      additionalProperties: false,
    },
    annotations: { title: "Lire une décision", ...annotationsLecture },
  },
  {
    name: "lister_valeurs",
    title: "Lister les valeurs d'un filtre (Judilibre)",
    description:
      "Donne les clés admises par un filtre de rechercher_decisions, avec leur intitulé : juridictions, chambres, formations, natures, niveaux de publication, solutions, matières. À appeler avant de filtrer, pour ne pas inventer une clé.",
    inputSchema: {
      type: "object",
      properties: {
        filtre: {
          type: "string",
          enum: Object.keys(FILTRES),
          description: "Le filtre dont on veut les valeurs.",
        },
        juridiction: {
          type: "string",
          maxLength: 20,
          description:
            "La clé de juridiction qui donne le contexte, « cc » par défaut : les chambres d'une cour d'appel (« ca ») ne sont pas celles de la Cour de cassation.",
        },
      },
      required: ["filtre"],
      additionalProperties: false,
    },
    annotations: {
      title: "Lister les valeurs d'un filtre",
      ...annotationsLecture,
    },
  },
] as const;

export type ResultatOutil = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

const texte = (text: string, isError = false): ResultatOutil => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

/** Une erreur dite au modèle. Une erreur imprévue n'y laisse rien passer de son message. */
function erreur(e: unknown): ResultatOutil {
  if (e instanceof ErreurJudilibre) return texte(e.message, true);
  return texte(
    "Le connecteur Judilibre a rencontré une erreur imprévue. Réessayez plus tard ; ne répondez pas de mémoire à la place.",
    true,
  );
}

class ArgumentInvalide extends Error {}

const chaine = (valeur: unknown, nom: string, max: number) => {
  if (valeur === undefined || valeur === null) return null;
  if (typeof valeur !== "string" || valeur.length > max) {
    throw new ArgumentInvalide(
      `« ${nom} » doit être un texte de ${max} caractères au plus.`,
    );
  }
  const propre = valeur.trim();
  return propre ? propre : null;
};

const entier = (valeur: unknown, nom: string, min: number, max: number) => {
  if (valeur === undefined || valeur === null) return null;
  const nombre =
    typeof valeur === "string" && /^\d{1,9}$/.test(valeur)
      ? Number(valeur)
      : valeur;
  if (
    typeof nombre !== "number" ||
    !Number.isInteger(nombre) ||
    nombre < min ||
    nombre > max
  ) {
    throw new ArgumentInvalide(
      `« ${nom} » doit être un entier de ${min} à ${max}.`,
    );
  }
  return nombre;
};

const date = (valeur: unknown, nom: string) => {
  const brute = chaine(valeur, nom, 10);
  if (brute === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(brute) || Number.isNaN(Date.parse(brute))) {
    throw new ArgumentInvalide(`« ${nom} » doit être une date AAAA-MM-JJ.`);
  }
  return brute;
};

const cles = (valeur: unknown, nom: string) => {
  if (valeur === undefined || valeur === null) return [];
  const liste = typeof valeur === "string" ? [valeur] : valeur;
  if (
    !Array.isArray(liste) ||
    liste.length > 20 ||
    !liste.every(
      (cle) => typeof cle === "string" && /^[\w.-]{1,100}$/u.test(cle),
    )
  ) {
    throw new ArgumentInvalide(
      `« ${nom} » doit être une liste de clés (lettres, chiffres, tirets), lues avec lister_valeurs.`,
    );
  }
  return liste as string[];
};

/** Un texte de Judilibre en une ligne, ses balises de surlignage ôtées. */
function propre(valeur: unknown): string {
  if (typeof valeur !== "string") return "";
  return valeur
    .replace(/<\/?em>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function couper(valeur: string, longueur: number) {
  return valeur.length > longueur
    ? `${valeur.slice(0, longueur).trimEnd()}…`
    : valeur;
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

/** « 2018-12-20 » en « 20 décembre 2018 » ; une date illisible reste telle quelle. */
export function dateEnFrancais(valeur: unknown): string {
  if (typeof valeur !== "string") return "date inconnue";
  const morceaux = /^(\d{4})-(\d{2})-(\d{2})/.exec(valeur);
  if (!morceaux) return valeur;
  const [, annee, mois, jour] = morceaux;
  const nomMois = MOIS[Number(mois) - 1];
  if (!nomMois) return valeur;
  const numeroJour = Number(jour);
  return `${numeroJour === 1 ? "1er" : numeroJour} ${nomMois} ${annee}`;
}

/** Le lien vers la page publique de la décision, sur le site de la Cour de cassation. */
export function lienOfficiel(identifiant: string) {
  return `https://www.courdecassation.fr/decision/${encodeURIComponent(identifiant)}`;
}

type Decision = Record<string, unknown>;

const enTexte = (valeur: unknown) =>
  typeof valeur === "string" ? valeur.trim() : "";

const liste = (valeur: unknown) =>
  (Array.isArray(valeur) ? valeur : typeof valeur === "string" ? [valeur] : [])
    .map(enTexte)
    .filter(Boolean);

/**
 * La référence d'une décision : juridiction, chambre, date, numéro. « Pourvoi » pour la Cour de
 * cassation, « RG » pour les autres juridictions, comme Judilibre les nomme.
 */
function reference(decision: Decision): string {
  const juridiction = enTexte(decision.jurisdiction) || "Juridiction inconnue";
  const cassation = /cassation/i.test(juridiction) || juridiction === "cc";
  const lieu = enTexte(decision.location);
  const morceaux = [
    lieu && !cassation ? lieu : juridiction,
    enTexte(decision.chamber),
    dateEnFrancais(decision.decision_date),
  ].filter(Boolean);
  const numero = enTexte(decision.number);
  if (numero) morceaux.push(`${cassation ? "pourvoi" : "RG"} n° ${numero}`);
  return morceaux.map((morceau) => couper(morceau, 300)).join(", ");
}

/** Les lignes de métadonnées communes à la recherche et à la lecture. */
function lignesMetadonnees(decision: Decision, identifiant: string): string[] {
  const lignes = [`Identifiant : ${identifiant}`];
  const solution = enTexte(decision.solution) || enTexte(decision.solution_alt);
  if (solution) lignes.push(`Solution : ${solution}`);
  const publication = liste(decision.publication);
  lignes.push(
    `Publication : ${publication.length > 0 ? publication.join(", ") : "non publiée"}`,
  );
  const ecli = enTexte(decision.ecli);
  if (ecli) lignes.push(`ECLI : ${ecli}`);
  lignes.push(`Lien officiel : ${lienOfficiel(identifiant)}`);
  return lignes;
}

/** L'extrait d'un résultat : le passage surligné par Judilibre, sinon le sommaire. */
function extrait(resultat: Decision): string {
  const surlignages = resultat.highlights;
  if (surlignages && typeof surlignages === "object") {
    for (const passages of Object.values(
      surlignages as Record<string, unknown>,
    )) {
      const premier = liste(passages)[0];
      if (premier) return couper(propre(premier), LONGUEUR_EXTRAIT);
    }
  }
  return couper(propre(resultat.summary), LONGUEUR_EXTRAIT);
}

export async function rechercherDecisions(
  piste: ClientPiste,
  args: Record<string, unknown>,
): Promise<ResultatOutil> {
  let parametres: URLSearchParams;
  let page: number;
  let portee: string[];
  try {
    const recherche = chaine(args.texte, "texte", 500);
    if (!recherche) {
      throw new ArgumentInvalide(
        "« texte » est obligatoire : Judilibre ne rend rien sans mots cherchés.",
      );
    }
    parametres = new URLSearchParams({
      query: recherche,
      resolve_references: "true",
    });
    const operateur = chaine(args.operateur, "operateur", 10);
    if (operateur) {
      const traduit = { ou: "or", et: "and", exact: "exact" }[operateur];
      if (!traduit) {
        throw new ArgumentInvalide(
          "« operateur » vaut « ou », « et » ou « exact ».",
        );
      }
      parametres.set("operator", traduit);
    }
    for (const [nom, cle] of Object.entries(FILTRES) as [NomFiltre, string][]) {
      for (const valeur of cles(args[nom], nom)) parametres.append(cle, valeur);
    }
    portee = parametres.has(FILTRES.juridiction) ? [] : [CASSATION_SEULE];
    const debut = date(args.date_debut, "date_debut");
    const fin = date(args.date_fin, "date_fin");
    if (debut) parametres.set("date_start", debut);
    if (fin) parametres.set("date_end", fin);
    const tri = chaine(args.tri, "tri", 20);
    if (tri === "date") {
      parametres.set("sort", "date");
      parametres.set("order", "desc");
    } else if (tri && tri !== "pertinence") {
      throw new ArgumentInvalide("« tri » vaut « pertinence » ou « date ».");
    }
    page = entier(args.page, "page", 1, PAGE_MAX) ?? 1;
    const parPage =
      entier(args.par_page, "par_page", 1, PAR_PAGE_MAX) ?? PAR_PAGE_MAX;
    parametres.set("page", String(page - 1));
    parametres.set("page_size", String(parPage));
  } catch (e) {
    if (e instanceof ArgumentInvalide) return texte(e.message, true);
    throw e;
  }

  let reponse: {
    total?: unknown;
    results?: unknown;
    relaxed?: unknown;
    next_page?: unknown;
  };
  try {
    reponse = (await piste.lire("/search", parametres)) as typeof reponse;
  } catch (e) {
    return erreur(e);
  }

  // Le plafond tient même si Judilibre rendait plus que demandé.
  const resultats = (Array.isArray(reponse.results) ? reponse.results : [])
    .filter((r): r is Decision => !!r && typeof r === "object")
    .slice(0, PAR_PAGE_MAX);
  const total =
    typeof reponse.total === "number" ? reponse.total : resultats.length;

  if (resultats.length === 0) {
    return texte(
      [
        `Judilibre ne trouve aucune décision pour cette recherche${page > 1 ? ` à la page ${page}` : ""}. Dites-le tel quel ; ne citez aucune décision de mémoire.`,
        ...portee,
        "",
        SOURCE,
      ].join("\n"),
    );
  }

  const lignes = [
    `Judilibre : ${total} décision${total > 1 ? "s" : ""} trouvée${total > 1 ? "s" : ""}, page ${page}.`,
    ...portee,
  ];
  if (reponse.relaxed === true) {
    lignes.push(
      "Aucune décision ne contenait tous les termes : Judilibre a élargi la recherche. Vérifiez la pertinence de chaque résultat.",
    );
  }
  lignes.push(SOURCE, "");
  resultats.forEach((resultat, rang) => {
    const identifiant = enTexte(resultat.id);
    lignes.push(`${rang + 1}. ${reference(resultat)}`);
    for (const ligne of lignesMetadonnees(resultat, identifiant))
      lignes.push(`   ${ligne}`);
    const passage = extrait(resultat);
    if (passage) lignes.push(`   Extrait : « ${passage} »`);
    lignes.push("");
  });
  const pageSuivante =
    typeof reponse.next_page === "string" &&
    reponse.next_page &&
    page < PAGE_MAX;
  lignes.push(
    pageSuivante
      ? `Page suivante : rappelez rechercher_decisions avec les mêmes paramètres et page ${page + 1}.`
      : "Dernière page de résultats.",
  );
  return texte(lignes.join("\n"));
}

/**
 * Le texte d'une décision gardé quelques minutes, pour que la lecture d'une tranche suivante ne
 * redemande pas la décision entière à Judilibre (son quota compte chaque appel).
 */
const CACHE_TAILLE = 20;
const CACHE_DUREE_MS = 10 * 60_000;
const cacheDecisions = new Map<
  string,
  { decision: Decision; expire: number }
>();

export function viderCache() {
  cacheDecisions.clear();
}

async function decisionEntiere(
  piste: ClientPiste,
  identifiant: string,
): Promise<Decision> {
  const gardee = cacheDecisions.get(identifiant);
  if (gardee && gardee.expire > Date.now()) return gardee.decision;
  const decision = (await piste.lire(
    "/decision",
    new URLSearchParams({ id: identifiant, resolve_references: "true" }),
  )) as Decision;
  if (!decision || typeof decision !== "object") {
    throw new ErreurJudilibre(
      "indisponible",
      "Judilibre a rendu une décision illisible. Réessayez plus tard.",
    );
  }
  cacheDecisions.delete(identifiant);
  cacheDecisions.set(identifiant, {
    decision,
    expire: Date.now() + CACHE_DUREE_MS,
  });
  while (cacheDecisions.size > CACHE_TAILLE) {
    const plusAncienne = cacheDecisions.keys().next().value;
    if (plusAncienne === undefined) break;
    cacheDecisions.delete(plusAncienne);
  }
  return decision;
}

/**
 * La fin d'une tranche : au dernier saut de ligne de son dernier cinquième, pour ne pas couper une
 * phrase, sinon à la taille pleine.
 */
export function finDeTranche(
  texteEntier: string,
  debut: number,
  taille = TAILLE_TRANCHE,
): number {
  const fin = debut + taille;
  if (fin >= texteEntier.length) return texteEntier.length;
  const saut = texteEntier.lastIndexOf("\n", fin);
  return saut > debut + taille * 0.8 ? saut + 1 : fin;
}

export async function lireDecision(
  piste: ClientPiste,
  args: Record<string, unknown>,
): Promise<ResultatOutil> {
  let identifiant: string;
  let debut: number;
  try {
    const brut = chaine(args.identifiant, "identifiant", 64);
    if (!brut || !/^[A-Za-z0-9_-]{1,64}$/.test(brut)) {
      throw new ArgumentInvalide(
        "« identifiant » doit être l'identifiant Judilibre rendu par rechercher_decisions (lettres, chiffres, tirets).",
      );
    }
    identifiant = brut;
    debut = entier(args.debut, "debut", 0, 10_000_000) ?? 0;
  } catch (e) {
    if (e instanceof ArgumentInvalide) return texte(e.message, true);
    throw e;
  }

  let decision: Decision;
  try {
    decision = await decisionEntiere(piste, identifiant);
  } catch (e) {
    return erreur(e);
  }

  const texteEntier =
    typeof decision.text === "string"
      ? decision.text.replace(/\r\n?/g, "\n")
      : "";
  if (debut > 0 && debut >= texteEntier.length) {
    return texte(
      `Le texte de cette décision compte ${texteEntier.length} caractères : il n'y a rien à lire à partir de ${debut}.`,
      true,
    );
  }

  const lignes = [
    `Décision Judilibre : ${reference(decision)}`,
    ...lignesMetadonnees(decision, identifiant),
    ...(debut === 0 ? [DEPUIS] : []),
  ];
  const formation = enTexte(decision.formation);
  if (formation) lignes.push(`Formation : ${formation}`);
  const nature = enTexte(decision.type);
  if (nature) lignes.push(`Nature : ${nature}`);
  const numeros = liste(decision.numbers);
  if (numeros.length > 1)
    lignes.push(`Tous les numéros : ${couper(numeros.join(", "), 400)}`);
  if (debut === 0) {
    const matieres = liste(decision.themes);
    if (matieres.length > 0)
      lignes.push(`Matières : ${couper(matieres.join(" ; "), 600)}`);
    const sommaire = propre(decision.summary);
    if (sommaire) lignes.push(`Sommaire : ${couper(sommaire, 1_500)}`);
  }
  lignes.push(SOURCE, "");

  if (!texteEntier) {
    return texte(
      `${couper(lignes.join("\n"), EN_TETE_MAX)}\nJudilibre ne donne pas le texte intégral de cette décision.`,
    );
  }
  const enTete = couper(lignes.join("\n"), EN_TETE_MAX);
  const fin = finDeTranche(texteEntier, debut, tailleTranche(enTete.length));
  return texte(
    [
      enTete,
      `Texte intégral pseudonymisé, caractères ${debut} à ${fin} sur ${texteEntier.length} :`,
      "",
      texteEntier.slice(debut, fin),
      "",
      fin < texteEntier.length
        ? `Suite : rappelez lire_decision avec identifiant « ${identifiant} » et debut ${fin}.`
        : "Fin du texte de la décision.",
    ].join("\n"),
  );
}

/** Le plus de valeurs rendues pour un filtre. */
const VALEURS_MAX = 400;

export async function listerValeurs(
  piste: ClientPiste,
  args: Record<string, unknown>,
): Promise<ResultatOutil> {
  const filtre = typeof args.filtre === "string" ? args.filtre : "";
  if (!(filtre in FILTRES)) {
    return texte(
      `« filtre » vaut l'un de : ${Object.keys(FILTRES).join(", ")}.`,
      true,
    );
  }
  let contexte: string;
  try {
    contexte = chaine(args.juridiction, "juridiction", 20) ?? "cc";
    if (!/^[\w-]{1,20}$/.test(contexte)) {
      throw new ArgumentInvalide(
        "« juridiction » doit être une clé, par exemple « cc » ou « ca ».",
      );
    }
  } catch (e) {
    if (e instanceof ArgumentInvalide) return texte(e.message, true);
    throw e;
  }
  const id = FILTRES[filtre as NomFiltre];
  const parametres = new URLSearchParams({ id });
  if (id !== "jurisdiction") parametres.set("context_value", contexte);

  let reponse: { result?: unknown };
  try {
    reponse = (await piste.lire("/taxonomy", parametres)) as typeof reponse;
  } catch (e) {
    return erreur(e);
  }

  const brut = reponse?.result;
  const paires: [string, string][] = Array.isArray(brut)
    ? brut.map((valeur) => [enTexte(valeur), ""] as [string, string])
    : brut && typeof brut === "object"
      ? Object.entries(brut as Record<string, unknown>).map(
          ([cle, valeur]) =>
            [cle, propre(typeof valeur === "string" ? valeur : "")] as [
              string,
              string,
            ],
        )
      : [];
  const valeurs = paires.filter(([cle]) => cle);
  if (valeurs.length === 0) {
    return texte(
      `Judilibre ne donne aucune valeur pour le filtre « ${filtre} »${id === "jurisdiction" ? "" : ` (juridiction « ${contexte} »)`}.`,
    );
  }
  const lignes = [
    `Valeurs du filtre « ${filtre} » dans Judilibre${id === "jurisdiction" ? "" : `, pour la juridiction « ${contexte} »`}. Passez la clé (à gauche) à rechercher_decisions.`,
    "",
  ];
  // Bornées en nombre et en caractères, pour rester sous la coupure d'Escouade (`SORTIE_MAX`).
  let longueur = lignes.join("\n").length;
  let montrees = 0;
  for (const [cle, intitule] of valeurs.slice(0, VALEURS_MAX)) {
    const ligne = couper(intitule ? `${cle} : ${intitule}` : cle, 300);
    if (longueur + ligne.length + 1 > SORTIE_MAX - PIED_MAX) break;
    lignes.push(ligne);
    longueur += ligne.length + 1;
    montrees += 1;
  }
  if (valeurs.length > montrees) {
    lignes.push(
      "",
      `${valeurs.length - montrees} valeurs de plus ne sont pas montrées.`,
    );
  }
  return texte(lignes.join("\n"));
}

export const OUTILS: Record<
  string,
  (piste: ClientPiste, args: Record<string, unknown>) => Promise<ResultatOutil>
> = {
  rechercher_decisions: rechercherDecisions,
  lire_decision: lireDecision,
  lister_valeurs: listerValeurs,
};
