// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1) : la sortie réseau de l'application « Légifrance ».
 *
 * DEUX ADRESSES, ÉCRITES DANS LE CODE (`./legifrance-config.ts`) : celle du jeton et celle de l'API, de
 * l'environnement choisi. Aucune ne vient du modèle, ni de la ligne en base. Aucune redirection n'est
 * suivie : elle porterait ailleurs le secret ou le jeton.
 *
 * CE QUI PART. Des POST. Vers le jeton : l'identifiant et le secret de l'application PISTE. Vers l'API :
 * le jeton, et un corps que chaque fonction d'ici écrit elle-même, champ par champ ({@link lireArticle}
 * et les suivantes). Aucun corps n'est recopié d'un argument, aucun champ facultatif de l'API ne part,
 * et en particulier jamais `searchedString`, que l'API décrit comme la recherche qui a mené au texte.
 * Rien ne dit la personne, le collègue IA ni la conversation.
 *
 * LES BORNES. 12 s par requête, 50 s par appel d'outil, 8 Mo lus par réponse (une loi entière en pèse
 * 0,6 à 0,8 dans les réponses relevées ; la suite d'une réponse plus longue n'est pas lue). Les requêtes
 * d'un appel se suivent, une à la fois : c'est ce que fait Escouade du quota par seconde de PISTE.
 *
 * LE PLAFOND. {@link REQUETES_PAR_MINUTE} requêtes par minute glissante et par processus serveur, celles
 * du jeton comprises. Il compte des requêtes, pas des appels : chaque appel réserve d'abord ce qu'il
 * peut coûter ({@link ouvrirAppel}), et il est refusé en entier, sans rien envoyer, s'il n'y a pas la
 * place. Ce qu'il n'a pas envoyé lui revient à la fin de l'essai : seules les requêtes parties comptent.
 *
 * LES REFUS ont un code ({@link CodeDeRefus}), que le registre garde, et une phrase écrite ici, que le
 * collègue IA et la personne lisent. Le corps d'une erreur de PISTE n'est jamais recopié. Une panne est
 * passagère, et le magasin la relance ; tout autre refus est définitif, quota et plafond compris.
 *
 * À CONFRONTER AU BAC D'ESSAI : la forme des réponses vient du Swagger 2.4.2 et de réponses de
 * production enregistrées par des tiers, aucune requête n'ayant été faite d'ici avec un jeton.
 */
import { delaiOuArret } from "./arret-des-appels";
import { delaiAnnonce } from "./delai-annonce";
import {
  type AdressesPiste,
  adressesPiste,
  clesPiste,
} from "./legifrance-config";

export const REQUETES_PAR_MINUTE = 60;
export const DELAI_REQUETE_MS = 12_000;
/** Sous la borne de 60 s d'un appel d'outil. */
export const DELAI_APPEL_MS = 50_000;
export const MAX_OCTETS = 8_000_000;

// --- Les refus -------------------------------------------------------------------------------------

/** Pourquoi un appel n'a rien rendu. Le registre garde le code ; la phrase est dans {@link PHRASES}. */
export type CodeDeRefus =
  | "forme"
  | "code-inconnu"
  | "fermee"
  | "plafond"
  | "quota"
  | "cles-refusees"
  | "acces-refuse"
  | "indisponible"
  | "delai"
  | "redirection"
  | "reponse-trop-longue"
  | "reponse-inattendue";

