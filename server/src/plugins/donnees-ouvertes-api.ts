// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#876, spec 29 §5) : la sortie vers les API ouvertes de l'État.
 *
 * Les autres outils de l'application n'appellent que des hôtes écrits dans le code
 * (`./donnees-ouvertes-acces.ts`). `call_open_api` et `get_api_doc` appellent l'hôte d'une API lu dans
 * le catalogue des API de data.gouv.fr : une sortie vers un hôte que le code ne nomme pas. Ce module en
 * est la seule voie, et un appel n'en part que sous toutes ces conditions :
 *
 * - QUELLE API. D'un producteur badgé « service public » ou « collectivité territoriale » (question 4
 *   de la spec 29, décision D15 de `docs/decisions.md`), ouverte sans clé (`access_type: open`), ou à
 *   clé gratuite quand l'exploitant a posé sa clé (#878) : vérifié par `./donnees-ouvertes.ts` sur la
 *   fiche relue à chaque appel, avant ce module.
 * - QUELLE ADRESSE. Celle de la fiche (`adresseLueDansLaFiche`) : https, sans port, sans identifiants,
 *   sans requête ni fragment, un nom de domaine (jamais une adresse IP écrite), et les règles de
 *   `customUrlRefusal` en plus (`localhost`, `.internal`, services de métadonnées du cloud…).
 * - QUEL CHEMIN. Celui du modèle s'ajoute au chemin de base sans en sortir : vérifié sur le texte
 *   (`cheminLu`), puis sur l'adresse composée (`adresseDansLApi` : même origine, même préfixe), parce
 *   que l'analyseur d'adresses lit `%2e%2e` comme `..`.
 * - QUEL HÔTE, VRAIMENT. Le nom est résolu au moment de l'appel, et une seule adresse hors de
 *   l'internet public (réseau privé, bouclage, lien local dont les identifiants du cloud, et l'IPv4 de
 *   ces plages portée par une adresse IPv6) fait tout refuser (`adresseVerifiee`).
 * - LA CONNEXION. Elle se fait à l'adresse vérifiée, jamais au nom résolu une seconde fois : `fetch`
 *   vise l'adresse IP, et le nom ne sert qu'à l'en-tête `Host` et à la vérification du certificat
 *   (`tls.serverName`). Une connexion n'est pas réutilisée (`keepalive: false`). L'option `lookup` de
 *   `node:https` n'est pas employée : Bun 1.4 ne la consulte pas toujours (mesuré le 14/12, une
 *   adresse de documentation 192.0.2.1 rendue par `lookup` a reçu la réponse du vrai hôte).
 * - LA CLÉ (#878). Seulement pour une API à clé gratuite (`./donnees-ouvertes-cles.ts`), posée par
 *   l'exploitant, dans l'en-tête que l'API documente, et seulement vers l'origine et sous le chemin
 *   écrits dans le code pour cette clé : vérifié par `./donnees-ouvertes.ts` sur l'adresse composée.
 * - LES BORNES. GET, sans corps ni en-tête fournis par le modèle ; aucune redirection suivie ; 15 s ;
 *   2 Mo lus ; la limite publiée de l'API (`rate_limiting`) quand elle se lit, et jamais plus de 10
 *   appels par seconde vers un même hôte ; un 429 dit, jamais rejoué.
 *
 * Aucune phrase de refus ne reprend le chemin ni les paramètres : un refus va au registre
 * (`mcp.call_failed`), et un chemin ou un paramètre peut porter un nom ou un numéro SIREN.
 */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { publicInternetRanges } from "@openbot/shared/internet-public";
import { delaiOuArret } from "./arret-des-appels";
import { customUrlRefusal } from "./catalogue";
import {
  DELAI_MS,
  delaiAnnonce,
  type Lecture,
  octetsBornes,
} from "./donnees-ouvertes-acces";
import { siConnexionPerdue } from "./transient";

type Echec = Extract<Lecture, { ok: false }>;

// --- Les adresses de l'internet public ----------------------------------------------------------

let publiques: BlockList | null = null;

/** L'internet public, celui que trace `shared/internet-public.ts` pour le mandataire des ordinateurs. */
function internetPublic(): BlockList {
  if (publiques) return publiques;
  const liste = new BlockList();
  for (const plage of publicInternetRanges()) {
    const [adresse = "", prefixe = ""] = plage.split("/");
    liste.addSubnet(
      adresse,
      Number(prefixe),
      isIP(adresse) === 4 ? "ipv4" : "ipv6",
    );
  }
  publiques = liste;
  return liste;
}

/** Les huit groupes d'une adresse IPv6, quelle que soit son écriture, ou `null`. */
function groupesIpv6(adresse: string): number[] | null {
  let hex: string;
  try {
    hex = new URL(`http://[${adresse}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [tete = "", queue] = hex.split("::");
  const groupes = (part: string) => (part ? part.split(":") : []);
  const tous =
    queue === undefined
      ? groupes(tete)
      : [
          ...groupes(tete),
          ...Array<string>(
            8 - groupes(tete).length - groupes(queue).length,
          ).fill("0"),
          ...groupes(queue),
        ];
  if (tous.length !== 8) return null;
  return tous.map((groupe) => Number.parseInt(groupe, 16));
}

/**
 * L'adresse IPv4 que porte une adresse IPv6 : écrite dans IPv6 (`::ffff:a.b.c.d`) ou passée par NAT64
 * (`64:ff9b::/96`). La connexion la joint : c'est elle qui doit être publique.
 */
function ipv4Portee(adresse: string): string | null {
  const g = groupesIpv6(adresse);
  if (!g) return null;
  const [a, b, c, d, e, f, haut = 0, bas = 0] = g;
  const mappee =
    a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff;
  const nat64 =
    a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  if (!mappee && !nat64) return null;
  return [haut >> 8, haut & 255, bas >> 8, bas & 255].join(".");
}

/** Vrai pour une adresse de l'internet public, et seulement pour elle. */
export function estPublique(adresse: string): boolean {
  const version = isIP(adresse);
  if (version === 4) return internetPublic().check(adresse, "ipv4");
  if (version !== 6) return false;
  const portee = ipv4Portee(adresse);
  if (portee) return internetPublic().check(portee, "ipv4");
  return internetPublic().check(adresse, "ipv6");
}

// --- La résolution du nom -----------------------------------------------------------------------

export type Resolution = (
  nom: string,
) => Promise<readonly { address: string; family: number }[]>;

const resolutionDuSysteme: Resolution = (nom) =>
  lookup(nom, { all: true, verbatim: true });

let resoudre: Resolution = resolutionDuSysteme;

/** Pour les tests : une résolution écrite, ou `null` pour revenir à celle du système. */
export function remplacerLaResolution(autre: Resolution | null): void {
  resoudre = autre ?? resolutionDuSysteme;
}

export type AdresseVerifiee =
  | { ok: true; adresse: string; famille: 4 | 6 }
  | Echec;

/**
 * Le nom résolu maintenant, et une adresse à joindre, publique. Une seule adresse rendue hors de
 * l'internet public fait tout refuser : un nom qui en rend une privée parmi des publiques est
 * suspect, et le système pourrait choisir celle-là au prochain appel.
 */
export async function adresseVerifiee(
  nom: string,
  arret?: AbortSignal,
): Promise<AdresseVerifiee> {
  let trouvees: readonly { address: string; family: number }[];
  try {
    const signal = delaiOuArret(DELAI_MS, arret);
    trouvees = await Promise.race([
      resoudre(nom),
      new Promise<never>((_, refuser) => {
        if (signal.aborted) refuser(signal.reason);
        signal.addEventListener("abort", () => refuser(signal.reason), {
          once: true,
        });
      }),
    ]);
  } catch {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté avant de partir.", arretee: true };
    trouvees = [];
  }
  if (trouvees.length === 0)
    return {
      ok: false,
      raison: `Le nom ${nom} ne se résout pas : rien n'est parti.`,
    };
  if (trouvees.some(({ address }) => !estPublique(address)))
    return {
      ok: false,
      raison: `${nom} désigne une adresse qui n'est pas sur l'internet public (réseau privé, bouclage ou service du cloud) : rien n'est parti.`,
    };
  const choisie =
    trouvees.find(({ address }) => isIP(address) === 4) ?? trouvees[0];
  const adresse = choisie?.address ?? "";
  return { ok: true, adresse, famille: isIP(adresse) === 6 ? 6 : 4 };
}

// --- L'adresse de la fiche, le chemin, les paramètres -------------------------------------------

/** Une adresse lue dans la fiche d'une API (son adresse de base, sa documentation), ou la raison du refus. */
export function adresseLueDansLaFiche(
  brute: unknown,
): { ok: true; adresse: URL } | { ok: false; raison: string } {
  const refus = (pourquoi: string) => ({
    ok: false as const,
    raison: `L'adresse que donne la fiche ${pourquoi} : Escouade ne l'appelle pas.`,
  });
  if (typeof brute !== "string" || brute.length === 0 || brute.length > 500)
    return refus("manque ou ne se lit pas");
  let adresse: URL;
  try {
    adresse = new URL(brute.trim());
  } catch {
    return refus("ne se lit pas");
  }
  if (adresse.protocol !== "https:") return refus("n'est pas en https");
  if (adresse.username || adresse.password)
    return refus("porte des identifiants");
  if (adresse.port !== "") return refus("nomme un port");
  if (adresse.search || adresse.hash)
    return refus("porte une requête ou un fragment");
  adresse.hostname = adresse.hostname.toLowerCase().replace(/\.+$/, "");
  const nom = adresse.hostname;
  if (nom.startsWith("[") || isIP(nom) !== 0)
    return refus("est une adresse IP, pas un nom");
  if (!nom.includes(".")) return refus("n'a pas de nom de domaine");
  if (customUrlRefusal(adresse.href, new Set(), {}) !== null)
    return refus("vise un hôte que la politique réseau refuse");
  return { ok: true, adresse };
}

export const CHEMIN_MAX = 500;

/**
 * Un segment de chemin : les caractères permis d'une adresse, sans `?`, `#`, `\`, espace ni `;`.
 * Le point-virgule ouvre un paramètre de chemin, que Tomcat, Jetty ou Spring retirent avant de
 * résoudre `..` : `/..;/x` y remonte d'un niveau (revue de la PR 1411).
 */
const CHEMIN = /^(?:\/[A-Za-z0-9._~!$&'()*+,=:@%-]*)*$/;

/**
 * Le chemin que donne le modèle, s'il ne peut pas sortir de l'API : il commence par `/`, sans `..`
 * ni `.`, sans `//` ni `;`, sans `%2e`, `%2f`, `%5c`, `%00`, `%3b` ni `%25` (un point, une barre, un
 * caractère nul ou un point-virgule encodés, qu'un serveur décoderait, et un `%` encodé, qui en
 * cacherait un au second décodage), et chaque `%` suivi de deux chiffres hexadécimaux. Vide : la
 * racine de l'API. `null` : refusé.
 */
export function cheminLu(brut: unknown): string | null {
  if (brut === undefined || brut === null || brut === "") return "";
  if (typeof brut !== "string" || brut.length > CHEMIN_MAX) return null;
  if (!CHEMIN.test(brut) || brut.includes("//")) return null;
  if (/%(?:2e|2f|5c|00|3b|25)/i.test(brut) || /%(?![0-9A-Fa-f]{2})/.test(brut))
    return null;
  if (brut.split("/").some((segment) => segment === "." || segment === ".."))
    return null;
  return brut;
}

export const PARAMETRES_MAX = 20;
export const VALEUR_DE_PARAMETRE_MAX = 500;
const VALEURS_REPETEES_MAX = 10;
const NOM_DE_PARAMETRE = /^[A-Za-z0-9_.[\]-]{1,60}$/;

function valeurDeParametre(valeur: unknown): string | null {
  const texte =
    typeof valeur === "string"
      ? valeur
      : typeof valeur === "boolean" ||
          (typeof valeur === "number" && Number.isFinite(valeur))
        ? String(valeur)
        : null;
  return texte !== null && texte.length <= VALEUR_DE_PARAMETRE_MAX
    ? texte
    : null;
}

/**
 * Les paramètres de requête du modèle : un objet, 20 noms au plus, chaque valeur un texte, un nombre
 * ou un booléen (ou une liste de 10 au plus, pour un paramètre répété), 500 caractères au plus.
 * `null` : refusé.
 */
export function requeteLue(brute: unknown): [string, string][] | null {
  if (brute === undefined || brute === null) return [];
  if (typeof brute !== "object" || Array.isArray(brute)) return null;
  const paires = Object.entries(brute);
  if (paires.length > PARAMETRES_MAX) return null;
  const lues: [string, string][] = [];
  for (const [nom, valeur] of paires) {
    if (!NOM_DE_PARAMETRE.test(nom)) return null;
    const valeurs = Array.isArray(valeur) ? valeur : [valeur];
    if (valeurs.length === 0 || valeurs.length > VALEURS_REPETEES_MAX)
      return null;
    for (const une of valeurs) {
      const texte = valeurDeParametre(une);
      if (texte === null) return null;
      lues.push([nom, texte]);
    }
  }
  return lues;
}

export const ADRESSE_MAX = 2_000;

/**
 * L'adresse appelée : la base de la fiche, son chemin suivi de celui du modèle, puis les paramètres.
 * Vérifiée une fois composée : même origine que la base, et un chemin qui reste sous le sien.
 */
export function adresseDansLApi(
  base: URL,
  chemin: string,
  requete: readonly [string, string][],
): URL | null {
  const prefixe = base.pathname.replace(/\/+$/, "");
  const adresse = new URL(base.origin);
  adresse.pathname = `${prefixe}${chemin}` || "/";
  for (const [nom, valeur] of requete) adresse.searchParams.append(nom, valeur);
  if (adresse.origin !== base.origin) return null;
  if (
    adresse.pathname !== (prefixe || "/") &&
    !adresse.pathname.startsWith(`${prefixe}/`)
  )
    return null;
  if (adresse.href.length > ADRESSE_MAX) return null;
  return adresse;
}

// --- La limite publiée de chaque API ------------------------------------------------------------

export type Limite = { nombre: number; fenetreMs: number };

const UNITES: Readonly<Record<string, number>> = Object.freeze({
  s: 1_000,
  sec: 1_000,
  second: 1_000,
  seconde: 1_000,
  secondes: 1_000,
  mn: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hour: 3_600_000,
  heure: 3_600_000,
  heures: 3_600_000,
  j: 86_400_000,
  day: 86_400_000,
  jour: 86_400_000,
  jours: 86_400_000,
});

const LIMITE =
  /(\d[\d   ]{0,9})\s*(?:appels?|requ[êe]tes?|calls?|requests?|req\.?)?\s*(?:\/|par|per)\s*(?:une?\s+)?(?:(\d{1,4})\s*)?(secondes?|second|sec|s|minutes?|mins?|mn|heures?|hour|h|jours?|day|j)(?![\p{L}\p{N}])/iu;

/**
 * La limite publiée dans la fiche (`rate_limiting`, un texte libre) : « 7 appels / seconde »,
 * « 1000 requêtes/min par IP », « 30 requêtes par minute », « 850 req/5mins ». `null` quand elle
 * ne se lit pas : le plafond de 10 appels par seconde vaut seul.
 */
export function limiteLue(texte: unknown): Limite | null {
  if (typeof texte !== "string") return null;
  const trouvee = texte.slice(0, 500).match(LIMITE);
  if (!trouvee) return null;
  const nombre = Number((trouvee[1] ?? "").replace(/[\s  ]/g, ""));
  const fois = trouvee[2] === undefined ? 1 : Number(trouvee[2]);
  const unite = UNITES[(trouvee[3] ?? "").toLowerCase()];
  if (!Number.isInteger(nombre) || nombre < 1 || !unite || fois < 1)
    return null;
  return { nombre, fenetreMs: unite * fois };
}

/** Le plafond de l'instance vers un même hôte d'API, sous sa limite publiée (spec 29 §1). */
export const APPELS_PAR_SECONDE_PAR_HOTE = 10;
const ATTENTE_MAX_MS = 2_000;
const HISTOIRE_MAX = 1_000;
const HOTES_MAX = 500;
const appelsParHote = new Map<string, number[]>();

export function oublierLesAppelsAuxApi(): void {
  appelsParHote.clear();
}

/** Ce qu'il faut attendre avant le prochain appel vers `hote`, en millisecondes (0 : tout de suite). */
function attenteAvant(
  hote: string,
  limite: Limite | null,
  maintenant: number,
): number {
  const passes = appelsParHote.get(hote) ?? [];
  const fenetres: Limite[] = [
    { nombre: APPELS_PAR_SECONDE_PAR_HOTE, fenetreMs: 1_000 },
  ];
  // Une limite plus large que l'histoire gardée (« 100 000 par jour ») ne se compte pas : le plafond
  // par seconde reste.
  if (limite && limite.nombre <= HISTOIRE_MAX) fenetres.push(limite);
  let attente = 0;
  for (const { nombre, fenetreMs } of fenetres) {
    const dedans = passes.filter((quand) => maintenant - quand < fenetreMs);
    if (dedans.length < nombre) continue;
    const doyen = dedans[dedans.length - nombre] ?? maintenant;
    attente = Math.max(attente, fenetreMs - (maintenant - doyen));
  }
  return attente;
}

function noter(hote: string, maintenant: number): void {
  const passes = appelsParHote.get(hote) ?? [];
  passes.push(maintenant);
  while (
    passes.length > HISTOIRE_MAX ||
    (passes.length > 0 && maintenant - (passes[0] ?? 0) >= 86_400_000)
  )
    passes.shift();
  appelsParHote.delete(hote);
  appelsParHote.set(hote, passes);
  if (appelsParHote.size > HOTES_MAX) {
    const plusAncien = appelsParHote.keys().next().value;
    if (plusAncien !== undefined) appelsParHote.delete(plusAncien);
  }
}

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

async function prendrePlaceAupres(
  hote: string,
  limite: Limite | null,
  arret: AbortSignal | undefined,
): Promise<{ ok: true } | Echec> {
  let attente = attenteAvant(hote, limite, Date.now());
  if (attente > 0 && attente <= ATTENTE_MAX_MS) {
    await dormir(attente, arret);
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté avant de partir.", arretee: true };
    attente = attenteAvant(hote, limite, Date.now());
  }
  if (attente > 0)
    return {
      ok: false,
      raison: `La limite d'appels de cette API (${hote}) est atteinte sur ce déploiement : rien n'est parti. Réessayer dans ${Math.ceil(attente / 1_000)} s.`,
    };
  noter(hote, Date.now());
  return { ok: true };
}

// --- L'appel ------------------------------------------------------------------------------------

export type ReponseDeLApi =
  | { ok: true; statut: number; type: string; octets: Uint8Array }
  | Echec;

/** La clé de l'exploitant jointe à un appel (#878) : son en-tête, et le nom de sa variable. */
export type CleJointe = Readonly<{
  entetes: Readonly<Record<string, string>>;
  variable: string;
}>;

/**
 * Un GET vers `adresse`, déjà vérifiée par `adresseLueDansLaFiche` et `adresseDansLApi`, à l'adresse
 * IP vérifiée de son nom. Rend le corps d'une réponse 2xx ou d'un refus de la demande (4xx, hors 401,
 * 403 et 429) : l'API y dit ce qui ne va pas, et le modèle en a besoin pour corriger son appel. Une
 * redirection, un 401, un 403, un 429 ou une erreur du serveur sont des échecs, dits sans le corps.
 * `cle`, quand elle est jointe, ne passe que dans les en-têtes, avant `accept` et `host`, qu'elle ne
 * remplace pas.
 */
export async function lireAupresDeLApi(
  adresse: URL,
  accept: string,
  options: { arret?: AbortSignal; limite: Limite | null; cle?: CleJointe },
): Promise<ReponseDeLApi> {
  const { arret, limite, cle } = options;
  const nom = adresse.hostname;
  const place = await prendrePlaceAupres(nom, limite, arret);
  if (!place.ok) return place;
  const verifiee = await adresseVerifiee(nom, arret);
  if (!verifiee.ok) return verifiee;

  const cible = new URL(adresse.href);
  cible.hostname =
    verifiee.famille === 6 ? `[${verifiee.adresse}]` : verifiee.adresse;
  let response: Response;
  try {
    response = await fetch(cible, {
      method: "GET",
      headers: { ...cle?.entetes, accept, host: adresse.host },
      redirect: "manual",
      keepalive: false,
      tls: { serverName: nom },
      signal: delaiOuArret(DELAI_MS, arret),
    });
  } catch (error) {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté en route.", arretee: true };
    return {
      ok: false,
      raison:
        error instanceof Error && error.name === "TimeoutError"
          ? `L'API (${nom}) n'a pas répondu à temps.`
          : `L'API (${nom}) n'a pas pu être jointe, ou son certificat ne correspond pas à son nom.`,
      ...siConnexionPerdue(error, arret),
    };
  }

  const statut = response.status;
  if (response.type === "opaqueredirect" || (statut >= 300 && statut < 400)) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut,
      raison: `L'API (${nom}) a répondu par une redirection, qui n'est pas suivie : rien d'autre n'a été appelé. Vérifier le chemin dans sa documentation (get_api_doc).`,
    };
  }
  if (statut === 429) {
    const secondes = delaiAnnonce(response);
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut,
      raison:
        secondes === undefined
          ? `L'API (${nom}) limite les appels (429). Attendre une minute avant de réessayer ; rien n'a été réessayé.`
          : `L'API (${nom}) limite les appels (429). Attendre ${secondes} s avant de réessayer ; rien n'a été réessayé.`,
    };
  }
  if (statut === 401 || statut === 403) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut,
      raison: cle
        ? `L'API (${nom}) refuse la clé de l'exploitant (${statut}) : elle a pu expirer, être révoquée, ou ne pas être abonnée à cette API. L'exploitant la renouvelle (${cle.variable}).`
        : `L'API (${nom}) refuse l'accès (${statut}) : elle demande sans doute une clé ou une habilitation que sa fiche ne dit pas.`,
    };
  }
  if (statut >= 500 || statut < 200) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      statut,
      raison: `L'API (${nom}) a répondu par une erreur de son côté (${statut}). Réessayer plus tard.`,
    };
  }
  let octets: Uint8Array | null;
  try {
    octets = await octetsBornes(response);
  } catch (error) {
    if (arret?.aborted)
      return { ok: false, raison: "Arrêté en route.", arretee: true };
    return {
      ok: false,
      raison: `La réponse de l'API (${nom}) n'a pas pu être lue jusqu'au bout.`,
      ...siConnexionPerdue(error, arret),
    };
  }
  if (octets === null)
    return {
      ok: false,
      statut,
      raison: `La réponse de l'API (${nom}) dépasse 2 Mo : elle a été laissée de côté. Demander moins (des paramètres de pagination ou de filtre, voir get_api_doc).`,
    };
  return {
    ok: true,
    statut,
    type: (response.headers.get("content-type") ?? "").toLowerCase(),
    octets,
  };
}
