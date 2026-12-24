// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#550) : le mandataire de sortie des ordinateurs des collègues IA.
 *
 * Dans la composition (`docker-compose.yml`), les ordinateurs sont sur un réseau Docker `internal`
 * à passerelle isolée (`ordinateurs`) : pas de route vers l'extérieur, pas de résolution des noms
 * extérieurs, pas d'accès à l'hôte. Une connexion directe du terminal (`curl --noproxy '*'`, socket
 * brute), que le filtre du poste ne voit pas, n'a donc nulle part où aller. Le seul chemin vers
 * l'extérieur est ce service, à cheval sur ce réseau et un réseau ordinaire, et il n'admet que les
 * hôtes que l'exploitant nomme dans `SORTIE_HOTES`.
 *
 * C'est le filtre du poste lui-même (`egress.ts`), lancé dans la même image, avec une seule politique
 * tirée de `SORTIE_HOTES` et en écoute sur le réseau : il garde le refus de toujours (métadonnées du
 * nuage, lien local), la résolution vérifiée et la connexion à l'adresse vérifiée, et il enchaîne vers
 * le proxy de l'administration quand `egress.env` en nomme un (`EGRESS_PROXY_DEFAULT`). Un nom admis
 * n'y mène qu'à l'internet public, ou à une adresse que la liste écrit (`gardeDesAdresses`).
 *
 * Il sert aussi la résolution des noms aux ordinateurs (`GET /resoudre?nom=`), que le réseau interne ne
 * leur donne plus, mais seulement d'un nom que l'exploitant a nommé (tous sous `*`) : un autre nom ne
 * part pas en requête DNS.
 *
 * Escouade (#982) : sur ses voies de mandataire aussi (CONNECT, HTTP en adresse absolue), il juge un
 * nom avant de le résoudre (`judgeNamesBeforeResolving`). Un nom que `SORTIE_HOTES` refuse quelles que
 * soient ses adresses est refusé sans requête DNS : aucune entrée ne le nomme, et aucune adresse ni
 * plage de la liste n'ouvre ce port. C'est ce qui ferme la fuite d'une donnée par le DNS. La règle ne
 * change pas : une adresse ou une plage écrite admet aussi un nom qui s'y résout, sur ses ports, et un
 * tel nom est donc résolu pour être jugé, comme tout nom sous `*` (la limite de #999).
 *
 * Escouade (#1000) : aucune requête ne le fait tomber. Une requête qu'il ne lit pas reçoit un 400, et
 * le processus reste debout. Un nom qui ne s'écrit pas comme un nom d'hôte (`isHostName` : un octet
 * nul, un caractère de contrôle, une espace, une étiquette vide ou trop longue) n'est ni jugé, ni
 * résolu, ni joint, ni écrit au journal, sur aucune voie.
 *
 * C'est un plafond du déploiement, pas la politique d'un collègue IA : la liste de l'écran Réseau
 * (#176), poussée à chaque ordinateur, décide toujours ce que chaque collègue IA joint. Un site doit
 * être dans les deux.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { publicInternetRanges } from "../../shared/internet-public";
import {
  domainNamedBy,
  type EgressPolicy,
  type EgressRule,
  egressDecision,
  isHostName,
  parseEgressRules,
  setEgressPolicy,
  startEgressFilter,
} from "./egress";

/** Le port du mandataire, celui de l'usage (Squid). */
export const SORTIE_PORT_PAR_DEFAUT = 3128;

/** Le nom sous lequel sa politique est tenue par le filtre. */
const POLITIQUE = "sortie";

export type SortieHotes =
  | {
      ok: true;
      policy: EgressPolicy;
      /** `*` : tout l'internet public, jamais une adresse privée ou réservée. */
      toutPublic: boolean;
      /** Les entrées telles que l'exploitant les a écrites, pour le journal. */
      entrees: string[];
    }
  | { ok: false; erreur: string };

const SYNTAXE =
  "écrivez un nom (albert.api.etalab.gouv.fr, qui admet aussi les noms en dessous), " +
  "*.gouv.fr pour les seuls noms en dessous, une adresse (172.20.0.5:8000, de préférence seule et avec son port) ou une plage, " +
  "chacun suivi s'il le faut d'un port (:443) ou d'une suite de ports (:8000-8100), " +
  "ou * pour tout l'internet public";

function portsValides(ports: string): boolean {
  const lus = ports.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
  if (!lus) return false;
  const bas = Number(lus[1]);
  const haut = lus[2] === undefined ? bas : Number(lus[2]);
  return bas >= 1 && haut <= 65535 && bas <= haut;
}

function regle(candidate: {
  type: "domain" | "cidr";
  value: string;
  ports?: string;
}): EgressRule | null {
  if (candidate.ports !== undefined && !portsValides(candidate.ports))
    return null;
  const lue = parseEgressRules([candidate]);
  return lue.ok ? (lue.rules[0] ?? null) : null;
}

/**
 * Une entrée de `SORTIE_HOTES` en règle du filtre, ou rien si elle ne se lit pas. Même écriture que
 * les règles de l'écran Réseau, par le même code (`parseEgressRules`) : un nom couvre aussi les noms
 * en dessous, `*.nom` les seuls noms en dessous. Un port se met après le dernier deux-points ; une
 * adresse IPv6 suivie d'un port s'écrit entre crochets.
 */
export function regleDeSortie(entree: string): EgressRule | null {
  // Une adresse ou une plage sans port, IPv6 comprise.
  const plage = regle({ type: "cidr", value: entree });
  if (plage) return plage;
  // Une adresse ou une plage IPv6 entre crochets, suivie de son port.
  const crochets = entree.match(/^\[([^\]]+)\]:([^:]+)$/);
  if (crochets)
    return regle({
      type: "cidr",
      value: crochets[1] as string,
      ports: crochets[2] as string,
    });
  // Un nom, ou une adresse ou une plage IPv4, éventuellement suivi de son port.
  const avecPort = entree.match(/^([^:[\]]+):([^:]+)$/);
  const hote = avecPort ? (avecPort[1] as string) : entree;
  const ports = avecPort ? (avecPort[2] as string) : undefined;
  const plageAvecPort = regle({
    type: "cidr",
    value: hote,
    ...(ports ? { ports } : {}),
  });
  if (plageAvecPort) return plageAvecPort;
  // Un nom dont le dernier mot n'est fait que de chiffres n'en est pas un : c'est un port isolé par une
  // virgule (`site.fr:443,8443`) ou une adresse incomplète (`10.0.0`).
  if (/(^|\.)\d+$/.test(hote)) return null;
  return regle({ type: "domain", value: hote, ...(ports ? { ports } : {}) });
}

/**
 * `SORTIE_HOTES` en politique du filtre : une liste d'autorisation, vide quand la variable est absente
 * ou vide. Les entrées se séparent par des virgules ou des espaces. Une entrée illisible refuse le
 * démarrage : un mandataire qui en ignorerait une fermerait sans le dire ce que l'exploitant a ouvert.
 */
export function lireSortieHotes(raw: string | undefined): SortieHotes {
  const entrees = (raw ?? "")
    .split(/[\s,]+/)
    .map((entree) => entree.trim())
    .filter(Boolean);
  const rules: EgressRule[] = [];
  let toutPublic = false;
  for (const entree of entrees) {
    if (entree === "*") {
      toutPublic = true;
      continue;
    }
    const lue = regleDeSortie(entree);
    if (!lue)
      return {
        ok: false,
        erreur: `« ${entree} » ne se lit pas dans SORTIE_HOTES : ${SYNTAXE}.`,
      };
    rules.push(lue);
  }
  if (toutPublic)
    rules.push(
      ...publicInternetRanges().map(
        (value): EgressRule => ({ type: "cidr", value }),
      ),
    );
  return {
    ok: true,
    policy: { mode: "allowlist_only", rules },
    toutPublic,
    entrees,
  };
}

/** Ce que le mandataire admet, en une phrase pour son journal. */
export function ceQuiEstAdmis(
  admis: Extract<SortieHotes, { ok: true }>,
): string {
  if (admis.entrees.length === 0)
    return "rien : SORTIE_HOTES est vide, et les ordinateurs des collègues IA ne joignent aucun site.";
  return admis.entrees
    .map((entree) =>
      entree === "*"
        ? "* (tout l'internet public, sans adresse privée)"
        : entree,
    )
    .join(", ");
}

/**
 * L'hôte du SearXNG du déploiement (`SEARXNG_URL`, la variable que le serveur lit), en forme
 * canonique, ou null. Le filtre du poste le refuse à un collègue IA, par son nom et par ses adresses
 * (#112) ; mais derrière le mandataire, le poste ne sait plus résoudre ce nom, et ne le refuserait
 * plus que par son nom. Le mandataire, qui résout lui-même, le refuse donc aussi, des deux façons,
 * même nommé dans `SORTIE_HOTES` ou couvert par l'une de ses plages.
 */
export function serviceRefuse(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const hote = new URL(raw.trim()).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.+$/, "");
    return hote || null;
  } catch {
    return null;
  }
}

/** Ce que dit un refus de la garde des adresses, et ce que le journal conseille alors. */
const MOTIF_GARDE = "un nom de SORTIE_HOTES ne mène qu'à l'internet public";
const CONSEIL_GARDE =
  "Le nom est déjà admis : pour ouvrir ce service, l'exploitant écrit aussi son adresse dans SORTIE_HOTES, seule et avec son port (172.20.0.5:8000), plutôt qu'une plage, qu'il ouvrirait en entier à tous les ordinateurs.";

/**
 * La garde des adresses (revue de la PR 553, décision du pilote) : après résolution, une adresse
 * privée, de bouclage, de lien local ou réservée, celles des services de la composition comprises, est
 * refusée, quel que soit le nom admis. Seule exception : une adresse ou une plage que `SORTIE_HOTES`
 * écrit en toutes lettres (`mcp-interne 172.20.0.5`), sur ses ports.
 *
 * Sans elle, un nom admis par son écriture menait où qu'il se résolve : vers la boucle locale, vers
 * les services du réseau ordinaire où `sortie` est aussi, ou vers une adresse interne qu'un nom admis
 * répondrait au poste puis au mandataire (*DNS rebinding*), sous toute liste qui n'était pas `*`.
 *
 * Une adresse passe quand elle est dans l'internet public (les plages de #112) ou dans une règle de
 * plage de la liste : la même décision que celle du filtre, donc sous toutes les écritures d'une
 * adresse (IPv4 mappée, NAT64).
 */
export function gardeDesAdresses(
  admis: Extract<SortieHotes, { ok: true }>,
): (connexion: {
  host: string;
  port: number;
  addresses: readonly string[];
}) => string | null {
  const plafond: EgressPolicy = {
    mode: "allowlist_only",
    rules: [
      ...publicInternetRanges().map(
        (value): EgressRule => ({ type: "cidr", value }),
      ),
      ...admis.policy.rules.filter((rule) => rule.type === "cidr"),
    ],
  };
  return ({ host, port, addresses }) => {
    const hors = addresses.find(
      (adresse) => !egressDecision(plafond, adresse, port).allowed,
    );
    return hors === undefined
      ? null
      : `${host} se résout en ${hors}, une adresse privée ou réservée : ${MOTIF_GARDE}, ou à une adresse ou une plage que la liste écrit.`;
  };
}

type Resolveur = (nom: string) => Promise<string[]>;

const resolveurDuSysteme: Resolveur = async (nom) => {
  const { lookup } = await import("node:dns/promises");
  return (await lookup(nom, { all: true })).map((entry) => entry.address);
};

function json(response: ServerResponse, status: number, body: unknown) {
  response
    .writeHead(status, { "content-type": "application/json; charset=utf-8" })
    .end(JSON.stringify(body));
}

/**
 * Les deux routes du mandataire, hors proxy : sa santé, et la résolution d'un nom pour un ordinateur
 * (`resolverThroughSortie`, côté poste). Un nom que l'exploitant n'a pas nommé n'est pas résolu, et sa
 * demande est écrite au journal comme un refus.
 */
export function routesDeSortie(
  admis: Extract<SortieHotes, { ok: true }>,
  options: {
    resoudre?: Resolveur;
    journal?: (ligne: string) => void;
  } = {},
) {
  const resoudre = options.resoudre ?? resolveurDuSysteme;
  const journal = options.journal ?? ((ligne: string) => console.log(ligne));
  return async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://sortie.invalid");
    } catch {
      /*
       * Escouade (#1000) : une cible que `URL` ne lit pas (`http://a%00b.exemple.fr/`, `//a%00b/`, un
       * port au-delà de 65535) n'est pas une route, et le filtre lui répond 400. L'erreur, levée ici
       * sans que rien la rattrape, arrêtait le processus, et la sortie de tous les ordinateurs avec lui.
       */
      return false;
    }
    if (request.method !== "GET") return false;
    if (url.pathname === "/sante") {
      response.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return true;
    }
    if (url.pathname !== "/resoudre") return false;
    const demande = url.searchParams.get("nom") ?? "";
    // Escouade (#1000) : un nom qui ne s'écrit pas comme un nom d'hôte (un octet nul, un caractère de
    // contrôle, une espace, une étiquette vide ou de plus de 63 octets) n'est ni résolu ni écrit au
    // journal, même sous un suffixe admis (`x.attaquant.test%00.admis.exemple.fr`).
    if (isIP(demande) !== 0 || !isHostName(demande)) {
      json(response, 400, { erreur: "Nommez un hôte : /resoudre?nom=…" });
      return true;
    }
    const nom = demande.toLowerCase().replace(/\.$/, "");
    if (!admis.toutPublic && !domainNamedBy(admis.policy, nom)) {
      journal(
        `sortie : résolution refusée pour ${nom}, absent de SORTIE_HOTES.`,
      );
      json(response, 404, {
        erreur: `${nom} n'est pas dans SORTIE_HOTES : ce mandataire ne le résout pas.`,
      });
      return true;
    }
    const adresses = await resoudre(nom).catch(() => [] as string[]);
    if (adresses.length === 0) {
      json(response, 404, { erreur: `${nom} ne se résout pas.` });
      return true;
    }
    json(response, 200, { nom, adresses });
    return true;
  };
}