const PHRASES: Record<Exclude<CodeDeRefus, "forme">, string> = {
  "code-inconnu":
    "Aucun code de ce nom dans la liste de Légifrance : donner son titre complet, sans abréviation. Le nom demandé n'est pas parti.",
  fermee:
    "Légifrance est fermé sur ce déploiement : sa configuration est incomplète. Rien n'a été envoyé.",
  plafond: `Le plafond de ${REQUETES_PAR_MINUTE} requêtes par minute vers Légifrance est atteint sur ce déploiement : cet appel n'a pas été fait. Attendre une minute, ou vérifier moins de références à la fois.`,
  quota:
    "Le quota de PISTE, la plateforme d'API de l'État, est atteint : cet appel ne rend rien, et rien n'a été réessayé.",
  "cles-refusees":
    "PISTE a refusé l'identifiant ou le secret de l'application Légifrance de ce déploiement (PISTE_CLIENT_ID, PISTE_CLIENT_SECRET) : l'exploitant doit les vérifier.",
  "acces-refuse":
    "PISTE n'ouvre pas l'API Légifrance à l'application de ce déploiement : l'exploitant doit vérifier, sur PISTE, qu'elle y est souscrite et que ses conditions sont acceptées.",
  indisponible:
    "Légifrance ne répond pas pour le moment. Ce n'est pas une absence de résultat : ne pas en conclure qu'un texte n'existe pas, et ne rien citer de mémoire.",
  delai:
    "Légifrance a mis trop de temps à répondre : l'appel a été arrêté. Vérifier moins de références à la fois.",
  redirection:
    "Légifrance a répondu par une redirection, qui n'est pas suivie : seules les adresses écrites dans le code sont appelées.",
  "reponse-trop-longue":
    "La réponse de Légifrance est trop longue pour être lue : elle a été laissée de côté. Désigner un article par son code et son numéro.",
  "reponse-inattendue":
    "La réponse de Légifrance n'a pas la forme attendue : rien n'en est tiré. Ce n'est pas une absence de résultat : ne pas en conclure qu'un texte n'existe pas ; le dire tel quel.",
};

/** Un refus : son code, sa phrase, et s'il vaut la peine de réessayer. */
export class RefusLegifrance extends Error {
  constructor(
    readonly code: CodeDeRefus,
    phrase?: string,
  ) {
    super(phrase ?? (code === "forme" ? "" : PHRASES[code]));
    this.name = "RefusLegifrance";
  }
  /** Une panne de PISTE passe ; tout le reste recevrait encore la même réponse. */
  get passager(): boolean {
    return this.code === "indisponible";
  }
}

// --- Le plafond ------------------------------------------------------------------------------------

const FENETRE_MS = 60_000;
/** L'heure de chaque requête partie depuis une minute. */
const parties: number[] = [];
/** Ce que les appels en cours ont réservé et n'ont pas encore envoyé. */
let reservees = 0;

function placesLibres(maintenant: number): number {
  while (parties.length > 0 && maintenant - (parties[0] ?? 0) >= FENETRE_MS)
    parties.shift();
  return REQUETES_PAR_MINUTE - parties.length - reservees;
}

// --- Le jeton --------------------------------------------------------------------------------------

type Jeton = { valeur: string; expire: number; pour: string };
let jetonGarde: Jeton | null = null;
/** Un jeton est renouvelé avant sa fin, pour ne pas expirer en route. */
const MARGE_MS = 60_000;
/** La durée admise quand PISTE ne dit pas celle du jeton, comme pour Judilibre (`docker/judilibre`). */
const DUREE_PAR_DEFAUT_S = 3_600;

/** Pour les tests : oublie les requêtes comptées et le jeton. */
export function oublierLegifrance(): void {
  parties.length = 0;
  reservees = 0;
  jetonGarde = null;
}

function jetonValable(pour: string, maintenant: number): string | null {
  return jetonGarde &&
    jetonGarde.pour === pour &&
    maintenant < jetonGarde.expire - MARGE_MS
    ? jetonGarde.valeur
    : null;
}

// --- Un appel --------------------------------------------------------------------------------------

