// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  CALDAV,
  child,
  children,
  DAV,
  type DavResponse,
  found,
  hrefIn,
  hrefsIn,
  multistatus,
  parseXml,
  xmlEscape,
} from "./caldav-xml";
import { siStatutPassager } from "./transient";

/**
 * Les échanges CalDAV (#1051) : découverte, agendas, événements, lecture et dépôt d'un objet.
 *
 * UNE SEULE ORIGINE. L'accès de la personne part en Basic vers l'origine de `AGENDA_CALDAV_URL`, et
 * nulle part ailleurs : une redirection n'est suivie que vers la même origine (`/.well-known/caldav`
 * vers `/dav/caldav` chez OX), trois fois au plus ; un principal ou un dossier d'agendas sur un
 * autre hôte est refusé. Aucun cookie n'est gardé.
 *
 * DES BORNES. Chaque requête a son délai (20 secondes), chaque corps sa taille (4 Mo), chaque
 * lecture son nombre d'objets. Un appel arrêté (Stop) coupe une lecture ; une écriture partie va à
 * son terme, car on ne saurait plus si elle a eu lieu.
 *
 * RIEN DU SERVEUR DANS LES PHRASES. Les échecs disent un statut HTTP ou une cause écrite ici, jamais
 * le corps d'une réponse.
 */

export const DELAI_MS = 20_000;
export const MAX_OCTETS = 4 * 1024 * 1024;
export const MAX_OBJETS = 1_000;
const MAX_REDIRECTIONS = 3;

export type Connexion = {
  /** L'adresse de la configuration : son origine est la seule où part l'accès. */
  base: URL;
  /** `Basic …`, jamais écrit ailleurs que dans l'en-tête. */
  autorisation: string;
  /** L'arrêt du tour : coupe une lecture, jamais une écriture. */
  signal?: AbortSignal;
  /** Pour les tests. */
  fetch?: typeof fetch;
};

export type GenreEchec =
  | "acces"
  | "droits"
  | "introuvable"
  | "redirection"
  | "reseau"
  | "delai"
  | "annule"
  | "taille"
  | "reponse";

export class EchecCalDav extends Error {
  constructor(
    readonly genre: GenreEchec,
    message: string,
    readonly statut?: number,
  ) {
    super(message);
    this.name = "EchecCalDav";
  }
}

export function autorisationBasic(identifiant: string, secret: string) {
  return `Basic ${Buffer.from(`${identifiant}:${secret}`, "utf8").toString("base64")}`;
}

type Reponse = { status: number; headers: Headers; body: string; url: URL };

async function corpsBorne(response: Response): Promise<string> {
  const lecteur = response.body?.getReader();
  if (!lecteur) return "";
  const morceaux: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_OCTETS) {
      await lecteur.cancel().catch(() => {});
      throw new EchecCalDav(
        "taille",
        `La réponse de l'agenda dépasse ${MAX_OCTETS / 1024 / 1024} Mo.`,
      );
    }
    morceaux.push(value);
  }
  return Buffer.concat(morceaux).toString("utf8");
}

/** L'échec d'un appel ou de la lecture de son corps : arrêté, trop lent, ou la connexion perdue. */
function echecDeTransport(
  cx: Connexion,
  ecriture: boolean,
  delai: AbortSignal,
): EchecCalDav {
  if (!ecriture && cx.signal?.aborted)
    return new EchecCalDav("annule", "La lecture de l'agenda a été arrêtée.");
  if (delai.aborted)
    return new EchecCalDav(
      "delai",
      `L'agenda n'a pas répondu dans les ${DELAI_MS / 1000} secondes.`,
    );
  return new EchecCalDav(
    "reseau",
    "La connexion à l'agenda a échoué (serveur injoignable ou connexion chiffrée impossible).",
  );
}

