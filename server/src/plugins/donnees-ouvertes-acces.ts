// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#874, spec 29 §1) : la sortie réseau de l'application « Données ouvertes ».
 *
 * TROIS HÔTES, ÉCRITS ICI. `www.data.gouv.fr` (le catalogue), `tabular-api.data.gouv.fr` (l'API
 * tabulaire) et `static.data.gouv.fr` (les fichiers que data.gouv.fr héberge, #877). Avec
 * `DONNEES_OUVERTES_ENVIRONNEMENT=demo`, ceux des essais de l'équipe de data.gouv.fr :
 * `demo.data.gouv.fr`, `tabular-api.preprod.data.gouv.fr` (l'API tabulaire n'a pas d'hôte `demo`, la
 * configuration du serveur MCP officiel vise celui-là) et `demo-static.data.gouv.fr`. Aucune adresse
 * ne vient du modèle. Celles du catalogue et de l'API tabulaire sont composées ici à partir
 * d'identifiants vérifiés par l'appelant, et {@link lireJson} refuse toute autre origine. L'adresse
 * d'un fichier, elle, ne se compose pas : seule sa fiche la donne. {@link lireOctets} ne la prend que
 * sur l'hôte des fichiers, en https, sans identifiants, sous `/resources/`. Une redirection n'est
 * jamais suivie.
 *
 * LES BORNES. 15 s par requête ; 2 Mo lus au plus, la suite n'est pas lue ; 10 requêtes par seconde
 * vers data.gouv.fr, dont 2 au plus pour les calculs de `count_table`, qui ne privent donc jamais
 * les autres appels. Le compte est tenu par processus serveur : un déploiement à plusieurs réplicas
 * en a un par réplica. Un refus pour cause de débit (429) est dit au modèle avec le délai à attendre,
 * sans nouvel essai.
 *
 * CE QUI PART. Des GET, sans corps, sans cookie, sans jeton, sans rien de la personne, du collègue
 * IA ni de la conversation : les mots de recherche et les identifiants, dans l'adresse, que
 * data.gouv.fr reçoit comme n'importe quel visiteur de son API publique.
 */
import { delaiOuArret } from "./arret-des-appels";

/** La variable qui choisit les hôtes des essais. Toute autre valeur que `demo` : la production. */
export const ENVIRONNEMENT_VARIABLE = "DONNEES_OUVERTES_ENVIRONNEMENT";

export type HotesDonneesOuvertes = {
  /** Le catalogue et ses pages : `https://www.data.gouv.fr`. */
  readonly site: string;
  /** L'API tabulaire : `https://tabular-api.data.gouv.fr`. */
  readonly tabulaire: string;
  /** Les fichiers que data.gouv.fr héberge : `https://static.data.gouv.fr` (#877). */
  readonly fichiers: string;
};

const PRODUCTION: HotesDonneesOuvertes = Object.freeze({
  site: "https://www.data.gouv.fr",
  tabulaire: "https://tabular-api.data.gouv.fr",
  fichiers: "https://static.data.gouv.fr",
});

const DEMO: HotesDonneesOuvertes = Object.freeze({
  site: "https://demo.data.gouv.fr",
  tabulaire: "https://tabular-api.preprod.data.gouv.fr",
  fichiers: "https://demo-static.data.gouv.fr",
});

/** Les hôtes de ce déploiement, relus à chaque appel. */
export function hotesDonneesOuvertes(
  environment: Record<string, string | undefined> = process.env,
): HotesDonneesOuvertes {
  return environment[ENVIRONNEMENT_VARIABLE]?.trim().toLowerCase() === "demo"
    ? DEMO
    : PRODUCTION;
}

/** Les origines des lectures JSON (catalogue, API tabulaire), toutes environnements confondus. */
export const ORIGINES_DONNEES_OUVERTES: readonly string[] = Object.freeze([
  PRODUCTION.site,
  PRODUCTION.tabulaire,
  DEMO.site,
  DEMO.tabulaire,
]);

/** Les origines des fichiers hébergés (#877) : rien d'autre ne s'y lit. */
export const ORIGINES_DES_FICHIERS: readonly string[] = Object.freeze([
  PRODUCTION.fichiers,
  DEMO.fichiers,
]);

/** Le délai d'une requête. */
export const DELAI_MS = 15_000;

/** Ce qui est lu d'une réponse, au plus. Au-delà, elle est laissée de côté. */
export const MAX_OCTETS = 2_000_000;

/** Les requêtes par seconde vers data.gouv.fr, pour tout ce processus. */
export const APPELS_PAR_SECONDE = 10;

/** Parmi elles, celles des calculs de `count_table`. */
export const CALCULS_PAR_SECONDE = 2;

/** Ce qu'un appel ordinaire attend au plus une place avant d'être refusé. */
const ATTENTE_MAX_MS = 5_000;

const appels: number[] = [];
const calculs: number[] = [];

/** Pour les tests : oublie les requêtes comptées. */
export function oublierLesAppels(): void {
  appels.length = 0;
  calculs.length = 0;
}

/** Ce qu'il faut attendre avant une place dans cette fenêtre d'une seconde, 0 si elle est libre. */
function attenteDans(
  fenetre: number[],
  plafond: number,
  maintenant: number,
): number {
  while (fenetre.length > 0 && maintenant - (fenetre[0] ?? 0) >= 1_000)
    fenetre.shift();
  return fenetre.length < plafond
    ? 0
    : 1_000 - (maintenant - (fenetre[0] ?? 0));
}

/** Attend `ms`, ou l'arrêt du tour. L'écouteur de l'arrêt part avec l'attente, sans s'accumuler. */
function dormir(ms: number, arret: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const fin = () => {
      clearTimeout(minuterie);
      arret?.removeEventListener("abort", fin);
      resolve();
    };
    const minuterie = setTimeout(fin, ms);
    arret?.addEventListener("abort", fin, { once: true });
  });
}