/** Un appel d'outil en cours : ses adresses, ses clés, sa réservation et sa fin. */
export type Appel = {
  readonly adresses: AdressesPiste;
  readonly cles: { identifiant: string; secret: string };
  readonly arret: AbortSignal | undefined;
  /** L'instant où l'appel s'arrête, quoi qu'il reste à faire. */
  readonly limite: number;
  /** Ce qu'il peut encore envoyer. */
  reste: number;
  /** Les consultations d'un texte trouvé qu'une panne a coupées (`consulter`, `./legifrance.ts`). */
  consultationsEnPanne: number;
};

/**
 * Exécute un appel qui peut coûter `maximum` requêtes à l'API : la place est prise avant la première,
 * ou rien ne part. Une requête de plus est réservée pour le jeton quand il faut le demander. La place
 * non employée revient à la fin de l'essai, qu'il aboutisse ou non.
 */
export async function ouvrirAppel<T>(
  maximum: number,
  arret: AbortSignal | undefined,
  travail: (appel: Appel) => Promise<T>,
  environment: Record<string, string | undefined> = process.env,
): Promise<T> {
  const adresses = adressesPiste(environment);
  const cles = clesPiste(environment);
  if (!adresses || !cles) throw new RefusLegifrance("fermee");
  const maintenant = Date.now();
  const cout =
    maximum +
    (jetonValable(identite(adresses, cles), maintenant) === null ? 1 : 0);
  if (cout > placesLibres(maintenant)) throw new RefusLegifrance("plafond");
  reservees += cout;
  const appel: Appel = {
    adresses,
    cles,
    arret,
    limite: maintenant + DELAI_APPEL_MS,
    reste: cout,
    consultationsEnPanne: 0,
  };
  try {
    return await travail(appel);
  } finally {
    reservees -= appel.reste;
    appel.reste = 0;
  }
}

/** À qui appartient un jeton : un changement de clé ou d'environnement n'en reprend pas un ancien. */
function identite(
  adresses: AdressesPiste,
  cles: { identifiant: string; secret: string },
): string {
  return JSON.stringify([adresses.jeton, cles.identifiant, cles.secret]);
}

/** Compte une requête qui part. Au-delà de la réservation (un jeton renouvelé), il lui faut une place. */
function compter(appel: Appel): void {
  const maintenant = Date.now();
  if (appel.reste > 0) {
    appel.reste -= 1;
    reservees -= 1;
  } else if (placesLibres(maintenant) < 1) throw new RefusLegifrance("plafond");
  parties.push(maintenant);
}

/** Le corps de la réponse, sans lire au-delà de `MAX_OCTETS` ; null s'il les dépasse. */
async function corpsBorne(response: Response): Promise<string | null> {
  const lecteur = response.body?.getReader();
  if (!lecteur) return "";
  const morceaux: Uint8Array[] = [];
  let taille = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    taille += value.byteLength;
    if (taille > MAX_OCTETS) {
      await lecteur.cancel().catch(() => {});
      return null;
    }
    morceaux.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(morceaux));
}

/** Un POST vers l'une des deux adresses, compté, borné, sans redirection. Rend le statut et le corps. */
async function poster(
  appel: Appel,
  adresse: string,
  headers: Record<string, string>,
  corps: string,
): Promise<{ statut: number; texte: string }> {
  const restant = appel.limite - Date.now();
  if (restant <= 0) throw new RefusLegifrance("delai");
  compter(appel);
  let response: Response;
  let texte: string | null;
  try {
    response = await fetch(adresse, {
      method: "POST",
      headers: { accept: "application/json", ...headers },
      body: corps,
      redirect: "manual",
      signal: delaiOuArret(Math.min(DELAI_REQUETE_MS, restant), appel.arret),
    });
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel().catch(() => {});
      throw new RefusLegifrance("redirection");
    }
    if (response.status === 429) {
      const secondes = delaiAnnonce(response);
      await response.body?.cancel().catch(() => {});
      throw new RefusLegifrance(
        "quota",
        secondes === undefined
          ? undefined
          : `${PHRASES.quota} Attendre ${secondes} s.`,
      );
    }
    if (response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      throw new RefusLegifrance("indisponible");
    }
    texte = await corpsBorne(response);
  } catch (error) {
    if (error instanceof RefusLegifrance) throw error;
    // Un délai, une connexion refusée ou coupée. L'arrêt du tour est dit par `avecArret`.
    throw new RefusLegifrance(
      Date.now() >= appel.limite ? "delai" : "indisponible",
    );
  }
  if (texte === null) throw new RefusLegifrance("reponse-trop-longue");
  return { statut: response.status, texte };
}

