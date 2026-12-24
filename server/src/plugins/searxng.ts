// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : la recherche sur le web public par le SearXNG de ce déploiement.
 *
 * POURQUOI. Parallel, Exa et Firecrawl sont hors de l'Union européenne et restent fermés (#34). Un
 * SearXNG autohébergé est un métamoteur que l'exploitant fait tourner à côté du serveur : il
 * interroge les moteurs qu'on lui a choisis et rend leurs résultats en JSON. Rien d'autre que la
 * requête ne quitte le déploiement, et elle part de SearXNG, pas d'Escouade.
 *
 * CE QUE CE MODULE APPELLE, ET RIEN D'AUTRE. Une seule adresse : celle que `SEARXNG_URL` donne, plus
 * `/search` (`./searxng-address.ts`), relue à chaque appel. L'adresse rangée sur la ligne du
 * connecteur (`builtin://searxng`) n'est jamais composée : une ligne retouchée à la main ne peut pas
 * envoyer une recherche ailleurs. Une redirection n'est pas suivie, elle est refusée : sinon
 * SearXNG, ou ce qui répondrait à sa place, pourrait renvoyer le serveur vers une adresse que
 * personne n'a choisie.
 *
 * CE QUI PART. La requête, la langue et la période, dans le corps d'un POST (pas dans l'adresse,
 * pour ne laisser la requête dans aucun journal d'accès), et `format=json`. Aucun en-tête choisi par
 * un appelant, aucun cookie, aucun jeton, et rien de la connexion : ni la personne (`actorId`), ni
 * le collègue IA, ni la conversation, ni le compte. Un argument que le modèle ajouterait (`engines`,
 * `url`, `format`…) n'est pas transmis : seuls les quatre champs de l'outil le sont, vérifiés. Et la
 * syntaxe que SearXNG lit dans la requête elle-même (`!moteur`, `!!bang`, `:langue`, `<délai`) est
 * désarmée : elle choisirait des moteurs à la place de l'exploitant (`plainQuery`).
 *
 * CE QUI REVIENT. Des titres, des adresses et des extraits écrits par des inconnus : du contenu non
 * fiable. Ce module n'en garde que quatre champs par résultat, en texte borné (sans caractères de
 * contrôle, ni caractères invisibles ou de direction), et seulement les adresses http et https, ni
 * boucle locale, ni adresse privée, ni nom à un seul mot, ni métadonnées du nuage (un nom interne à
 * plusieurs mots ne se reconnaît pas). L'enveloppe « untrusted data » est posée ensuite, au même endroit que pour
 * tout connecteur (`vendorAnswer` dans `./tools.ts`), qui neutralise aussi une balise fermante cachée
 * dans un titre. Le JSON rendu a la forme que l'app sait dessiner en cartes de sources
 * (`readResearchSources`).
 *
 * LIRE UNE PAGE. SearXNG ne lit pas de pages, et ce module n'en lit pas non plus : un lecteur de
 * pages côté serveur serait une nouvelle porte vers le réseau interne. Le collègue IA ouvre les
 * sources qu'il retient avec son navigateur (`computer_navigate`), qui passe par la politique réseau
 * de son ordinateur, l'audit, et rend le texte de la page dans la même enveloppe.
 */
import { cutAtCodeUnits } from "../channels/text";
import { checkNavigationTarget } from "../computer/target";
import { cleanText } from "../documents/pdf-text";
import { avecArret, delaiOuArret } from "./arret-des-appels";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import { searxngEndpoint } from "./searxng-address";
import { siConnexionPerdue, siStatutPassager } from "./transient";

/** Le nom de l'outil de recherche, tel qu'il est accordé : `searxng/web_search`. */
export const SEARXNG_SEARCH_TOOL = "web_search";

/** Assez pour des moteurs lents, assez court pour ne pas tenir le tour d'un collègue IA ouvert. */
const REQUEST_TIMEOUT_MS = 15_000;

/** Au-delà, ce n'est plus une page de résultats : la réponse est refusée sans être lue jusqu'au bout. */
const MAX_BODY_BYTES = 2_000_000;

export const DEFAULT_RESULTS = 8;
export const MAX_RESULTS = 10;

/** Une requête, pas un document : au-delà, le modèle est en train d'envoyer plus que nécessaire. */
export const MAX_QUERY_CHARS = 400;

/** `fr`, `fr-FR`, `en`, ou `all` : ce que SearXNG accepte dans `language`. */
const LANGUAGE = /^(?:all|auto|[a-z]{2,3}(?:-[A-Za-z]{2})?)$/;

const TIME_RANGES: ReadonlySet<string> = new Set([
  "day",
  "week",
  "month",
  "year",
]);

const MAX_TITLE_CHARS = 300;
const MAX_CONTENT_CHARS = 600;
const MAX_URL_CHARS = 2_000;