/**
 * Une place pour une requête, sous les deux plafonds. Attend son tour, jusqu'à `limite` (une date,
 * en millisecondes) ; rend `false` si le tour est arrêté ou si la place ne vient pas à temps.
 */
export async function prendreUnePlace(
  calcul: boolean,
  arret: AbortSignal | undefined,
  limite: number = Date.now() + ATTENTE_MAX_MS,
): Promise<boolean> {
  for (;;) {
    if (arret?.aborted) return false;
    const maintenant = Date.now();
    const attente = Math.max(
      attenteDans(appels, APPELS_PAR_SECONDE, maintenant),
      calcul ? attenteDans(calculs, CALCULS_PAR_SECONDE, maintenant) : 0,
    );
    if (attente <= 0) {
      appels.push(maintenant);
      if (calcul) calculs.push(maintenant);
      return true;
    }
    if (maintenant + attente > limite) return false;
    await dormir(attente, arret);
  }
}

export type Lecture =
  | { ok: true; corps: unknown }
  | {
      ok: false;
      /** La phrase pour le modèle, écrite ici : rien de ce que data.gouv.fr a répondu n'y passe. */
      raison: string;
      statut?: number;
      /** L'API tabulaire refuse les agrégations sur cette ressource (403 « Unauthorized parameters »). */
      agregationRefusee?: true;
      /** La requête n'est pas partie, ou a été coupée, parce que le tour est arrêté. */
      arretee?: true;
      /**
       * Escouade (#1602) : la requête n'est pas partie, faute de place sous les plafonds avant la
       * limite donnée. Pour un calcul, c'est sa borne de durée, pas data.gouv.fr.
       */
      sansPlace?: true;
      /** Escouade (#1602) : la réponse dépasse `MAX_OCTETS`, la borne de lecture d'Escouade. */
      tropGrosse?: true;
      /**
       * Escouade (#1679) : l'API tabulaire refuse un calcul ou un filtre pour le type d'une colonne
       * (une somme sur une colonne de texte, `contains` sur une colonne de nombres). Elle le dit par
       * un 404, comme un fichier absent : seul le corps les distingue.
       */
      typeRefuse?: true;
    };

/** Les octets de la réponse, lus sans dépasser `MAX_OCTETS`, ou null s'ils les dépassent. */
export async function octetsBornes(
  response: Response,
): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const morceaux: Uint8Array[] = [];
  let taille = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    taille += value.byteLength;
    if (taille > MAX_OCTETS) {
      await reader.cancel().catch(() => {});
      return null;
    }
    morceaux.push(value);
  }
  return new Uint8Array(Buffer.concat(morceaux));
}

/** Le corps de la réponse en texte, lu sans dépasser `MAX_OCTETS`, ou null s'il les dépasse. */
async function corpsBorne(response: Response): Promise<string | null> {
  const octets = await octetsBornes(response);
  return octets === null ? null : new TextDecoder().decode(octets);
}