function lireJson(texte: string): unknown {
  try {
    return JSON.parse(texte);
  } catch {
    throw new RefusLegifrance("reponse-inattendue");
  }
}

/** Le jeton gardé, ou un neuf (OAuth 2.0, `client_credentials`). Il ne vit qu'en mémoire. */
async function jeton(appel: Appel): Promise<string> {
  const pour = identite(appel.adresses, appel.cles);
  const garde = jetonValable(pour, Date.now());
  if (garde) return garde;
  const { statut, texte } = await poster(
    appel,
    appel.adresses.jeton,
    { "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: appel.cles.identifiant,
      client_secret: appel.cles.secret,
      scope: "openid",
    }).toString(),
  );
  // Le corps d'un refus n'est ni lu ni repris : un service de jeton peut y citer ce qu'il a reçu.
  if (statut === 400 || statut === 401 || statut === 403)
    throw new RefusLegifrance("cles-refusees");
  if (statut !== 200) throw new RefusLegifrance("reponse-inattendue");
  const corps = lireJson(texte) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  const valeur = corps?.access_token;
  // Sans durée, une heure, celle que PISTE donne d'ordinaire : un jeton mort plus tôt se renouvelle.
  const duree = Number(corps?.expires_in) || DUREE_PAR_DEFAUT_S;
  // Un jeton entre dans un en-tête : des caractères visibles, et rien d'autre.
  if (typeof valeur !== "string" || !/^[\x21-\x7e]+$/.test(valeur) || duree < 0)
    throw new RefusLegifrance("reponse-inattendue");
  jetonGarde = { valeur, expire: Date.now() + duree * 1_000, pour };
  return valeur;
}

/**
 * Ce que l'API écrit quand un texte demandé par son identifiant n'existe pas dans la base interrogée :
 * une 400 de ce message, et non une réponse vide. Relevé sur une réponse de production enregistrée par
 * un tiers. Tout autre 400 est une erreur, dite comme telle.
 */
const TEXTE_ABSENT = "L'expression à valider est fausse.";

/** Un appel à l'API. `null` : l'API dit que le texte demandé n'existe pas dans cette base. */
async function demander(
  appel: Appel,
  chemin: string,
  corps: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const envoyer = async () =>
    poster(
      appel,
      `${appel.adresses.api}${chemin}`,
      {
        "content-type": "application/json",
        authorization: `Bearer ${await jeton(appel)}`,
      },
      JSON.stringify(corps),
    );
  let reponse = await envoyer();
  if (reponse.statut === 401) {
    // Le jeton a pu être révoqué avant sa fin : un seul nouveau, puis la clé est en cause.
    jetonGarde = null;
    reponse = await envoyer();
    if (reponse.statut === 401) throw new RefusLegifrance("cles-refusees");
  }
  if (reponse.statut === 403) throw new RefusLegifrance("acces-refuse");
  if (reponse.statut === 400) {
    const erreur = lireJson(reponse.texte) as { message?: unknown } | null;
    if (erreur?.message === TEXTE_ABSENT) return null;
    throw new RefusLegifrance("reponse-inattendue");
  }
  if (reponse.statut !== 200) throw new RefusLegifrance("reponse-inattendue");
  const lu = lireJson(reponse.texte);
  if (!lu || typeof lu !== "object" || Array.isArray(lu))
    throw new RefusLegifrance("reponse-inattendue");
  return lu as Record<string, unknown>;
}

