// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : l'adresse du SearXNG de ce déploiement, telle que l'exploitant l'écrit dans `SEARXNG_URL`.
 *
 * Le seul endroit où elle se lit. Le fournisseur de recherche `searxng` (`./searxng.ts`), le
 * catalogue (`catalogueOffered`), la barre d'adresse (`/api/me`) et le démarrage (`config.ts`)
 * posent tous la même question ici, à chaque fois, sans rien garder en mémoire.
 *
 * Une adresse interne est voulue : SearXNG tourne à côté du serveur, sur un réseau que personne
 * d'autre ne voit. Ce qui reste refusé, quoi qu'écrive l'exploitant : un autre protocole que http ou
 * https, un identifiant dans l'adresse (il partirait à chaque recherche), une requête ou un fragment
 * (ils se colleraient à chaque recherche), et les adresses de métadonnées du nuage, qui donnent les
 * clés de la machine (`isNeverAllowedHostname`, la même liste que le navigateur des collègues IA).
 *
 * Absente ou vide : SearXNG est fermé, comme les autres flux de #34.
 */
import { isNeverAllowedHostname } from "../computer/target";

type Environment = Record<string, string | undefined>;

/** La variable qui ouvre la recherche par SearXNG. */
export const SEARXNG_URL_VARIABLE = "SEARXNG_URL";

/** Le seul chemin appelé, sous l'adresse de base. Jamais celui d'un appelant. */
export const SEARXNG_SEARCH_PATH = "/search";

type Parsed = { ok: true; base: string } | { ok: false; problem: string };

function parse(raw: string): Parsed {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, problem: `${SEARXNG_URL_VARIABLE} is not a URL.` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return {
      ok: false,
      problem: `${SEARXNG_URL_VARIABLE} must use http or https.`,
    };
  if (url.username || url.password)
    return {
      ok: false,
      problem: `${SEARXNG_URL_VARIABLE} must not carry a user name or a password.`,
    };
  if (url.search || url.hash || raw.includes("?") || raw.includes("#"))
    return {
      ok: false,
      problem: `${SEARXNG_URL_VARIABLE} must not carry a query or a fragment.`,
    };
  if (isNeverAllowedHostname(url.hostname))
    return {
      ok: false,
      problem: `${SEARXNG_URL_VARIABLE} names a cloud metadata address.`,
    };
  return { ok: true, base: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** Ce que l'exploitant a écrit, ou null pour rien (absente ou vide). */
function written(environment: Environment): string | null {
  const raw = environment[SEARXNG_URL_VARIABLE]?.trim();
  return raw ? raw : null;
}

/**
 * Pourquoi `SEARXNG_URL` est refusée, ou null quand elle est absente, vide ou recevable. Lu au
 * démarrage, qui refuse une adresse mal écrite plutôt que de laisser la recherche fermée sans le dire.
 */
export function searxngAddressProblem(
  environment: Environment = process.env,
): string | null {
  const raw = written(environment);
  if (raw === null) return null;
  const parsed = parse(raw);
  return parsed.ok ? null : parsed.problem;
}

/** L'adresse que le serveur appelle (`…/search`), ou null quand SearXNG est fermé. */
export function searxngEndpoint(
  environment: Environment = process.env,
): string | null {
  const raw = written(environment);
  if (raw === null) return null;
  const parsed = parse(raw);
  return parsed.ok ? `${parsed.base}${SEARXNG_SEARCH_PATH}` : null;
}

/**
 * Le début de l'adresse d'une page de résultats, pour la barre d'adresse de l'écran Navigateur, ou
 * null quand SearXNG est fermé. Les mots tapés s'y ajoutent, encodés.
 *
 * C'est le navigateur de la personne qui l'ouvre, sur un poste du déploiement : il atteint donc
 * l'adresse interne, et sa politique réseau admet ce nom, et les noms en dessous, sur ce port seul
 * (`personBrowserEgressPolicy`).
 */
export function searxngSearchPage(
  environment: Environment = process.env,
): string | null {
  const endpoint = searxngEndpoint(environment);
  return endpoint ? `${endpoint}?q=` : null;
}