export async function requete(
  cx: Connexion,
  methode: string,
  adresse: URL,
  options: {
    depth?: "0" | "1";
    corps?: string;
    type?: string;
    entetes?: Record<string, string>;
    ecriture?: boolean;
  } = {},
): Promise<Reponse> {
  const appeler = cx.fetch ?? fetch;
  let url = adresse;
  for (let tour = 0; tour <= MAX_REDIRECTIONS; tour++) {
    if (url.origin !== cx.base.origin)
      throw new EchecCalDav(
        "redirection",
        "L'agenda renvoie vers une autre adresse que celle de la configuration : rien n'y a été envoyé.",
      );
    if (!options.ecriture && cx.signal?.aborted)
      throw new EchecCalDav("annule", "La lecture de l'agenda a été arrêtée.");
    const delai = AbortSignal.timeout(DELAI_MS);
    const signal =
      !options.ecriture && cx.signal
        ? AbortSignal.any([delai, cx.signal])
        : delai;
    let response: Response;
    try {
      response = await appeler(url, {
        method: methode,
        redirect: "manual",
        signal,
        headers: {
          Authorization: cx.autorisation,
          ...(options.depth !== undefined ? { Depth: options.depth } : {}),
          ...(options.corps !== undefined
            ? {
                "Content-Type":
                  options.type ?? "application/xml; charset=utf-8",
              }
            : {}),
          ...options.entetes,
        },
        ...(options.corps !== undefined ? { body: options.corps } : {}),
      });
    } catch {
      throw echecDeTransport(cx, options.ecriture === true, delai);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      if (!location || options.ecriture)
        throw new EchecCalDav(
          "redirection",
          `L'agenda a répondu par une redirection (${response.status}), qui n'a pas été suivie.`,
          response.status,
        );
      url = new URL(location, url);
      continue;
    }
    // #1771 : un corps coupé, un délai ou un arrêt pendant sa lecture se classe comme pendant l'appel.
    let body: string;
    try {
      body = await corpsBorne(response);
    } catch (error) {
      if (error instanceof EchecCalDav) throw error;
      throw echecDeTransport(cx, options.ecriture === true, delai);
    }
    return { status: response.status, headers: response.headers, body, url };
  }
  throw new EchecCalDav(
    "redirection",
    "L'agenda a répondu par trop de redirections.",
  );
}

function refusSiAcces(reponse: Reponse) {
  if (reponse.status === 401)
    throw new EchecCalDav(
      "acces",
      "L'agenda a refusé l'accès de cette personne (identifiant ou secret refusé, révoqué ou expiré).",
      401,
    );
}

function multistatusOuEchec(reponse: Reponse, quoi: string): DavResponse[] {
  refusSiAcces(reponse);
  if (reponse.status === 403)
    throw new EchecCalDav(
      "droits",
      `L'agenda refuse ${quoi} à cette personne (403).`,
      403,
    );
  if (reponse.status === 404)
    throw new EchecCalDav(
      "introuvable",
      `L'agenda ne trouve pas ${quoi}.`,
      404,
    );
  if (reponse.status !== 207)
    throw new EchecCalDav(
      "reponse",
      `L'agenda a répondu ${reponse.status} pour ${quoi}.`,
      reponse.status,
    );
  const lu = multistatus(reponse.body);
  if (!lu)
    throw new EchecCalDav(
      "reponse",
      `L'agenda a rendu une réponse illisible pour ${quoi}.`,
    );
  return lu;
}

const PROPFIND_PRINCIPAL = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`;

const PROPFIND_DOSSIER = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/><c:calendar-user-address-set/></d:prop></d:propfind>`;