/** Une réponse qui ne peut pas être « texte absent » : cette 400 y est une erreur comme une autre. */
async function demanderToujours(
  ...args: Parameters<typeof demander>
): Promise<Record<string, unknown>> {
  const lu = await demander(...args);
  if (lu === null) throw new RefusLegifrance("reponse-inattendue");
  return lu;
}

// --- Les requêtes, chacune avec ses seuls champs -----------------------------------------------------

/** Un article par l'identifiant d'une de ses versions : `{ article }`, null s'il n'existe pas. */
export function lireArticle(appel: Appel, id: string) {
  return demanderToujours(appel, "/consult/getArticle", { id });
}

/** Toutes les versions d'un article, par leur identifiant commun : `{ listArticle }`. */
export function lireVersionsDUnArticle(appel: Appel, cid: string) {
  return demanderToujours(appel, "/consult/getArticleByCid", { cid });
}

/** Un texte consolidé (loi, ordonnance, décret, arrêté) à une date, avec ses articles. */
export function lireTexteConsolide(appel: Appel, textId: string, date: string) {
  return demander(appel, "/consult/lawDecree", { textId, date });
}

/** Un texte tel que le Journal officiel l'a publié, avec ses articles. */
export function lireTexteDuJournalOfficiel(appel: Appel, textCid: string) {
  return demander(appel, "/consult/jorf", { textCid });
}

/** Une page de la liste des codes : `{ results, totalResultNumber }`. */
export function listerCodes(
  appel: Appel,
  pageNumber: number,
  pageSize: number,
) {
  return demanderToujours(appel, "/list/code", {
    pageNumber,
    pageSize,
    sort: "TITLE_ASC",
  });
}

export type Fonds =
  | "CODE_DATE"
  | "CODE_ETAT"
  | "LODA_DATE"
  | "LODA_ETAT"
  | "JORF";

export type Critere = {
  champ: "ALL" | "NUM" | "NUM_ARTICLE";
  /** Un seul mot d'ordre par champ ; plusieurs valeurs exactes se cherchent l'une ou l'autre. */
  mode: "EXACTE" | "TOUS_LES_MOTS_DANS_UN_CHAMP";
  valeurs: readonly string[];
};

export type Filtre =
  | {
      facette: "NOM_CODE" | "TEXT_NOM_CODE" | "NATURE" | "TEXT_NATURE";
      valeurs: readonly string[];
    }
  | { facette: "DATE_VERSION"; jour: string }
  | { facette: "DATE_PUBLICATION"; du: string; au: string };

/** Une recherche. Le corps est écrit ici, d'après ces seuls types. */
export function chercher(
  appel: Appel,
  recherche: {
    fonds: Fonds;
    criteres: readonly Critere[];
    filtres: readonly Filtre[];
    parPage: number;
    parArticle: boolean;
  },
) {
  return demanderToujours(appel, "/search", {
    fond: recherche.fonds,
    recherche: {
      champs: recherche.criteres.map(({ champ, mode, valeurs }) => {
        const operateur = valeurs.length > 1 ? "OU" : "ET";
        return {
          typeChamp: champ,
          criteres: valeurs.map((valeur) => ({
            typeRecherche: mode,
            valeur,
            operateur,
          })),
          operateur,
        };
      }),
      filtres: recherche.filtres.map((filtre) =>
        "valeurs" in filtre
          ? { facette: filtre.facette, valeurs: [...filtre.valeurs] }
          : "jour" in filtre
            ? { facette: filtre.facette, singleDate: filtre.jour }
            : {
                facette: filtre.facette,
                dates: { start: filtre.du, end: filtre.au },
              },
      ),
      pageNumber: 1,
      pageSize: recherche.parPage,
      operateur: "ET",
      sort: "PERTINENCE",
      typePagination: recherche.parArticle ? "ARTICLE" : "DEFAUT",
    },
  });
}