/** Le titre de la première erreur d'une réponse de l'API tabulaire, sans rien en recopier d'autre. */
function titreDErreur(texte: string | null): string | undefined {
  if (!texte) return undefined;
  try {
    const corps = JSON.parse(texte) as { errors?: { title?: unknown }[] };
    const titre = corps.errors?.[0]?.title;
    return typeof titre === "string" ? titre : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Escouade (#1679) : si l'erreur est celle de la base de l'API tabulaire pour une fonction ou un
 * opérateur qui n'existe pas pour le type d'une colonne (code 42883 de PostgreSQL, par exemple
 * « function avg(character varying) does not exist »). Seuls le titre et le code sont lus, pour la
 * reconnaître : le message vient d'un tiers, et rien n'en passe au modèle.
 */
function estUnTypeRefuse(texte: string | null): boolean {
  if (!texte) return false;
  try {
    const corps = JSON.parse(texte) as {
      errors?: { title?: unknown; detail?: { code?: unknown } }[];
    };
    const erreur = corps.errors?.[0];
    return (
      erreur?.title === "Database error" && erreur.detail?.code === "42883"
    );
  } catch {
    return false;
  }
}

/** Le délai annoncé par un 429, en secondes, s'il se lit. */
export function delaiAnnonce(response: Response): number | undefined {
  const valeur = response.headers.get("retry-after");
  if (!valeur) return undefined;
  const secondes = Number(valeur);
  if (Number.isFinite(secondes) && secondes >= 0)
    return Math.min(Math.ceil(secondes), 3_600);
  const date = Date.parse(valeur);
  if (Number.isNaN(date)) return undefined;
  return Math.min(Math.max(Math.ceil((date - Date.now()) / 1_000), 0), 3_600);
}

/** Un échec de lecture. */
type Echec = Extract<Lecture, { ok: false }>;

type OptionsDeLecture = {
  arret?: AbortSignal;
  calcul?: boolean;
  /** Une date, en millisecondes : rien ne court au-delà. */
  limite?: number;
};

/**
 * Un GET vers data.gouv.fr, sous les bornes : une place sous les plafonds, 15 s, aucune redirection
 * suivie, un 429 dit avec son délai. L'appelant a déjà vérifié l'origine de l'adresse.
 */
async function envoyer(
  adresse: URL,
  accept: string,
  options: OptionsDeLecture,
): Promise<{ ok: true; response: Response } | Echec> {
  const { arret, calcul = false, limite } = options;
  const place = await prendreUnePlace(
    calcul,
    arret,
    limite ?? Date.now() + ATTENTE_MAX_MS,
  );
  if (!place)
    return arret?.aborted
      ? { ok: false, raison: "Arrêté avant de partir.", arretee: true }
      : {
          ok: false,
          sansPlace: true,
          raison:
            "Trop d'appels à data.gouv.fr en même temps sur ce déploiement : rien n'est parti. Réessayer dans quelques secondes.",
        };
  const delai =
    limite === undefined
      ? DELAI_MS
      : Math.max(1, Math.min(DELAI_MS, limite - Date.now()));

  let response: Response;
  try {
    response = await fetch(adresse, {
      method: "GET",
      headers: { accept },
      redirect: "manual",
      signal: delaiOuArret(delai, arret),
    });
  } catch (error) {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté en route.", arretee: true };
    return {
      ok: false,
      raison:
        error instanceof Error && error.name === "TimeoutError"
          ? "data.gouv.fr n'a pas répondu à temps."
          : "data.gouv.fr n'a pas pu être joint.",
    };
  }

  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut: response.status,
      raison:
        "data.gouv.fr a répondu par une redirection, qui n'est pas suivie : seules les adresses écrites dans le code sont appelées.",
    };
  }
  if (response.status === 429) {
    const secondes = delaiAnnonce(response);
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut: 429,
      raison:
        secondes === undefined
          ? "data.gouv.fr limite les appels (429). Attendre une minute avant de réessayer ; rien n'a été réessayé."
          : `data.gouv.fr limite les appels (429). Attendre ${secondes} s avant de réessayer ; rien n'a été réessayé.`,
    };
  }
  if (!response.ok) {
    // Le corps d'une erreur n'est lu que pour reconnaître le refus d'agrégation : il nomme parfois la
    // table interne de l'API tabulaire, et rien n'en passe au modèle. Celui d'un 404, pour reconnaître
    // un calcul ou un filtre que le type d'une colonne refuse (#1679), au même titre.
    let texte: string | null = null;
    if (response.status === 403 || response.status === 404)
      texte = await corpsBorne(response).catch(() => null);
    else await response.body?.cancel().catch(() => {});
    if (response.status === 404 && estUnTypeRefuse(texte))
      return {
        ok: false,
        statut: 404,
        typeRefuse: true,
        raison:
          "data.gouv.fr refuse ce calcul ou ce filtre pour le type d'une colonne.",
      };
    if (
      response.status === 403 &&
      titreDErreur(texte) === "Unauthorized parameters"
    )
      return {
        ok: false,
        statut: 403,
        agregationRefusee: true,
        raison: "Les agrégations ne sont pas ouvertes sur ce fichier.",
      };
    return {
      ok: false,
      statut: response.status,
      raison:
        response.status === 404
          ? "Introuvable sur data.gouv.fr."
          : response.status === 400
            ? "data.gouv.fr a refusé la demande (400)."
            : `data.gouv.fr a répondu ${response.status}.`,
    };
  }
  return { ok: true, response };
}