/**
 * Plafond de recherches de l'outil par processus serveur, sur une minute glissante. Un déploiement
 * à plusieurs réplicas en a un par réplica : sa limite d'ensemble est ce plafond fois le nombre de
 * réplicas, et une limite commune se pose alors devant SearXNG (docs/web-research.md).
 *
 * Le `limiter` de SearXNG est fait pour une instance publique : il juge chaque adresse IP. Ici, les
 * recherches de tout le monde arrivent de la même adresse (le serveur, et dans l'image tout-en-un les
 * navigateurs des personnes, dans le même conteneur) ; il ne les distinguerait pas, et la retenue de
 * l'outil est ici. Elle protège la réputation de l'adresse de la VM auprès des moteurs, qu'un
 * collègue IA en boucle ferait bannir pour tout le monde.
 */
export const SEARCHES_PER_MINUTE = 60;
const recentSearches: number[] = [];

/** Pour les tests : oublie les recherches comptées. */
export function resetSearchBudget(): void {
  recentSearches.length = 0;
}

function withinBudget(now: number): boolean {
  while (recentSearches.length > 0 && now - (recentSearches[0] ?? 0) >= 60_000)
    recentSearches.shift();
  if (recentSearches.length >= SEARCHES_PER_MINUTE) return false;
  recentSearches.push(now);
  return true;
}

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: SEARXNG_SEARCH_TOOL,
    description:
      "Search the public web through this deployment's own SearXNG. Returns, for each result, its title, address, a short excerpt and its date when known. It does not read pages: open the results you choose with computer_navigate. Send only the search query, never a whole conversation or a private document.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: `What to search for, as a short search query (at most ${MAX_QUERY_CHARS} characters).`,
        },
        language: {
          type: "string",
          description:
            "The language of the results, as a code such as fr, en or fr-FR, or all. Leave it out to let the search engines decide.",
        },
        max_results: {
          type: "integer",
          minimum: 1,
          maximum: MAX_RESULTS,
          description: `How many results to return, from 1 to ${MAX_RESULTS} (default ${DEFAULT_RESULTS}).`,
        },
        time_range: {
          type: "string",
          enum: [...TIME_RANGES],
          description:
            "Only results from the last day, week, month or year. Leave it out for any date.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
]);

/** La liste est ce fichier : aucun identifiant n'est nécessaire pour la connaître. */
export const listNeedsCredential = false;

/** Ramenée à jour à chaque démarrage, comme celle de Drive et des Routines. */
export const listIsThisCode = true;

export async function listTools(): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({
    ...tool,
    inputSchema: structuredClone(tool.inputSchema),
  }));
}

function failure(
  message: string,
  /** Escouade (#1974) : une panne passagère, que le magasin relance. */
  passager: { transient?: true } = {},
): McpCallResult {
  return { text: message, isError: true, truncated: false, ...passager };
}

/**
 * La requête, sans la syntaxe que SearXNG lit en tête d'un mot de `q` : `!moteur` ou `!catégorie`
 * (choisit les moteurs, même un moteur que l'exploitant a désactivé), `!!bang` (renvoie vers un site
 * tiers), `:langue` (remplace `language`) et `<délai`. Le mot reste, son préfixe part :
 * `!go marché` devient `go marché`. Les moteurs restent ceux de l'exploitant, jamais ceux qu'une page
 * lue par le collègue IA lui aurait soufflés.
 *
 * `?` en tête d'un mot part aussi, mais ce n'est pas une syntaxe de SearXNG : aucun parseur de
 * `searx/query.py` ne le lit (relu au 2026-11-20). searx, dont SearXNG descend, le lisait comme `!` ;
 * SearXNG l'a retiré en janvier 2022. Le retirer ne coûte rien et désarme encore une instance plus
 * ancienne.
 *
 * SearXNG coupe `q` en mots avec le `\s` de Python, qui prend aussi pour un espace U+001C à U+001F et
 * U+0085, que le `\s` de JavaScript ignore : `marchés\u001c!go` y est deux mots, dont `!go`. Tout
 * caractère de contrôle ou d'espacement devient donc d'abord une espace ordinaire, et les préfixes
 * sont cherchés après. Les caractères de format (`\p{Cf}` : trait d'union conditionnel, espace de
 * largeur nulle, marques de direction) partent sans laisser d'espace : Python ne coupe sur aucun
 * d'eux, et une espace couperait un mot en deux (`gouver\u00adnement`). Ils partent avant que les
 * préfixes soient cherchés : `\u00ad!go` devient `!go`, puis `go`.
 *
 * Avec eux, depuis #381, tous les ignorables par défaut d'Unicode
 * (`\p{Default_Ignorable_Code_Point}`, la propriété de `cleanText`, #359) : le graphème de liaison,
 * les remplissages hangul, les sélecteurs de variante et mongols, les points non attribués des
 * plages réservées à l'invisible. Aucun n'est un espacement pour Python, et aucun ne cachait une
 * syntaxe. Mais la requête part chez SearXNG, puis chez les moteurs qu'il interroge : une suite
 * d'ignorables y porterait, un octet par point (sélecteurs de variante, U+E0100 à U+E01EF), ce que
 * le modèle y glisse sans que la personne le voie dans la conversation. Rien de ce qui part ne
 * s'affiche pas.
 *
 * Ce n'est pas la règle de ce que le modèle lit (`cleanText`, #335) : la requête SORT vers SearXNG,
 * et tout caractère de format ou ignorable y part, le trait d'union conditionnel, les liants et les
 * sélecteurs de variante compris, pour qu'aucun ne cache une syntaxe à la coupe de Python ni ne
 * porte de message.
 */