const PROPFIND_AGENDAS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/></d:prop></d:propfind>`;

/** Une adresse résolue contre la réponse, et seulement à la même origine. */
function memeOrigine(cx: Connexion, href: string, contre: URL): URL {
  let url: URL;
  try {
    url = new URL(href, contre);
  } catch {
    throw new EchecCalDav("reponse", "L'agenda a rendu une adresse illisible.");
  }
  if (url.origin !== cx.base.origin)
    throw new EchecCalDav(
      "redirection",
      "L'agenda désigne une autre adresse que celle de la configuration : rien n'y a été envoyé.",
    );
  url.hash = "";
  url.search = "";
  return url;
}

export type Decouverte = {
  principal: URL;
  dossier: URL;
  /** Les adresses `mailto:` de la personne selon le serveur (RFC 6638), en minuscules. */
  adresses: string[];
};

/** Le principal de la personne, puis son dossier d'agendas (RFC 6764 et 4791). */
export async function decouvrir(cx: Connexion): Promise<Decouverte> {
  const candidats: URL[] = [];
  if (cx.base.pathname !== "/") candidats.push(new URL(cx.base));
  candidats.push(new URL("/.well-known/caldav", cx.base));
  candidats.push(new URL("/", cx.base));
  let principal: URL | undefined;
  // Escouade (#1974) : le serveur en panne (5xx) n'accuse pas la configuration, et se relance.
  let panne: number | undefined;
  for (const candidat of candidats) {
    const reponse = await requete(cx, "PROPFIND", candidat, {
      depth: "0",
      corps: PROPFIND_PRINCIPAL,
    });
    refusSiAcces(reponse);
    if (siStatutPassager(reponse.status).transient) panne = reponse.status;
    if (reponse.status !== 207) continue;
    const lu = multistatus(reponse.body);
    const href = lu?.flatMap((r) => {
      const h = hrefIn(found(r, DAV, "current-user-principal"));
      return h ? [h] : [];
    })[0];
    if (href) {
      principal = memeOrigine(cx, href, reponse.url);
      break;
    }
  }
  if (!principal && panne !== undefined)
    throw new EchecCalDav(
      "reponse",
      `L'agenda a répondu ${panne} pour le compte de cette personne.`,
      panne,
    );
  if (!principal)
    throw new EchecCalDav(
      "reponse",
      "L'agenda n'a pas désigné le compte de cette personne (current-user-principal) : AGENDA_CALDAV_URL ne mène peut-être pas au service CalDAV.",
    );
  const reponse = await requete(cx, "PROPFIND", principal, {
    depth: "0",
    corps: PROPFIND_DOSSIER,
  });
  const lu = multistatusOuEchec(reponse, "le compte de cette personne");
  let dossier: URL | undefined;
  const adresses: string[] = [];
  for (const r of lu) {
    const home = hrefIn(found(r, CALDAV, "calendar-home-set"));
    if (home && !dossier) dossier = memeOrigine(cx, home, reponse.url);
    for (const href of hrefsIn(found(r, CALDAV, "calendar-user-address-set"))) {
      if (/^mailto:/i.test(href))
        adresses.push(
          decodeURIComponent(href.replace(/^mailto:/i, ""))
            .trim()
            .toLowerCase(),
        );
    }
  }
  if (!dossier)
    throw new EchecCalDav(
      "reponse",
      "L'agenda n'a pas désigné le dossier des agendas de cette personne (calendar-home-set).",
    );
  return { principal, dossier, adresses };
}

export type Agenda = {
  /** Le nom court donné au modèle : le chemin sous le dossier des agendas. */
  id: string;
  url: URL;
  nom: string;
  /** Les événements se lisent. */
  lecture: boolean;
  /** Créer un événement est permis ; null quand le serveur ne dit pas ses droits. */
  ecriture: boolean | null;
  /** Seules les disponibilités se lisent (`read-free-busy` sans `read`). */
  disponibilitesSeules: boolean;
};

const PRIVILEGES_D_ECRITURE = new Set(["all", "write", "bind"]);