/**
 * Un GET vers data.gouv.fr, lu en JSON sous les bornes.
 *
 * `adresse` est composée par l'appelant à partir des hôtes de {@link hotesDonneesOuvertes} : une
 * autre origine, ou un autre schéma que https, est une faute de ce code, et lève. `limite` borne
 * l'attente d'une place et la requête elle-même (un calcul de `count_table` s'arrête à 50 s).
 */
export async function lireJson(
  adresse: URL,
  options: OptionsDeLecture = {},
): Promise<Lecture> {
  if (
    adresse.protocol !== "https:" ||
    !ORIGINES_DONNEES_OUVERTES.includes(adresse.origin) ||
    adresse.username ||
    adresse.password
  )
    throw new Error(
      `Données ouvertes : ${adresse.origin} n'est pas un hôte de data.gouv.fr écrit dans le code.`,
    );
  const envoi = await envoyer(adresse, "application/json", options);
  if (!envoi.ok) return envoi;
  const { response } = envoi;
  const { arret } = options;
  let texte: string | null;
  try {
    texte = await corpsBorne(response);
  } catch {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté en route.", arretee: true };
    return {
      ok: false,
      raison: "La réponse de data.gouv.fr n'a pas pu être lue jusqu'au bout.",
    };
  }
  if (texte === null)
    return {
      ok: false,
      tropGrosse: true,
      raison:
        "La réponse de data.gouv.fr dépasse 2 Mo : elle a été laissée de côté. Demander moins (un filtre, moins de colonnes).",
    };
  try {
    return { ok: true, corps: JSON.parse(texte) };
  } catch {
    return {
      ok: false,
      raison: "La réponse de data.gouv.fr n'est pas du JSON.",
    };
  }
}

/** Les octets d'un fichier hébergé, ou l'échec de leur lecture. */
export type LectureOctets = { ok: true; octets: Uint8Array } | Echec;

/**
 * Escouade (#877) : un fichier que data.gouv.fr héberge, lu en octets sous les mêmes bornes que le
 * reste (2 Mo, 15 s, débit partagé, aucune redirection).
 *
 * L'adresse vient de la fiche du fichier, pas de ce code : l'appelant la reprend sur l'hôte des
 * fichiers de ce déploiement. Ici, une autre origine que celles des fichiers, un autre schéma que
 * https, des identifiants ou un chemin hors de `/resources/` sont une faute de l'appelant, et lèvent.
 */
export async function lireOctets(
  adresse: URL,
  options: OptionsDeLecture = {},
): Promise<LectureOctets> {
  if (
    adresse.protocol !== "https:" ||
    !ORIGINES_DES_FICHIERS.includes(adresse.origin) ||
    adresse.username ||
    adresse.password ||
    !adresse.pathname.startsWith("/resources/")
  )
    throw new Error(
      `Données ouvertes : ${adresse.origin} n'est pas l'hôte des fichiers de data.gouv.fr écrit dans le code.`,
    );
  const envoi = await envoyer(adresse, "*/*", options);
  if (!envoi.ok) return envoi;
  const { arret } = options;
  let octets: Uint8Array | null;
  try {
    octets = await octetsBornes(envoi.response);
  } catch {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté en route.", arretee: true };
    return {
      ok: false,
      raison: "Le fichier n'a pas pu être lu jusqu'au bout.",
    };
  }
  if (octets === null)
    return {
      ok: false,
      raison:
        "Le fichier dépasse 2 Mo : il a été laissé de côté. Il se consulte sur la page du jeu.",
    };
  return { ok: true, octets };
}