export function plainQuery(query: string): string {
  return query
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .replace(/(^|\s)[!?:<]+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Une ligne de texte lisible : sans caractères de contrôle, espaces resserrés, bornée. Les
 * caractères invisibles partent par `cleanText`, la règle de tout ce que le modèle lit (#111, #335),
 * et dans son ordre : les demi-paires isolées deviennent U+FFFD, puis les caractères de format
 * (espaces de largeur nulle, marques et isolats de direction, BOM, étiquettes) partent, sauf le trait
 * d'union conditionnel et les liants (ZWJ, ZWNJ), puis les suites de sélecteurs de variante. Avant
 * #335, une règle à part retirait les caractères de format sans rendre le texte bien formé : deux
 * demi-paires autour d'un d'eux se recollaient en étiquette. Les caractères de contrôle deviennent
 * d'abord une espace, comme avant : un titre ne porte pas de U+FFFD là où il avait un saut de ligne.
 */
function plain(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const visible = cleanText(value.replace(/\p{Cc}+/gu, " "));
  const tight = visible.replace(/\s+/g, " ").trim();
  if (!tight) return undefined;
  return tight.length > max ? `${cutAtCodeUnits(tight, max)}…` : tight;
}

/**
 * L'adresse d'un résultat, seulement si c'est une page http ou https : ni `javascript:`, ni
 * `data:`, ni `file:`, ni une adresse que le plancher du navigateur d'un collègue IA refuse
 * (`checkNavigationTarget` : boucle locale, adresses privées, métadonnées du nuage), ni un nom à un
 * seul mot (`http://searxng:8080/…`), qui désigne un service interne et jamais un site, même écrit
 * avec un point final ou initial (`searxng.`). Un nom interne à plusieurs mots
 * (`*.svc.cluster.local`, `*.internal`) n'est pas reconnu ici : rien ne le distingue d'un site.
 */
function webAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_URL_CHARS)
    return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  if (
    !url.hostname.startsWith("[") &&
    url.hostname.split(".").filter(Boolean).length < 2
  )
    return undefined;
  if (!checkNavigationTarget(url.href).allowed) return undefined;
  return url.href;
}

export type SearxngSource = {
  title?: string;
  url: string;
  content?: string;
  publishedDate?: string;
};

/** Ce que le modèle lit d'une réponse de SearXNG : quatre champs par résultat, rien d'autre. */
export function projectResults(
  body: unknown,
  maxResults: number,
): { results: SearxngSource[]; unresponsive: string[] } {
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const raw = Array.isArray(record.results) ? record.results : [];
  const results: SearxngSource[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (results.length >= maxResults) break;
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const url = webAddress(entry.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = plain(entry.title, MAX_TITLE_CHARS);
    const content = plain(entry.content, MAX_CONTENT_CHARS);
    const publishedDate = plain(entry.publishedDate, 40);
    results.push({
      ...(title ? { title } : {}),
      url,
      ...(content ? { content } : {}),
      ...(publishedDate ? { publishedDate } : {}),
    });
  }
  const unresponsive = (
    Array.isArray(record.unresponsive_engines)
      ? record.unresponsive_engines
      : []
  )
    // SearXNG les rend en paires `[moteur, raison]`, par exemple `["qwant", "CAPTCHA"]`.
    .map((engine) =>
      plain(
        Array.isArray(engine)
          ? engine.filter((part) => typeof part === "string").join(": ")
          : engine,
        120,
      ),
    )
    .filter((engine): engine is string => Boolean(engine));
  return { results, unresponsive };
}

/** Le corps de la réponse, lu sans dépasser `MAX_BODY_BYTES`, ou null s'il les dépasse. */
async function boundedText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

type Connection = {
  url: string;
  token?: string;
  tokenHeader?: string;
  actorId?: string;
  botId?: string;
  threadId?: string;
  accountId?: string;
  /** Escouade (#379) : l'arrêt du tour (`arret-des-appels.ts`). */
  signal?: AbortSignal;
};

/**
 * Une recherche.
 *
 * De `connection`, seul l'arrêt du tour est lu (`signal`, #379) : ni son adresse (seule `SEARXNG_URL`
 * est appelée), ni la personne, le collègue IA, la conversation ou le compte qu'elle porte (rien de
 * tout cela ne part). Le droit d'appeler a été décidé avant ce module, comme pour tout connecteur.
 *
 * Arrêtée avec le tour avant de partir, la recherche ne part pas, et ne compte pas parmi celles de la
 * minute ; une recherche en cours est coupée, corps compris (`arret-des-appels.ts`).
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return await avecArret(connection.signal, "SearXNG", true, () =>
    chercher(connection, toolName, args),
  );
}

async function chercher(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (toolName !== SEARXNG_SEARCH_TOOL)
    return failure(`SearXNG has no tool called ${toolName}.`);

  const endpoint = searxngEndpoint();
  if (!endpoint)
    return failure(
      "SearXNG is not set up on this deployment (SEARXNG_URL), so nothing was sent.",
    );

  const query = typeof args.query === "string" ? plainQuery(args.query) : "";
  if (!query) return failure("A search needs something to search for.");
  if (query.length > MAX_QUERY_CHARS)
    return failure(
      `The query is longer than ${MAX_QUERY_CHARS} characters, so nothing was sent. Search with a short query, not a passage of text.`,
    );

  const language =
    typeof args.language === "string" ? args.language.trim() : undefined;
  if (language && !LANGUAGE.test(language))
    return failure(
      `"${plain(language, 20)}" is not a language code such as fr, en, fr-FR or all, so nothing was sent.`,
    );

  const timeRange =
    typeof args.time_range === "string" ? args.time_range.trim() : undefined;
  if (timeRange && !TIME_RANGES.has(timeRange))
    return failure(
      "time_range must be day, week, month or year, so nothing was sent.",
    );

  const asked =
    typeof args.max_results === "number" && Number.isFinite(args.max_results)
      ? Math.trunc(args.max_results)
      : DEFAULT_RESULTS;
  const maxResults = Math.min(Math.max(asked, 1), MAX_RESULTS);

  if (!withinBudget(Date.now()))
    return failure(
      `This deployment has run ${SEARCHES_PER_MINUTE} web searches in the last minute, so this one was not sent. Wait a minute and search again, with fewer searches.`,
    );

  const form = new URLSearchParams({ q: query, format: "json", pageno: "1" });
  if (language) form.set("language", language);
  if (timeRange) form.set("time_range", timeRange);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      redirect: "manual",
      signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
    });
  } catch (error) {
    return failure(
      error instanceof Error && error.name === "TimeoutError"
        ? "SearXNG did not answer in time."
        : "SearXNG could not be reached.",
      siConnexionPerdue(error, connection.signal),
    );
  }

  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => {});
    return failure(
      "SearXNG answered with a redirect, which is not followed: only the address in SEARXNG_URL is ever called.",
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return failure(
      response.status === 403
        ? "SearXNG refused a JSON search (403): json must be in search.formats of its settings.yml."
        : response.status === 429
          ? "SearXNG is limiting requests (429). Wait a minute and search again."
          : `SearXNG answered ${response.status}.`,
      siStatutPassager(response.status),
    );
  }

  let text: string | null;
  try {
    text = await boundedText(response);
  } catch (error) {
    return failure(
      error instanceof Error && error.name === "TimeoutError"
        ? "SearXNG did not finish its answer in time."
        : "SearXNG's answer could not be read.",
      siConnexionPerdue(error, connection.signal),
    );
  }
  if (text === null)
    return failure(
      "SearXNG's answer was too large to read, so it was dropped.",
    );
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return failure("SearXNG's answer was not JSON.");
  }

  const { results, unresponsive } = projectResults(body, maxResults);
  const unanswered =
    unresponsive.length > 0
      ? { unresponsive_engines: unresponsive.slice(0, 10) }
      : {};
  if (results.length === 0)
    return {
      text: JSON.stringify({
        results: [],
        note: "No results. Try other words, another language or a wider time range; do not answer as though a source said something.",
        ...unanswered,
      }),
      isError: false,
      truncated: false,
    };

  // Retiré un résultat à la fois depuis la fin, pour rester du JSON entier sous le plafond.
  let kept = results;
  let rendered = JSON.stringify({ results: kept, ...unanswered });
  while (rendered.length > MAX_RESULT_CHARS && kept.length > 1) {
    kept = kept.slice(0, -1);
    rendered = JSON.stringify({ results: kept, ...unanswered });
  }
  return {
    text: rendered,
    isError: false,
    truncated: kept.length < results.length,
  };
}