/** `SORTIE_PORT`, ou le port de l'usage ; autre chose refuse le démarrage. */
export function portDeSortie(raw: string | undefined): number | null {
  if (!raw?.trim()) return SORTIE_PORT_PAR_DEFAUT;
  const port = Number(raw.trim());
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

/** Démarrer le mandataire. Rend son port, ou la raison pour laquelle il ne démarre pas. */
export async function demarrerSortie(
  env: Record<string, string | undefined>,
  options: {
    journal?: (ligne: string) => void;
    resoudre?: Resolveur;
    /** Pour les tests : 0 prend un port libre. */
    port?: number;
    /** Pour les tests : les échéances d'un tunnel (#1020), celles du filtre sinon. */
    echeances?: {
      tunnelIdleMs: number;
      tunnelClosingMs: number;
      upstreamAnswerMs: number;
    };
  } = {},
): Promise<{ ok: true; port: number } | { ok: false; erreur: string }> {
  const journal = options.journal ?? ((ligne: string) => console.log(ligne));
  const admis = lireSortieHotes(env.SORTIE_HOTES);
  if (!admis.ok) return { ok: false, erreur: admis.erreur };
  const port = options.port ?? portDeSortie(env.SORTIE_PORT);
  if (port === null)
    return {
      ok: false,
      erreur: `SORTIE_PORT vaut « ${env.SORTIE_PORT} » : écrivez un port, de 1 à 65535.`,
    };
  const service = serviceRefuse(env.SEARXNG_URL);
  setEgressPolicy(
    POLITIQUE,
    service ? { ...admis.policy, refusedServices: [service] } : admis.policy,
  );
  const filtre = await startEgressFilter({
    // Le mandataire sort lui-même, ou par le proxy de l'administration : jamais par un autre mandataire.
    env: { ...env, SORTIE_URL: undefined },
    port,
    listenHost: env.SORTIE_ECOUTE?.trim() || "0.0.0.0",
    onRefusal: ({ host, port: portVise, reason }) =>
      journal(
        `sortie : connexion refusée vers ${isIP(host) === 6 ? `[${host}]` : host}:${portVise}. ${reason} ${reason.includes(MOTIF_GARDE) ? CONSEIL_GARDE : "Pour l'ouvrir, l'exploitant l'ajoute à SORTIE_HOTES."}`,
      ),
    checkAddresses: gardeDesAdresses(admis),
    // Escouade (#982) : sur chaque voie, un nom que la liste refuse quelles que soient ses adresses est
    // refusé sans requête DNS. Un nom qu'une adresse ou une plage de la liste pourrait admettre sur ce
    // port (tout nom sous `*`) est résolu pour être jugé : il part au DNS même s'il est refusé ensuite.
    // C'est la limite de #999.
    judgeNamesBeforeResolving: true,
    ...options.echeances,
    ownRoutes: routesDeSortie(admis, {
      journal,
      ...(options.resoudre ? { resoudre: options.resoudre } : {}),
    }),
  });
  const texte = ceQuiEstAdmis(admis);
  journal(
    `sortie : à l'écoute sur le port ${filtre.port}. Admis : ${texte}${texte.endsWith(".") ? "" : "."}${service ? ` Refusé en toute circonstance : ${service} (SEARXNG_URL).` : ""}`,
  );
  return { ok: true, port: filtre.port };
}

if (import.meta.main) {
  const demarre = await demarrerSortie(process.env);
  if (!demarre.ok) {
    console.error(`sortie : ${demarre.erreur}`);
    process.exit(1);
  }
}