/** Les agendas d'événements du dossier de la personne. */
export async function agendas(cx: Connexion, dossier: URL): Promise<Agenda[]> {
  const reponse = await requete(cx, "PROPFIND", dossier, {
    depth: "1",
    corps: PROPFIND_AGENDAS,
  });
  const lu = multistatusOuEchec(reponse, "la liste des agendas");
  const trouves: Agenda[] = [];
  for (const r of lu) {
    let url: URL;
    try {
      url = memeOrigine(cx, r.href, reponse.url);
    } catch {
      continue;
    }
    if (url.pathname.replace(/\/$/, "") === dossier.pathname.replace(/\/$/, ""))
      continue;
    const type = found(r, DAV, "resourcetype");
    if (!child(type, CALDAV, "calendar")) continue;
    const composants = found(r, CALDAV, "supported-calendar-component-set");
    if (
      composants &&
      !children(composants, CALDAV, "comp").some(
        (c) => c.attrs.name?.toUpperCase() === "VEVENT",
      )
    )
      continue;
    if (!url.pathname.startsWith(dossier.pathname)) continue;
    let id: string;
    try {
      id = decodeURIComponent(
        url.pathname.slice(dossier.pathname.length).replace(/\/$/, ""),
      );
    } catch {
      continue;
    }
    if (!id) continue;
    // Une collection : sans « / » final, un objet déposé viserait le dossier parent (#1051).
    if (!url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`;
    const privileges = found(r, DAV, "current-user-privilege-set");
    let lecture = true;
    let ecriture: boolean | null = null;
    let disponibilitesSeules = false;
    if (privileges) {
      const noms = new Set(
        children(privileges, DAV, "privilege").flatMap((p) =>
          p.children.map((c) =>
            c.ns === CALDAV ? `caldav:${c.name}` : c.ns === DAV ? c.name : "",
          ),
        ),
      );
      lecture = noms.has("read") || noms.has("all");
      ecriture = [...PRIVILEGES_D_ECRITURE].some((n) => noms.has(n));
      disponibilitesSeules = !lecture && noms.has("caldav:read-free-busy");
    }
    const nom = found(r, DAV, "displayname")?.text.trim() || id;
    trouves.push({ id, url, nom, lecture, ecriture, disponibilitesSeules });
  }
  return trouves;
}

/** `20261219T230000Z` : la forme des bornes CalDAV. */
export function dateCalDav(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

export type Objet = { href: string; url: URL; etag?: string; ics: string };

/** Les objets d'un agenda qui ont une occurrence dans [debut, fin[ (`calendar-query`). */
export async function objets(
  cx: Connexion,
  agenda: URL,
  debut: number,
  fin: number,
): Promise<Objet[]> {
  const corps = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${dateCalDav(debut)}" end="${dateCalDav(fin)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
  const reponse = await requete(cx, "REPORT", agenda, { depth: "1", corps });
  return objetsDe(cx, reponse, "les événements de cet agenda");
}

/**
 * #1330 : les disponibilités d'un agenda dont la personne n'a que `read-free-busy` (RFC 4791, 7.10,
 * `free-busy-query`). Le serveur rend un objet iCalendar (200, `text/calendar`) qui ne porte que des
 * périodes occupées, jamais un événement : `caldav-ics.ts` (`lireDisponibilites`) le lit.
 *
 * `null` quand le serveur ne les donne pas (refus, absence, réponse inattendue) : la disponibilité y
 * est alors inconnue, jamais libre. Un accès refusé (401), un délai, une coupure ou un arrêt restent
 * des échecs de tout l'appel, comme pour une lecture d'événements.
 */
export async function disponibilites(
  cx: Connexion,
  agenda: URL,
  debut: number,
  fin: number,
): Promise<string | null> {
  const corps = `<?xml version="1.0" encoding="utf-8"?>
<c:free-busy-query xmlns:c="urn:ietf:params:xml:ns:caldav"><c:time-range start="${dateCalDav(debut)}" end="${dateCalDav(fin)}"/></c:free-busy-query>`;
  const reponse = await requete(cx, "REPORT", agenda, { depth: "1", corps });
  refusSiAcces(reponse);
  return reponse.status === 200 ? reponse.body : null;
}

function objetsDe(cx: Connexion, reponse: Reponse, quoi: string): Objet[] {
  const lu = multistatusOuEchec(reponse, quoi);
  if (lu.length > MAX_OBJETS)
    throw new EchecCalDav(
      "taille",
      `L'agenda a rendu plus de ${MAX_OBJETS} événements : demandez une période plus courte.`,
    );
  const trouves: Objet[] = [];
  for (const r of lu) {
    const ics = found(r, CALDAV, "calendar-data")?.text;
    if (!ics?.trim()) continue;
    const etag = found(r, DAV, "getetag")?.text.trim();
    trouves.push({
      href: r.href,
      url: memeOrigine(cx, r.href, reponse.url),
      ...(etag ? { etag } : {}),
      ics,
    });
  }
  return trouves;
}

/** Les objets d'un agenda qui portent cet UID (RFC 4791, 9.7.5). */
export async function objetsDeUid(
  cx: Connexion,
  agenda: URL,
  uid: string,
): Promise<Objet[]> {
  const corps = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:prop-filter name="UID"><c:text-match collation="i;octet">${xmlEscape(uid)}</c:text-match></c:prop-filter></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
  const reponse = await requete(cx, "REPORT", agenda, { depth: "1", corps });
  return objetsDe(cx, reponse, "cet événement");
}

/** Lire un objet. `null` s'il n'existe pas. */
export async function lireObjetDav(
  cx: Connexion,
  url: URL,
): Promise<{ ics: string; etag?: string } | null> {
  const reponse = await requete(cx, "GET", url, {
    entetes: { Accept: "text/calendar" },
  });
  refusSiAcces(reponse);
  if (reponse.status === 404) return null;
  if (reponse.status !== 200)
    throw new EchecCalDav(
      "reponse",
      `L'agenda a répondu ${reponse.status} à la relecture de l'événement.`,
      reponse.status,
    );
  const etag = reponse.headers.get("etag") ?? undefined;
  return { ics: reponse.body, ...(etag ? { etag } : {}) };
}

export type Depot =
  | { cree: true; etag?: string }
  | {
      cree: false;
      raison: "existe" | "uid" | "droits" | "acces" | "condition" | "autre";
      statut: number;
      /** La précondition CalDAV que le serveur nomme (`max-date-time`…), pour `condition`. */
      condition?: string;
    };

/**
 * La précondition CalDAV qu'une réponse d'erreur nomme (`<D:error><C:max-date-time/></D:error>`,
 * RFC 4791, 5.3.2.1), ou `undefined`. Un nom de 64 caractères au plus, lettres, chiffres et tirets.
 */
function preconditionCalDav(corps: string): string | undefined {
  const racine = parseXml(corps);
  if (!racine || racine.ns !== DAV || racine.name !== "error") return undefined;
  const nom = racine.children.find((c) => c.ns === CALDAV)?.name;
  return nom && /^[a-z0-9-]{1,64}$/i.test(nom) ? nom : undefined;
}

/**
 * Déposer un objet NOUVEAU : `If-None-Match: *`, toujours. Un objet déjà là (une reprise) n'est
 * jamais écrasé, et le serveur ne renvoie donc aucune invitation.
 */
export async function deposer(
  cx: Connexion,
  url: URL,
  ics: string,
): Promise<Depot> {
  const reponse = await requete(cx, "PUT", url, {
    corps: ics,
    type: "text/calendar; charset=utf-8",
    entetes: { "If-None-Match": "*" },
    ecriture: true,
  });
  if (reponse.status === 201 || reponse.status === 204) {
    const etag = reponse.headers.get("etag") ?? undefined;
    return { cree: true, ...(etag ? { etag } : {}) };
  }
  if (reponse.status === 412)
    return { cree: false, raison: "existe", statut: 412 };
  if (reponse.status === 401)
    return { cree: false, raison: "acces", statut: 401 };
  if (reponse.status === 403 || reponse.status === 409) {
    /*
     * RFC 4791, 5.3.2.1 : une précondition que le serveur nomme. `no-uid-conflict`, un UID déjà
     * présent sous une autre ressource ; une autre (`max-date-time`, `max-attendees-per-instance`,
     * `valid-calendar-data`…) refuse CETTE entrée, pas l'agenda : ce n'est pas un manque de droits.
     */
    const condition = preconditionCalDav(reponse.body);
    if (condition === "no-uid-conflict")
      return { cree: false, raison: "uid", statut: reponse.status };
    if (condition)
      return {
        cree: false,
        raison: "condition",
        statut: reponse.status,
        condition,
      };
    // Un 403 sans précondition : le serveur refuse d'écrire dans cet agenda.
    if (reponse.status === 403)
      return { cree: false, raison: "droits", statut: 403 };
  }
  return { cree: false, raison: "autre", statut: reponse.status };
}
