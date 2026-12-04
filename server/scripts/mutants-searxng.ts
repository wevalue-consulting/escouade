// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la recherche par le SearXNG du déploiement (#41) : fermée sans `SEARXNG_URL` ; un seul
 * hôte, sans redirection ; aucune donnée d'identité ; un résultat piégé reste du contenu non fiable ;
 * les plafonds, la consigne au collègue IA, `/api/me`, la politique réseau du navigateur de la personne
 * et sa barre d'adresse, que seul ce navigateur tourne vers SearXNG.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-searxng.ts
 *
 * Chaque mutant modifie un ou plusieurs passages d'un fichier, lance la suite qui doit le tenir, puis
 * remet le fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand la suite
 * échoue. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit.
 *
 * CONTRE-ÉPREUVE. Un mutant marqué `vert` est l'inverse : un changement qui ne doit RIEN casser. Le
 * plancher de navigation des collègues IA (`checkNavigationTarget`) laisse passer un nom à un seul mot
 * comme `searxng` ; le fermer ne doit pas fermer SearXNG à la barre d'adresse de la personne, dont la
 * route n'applique pas ce plancher (seule sa politique réseau décide). Il sort en erreur si sa suite
 * rougit.
 *
 * Sans `TEST_DATABASE_URL`, les mutants que seules les suites d'intégration voient sont annoncés non
 * mesurés et le script sort en erreur.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

type Where = "server" | "app";

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
  /** La suite qui doit rougir (ou rester verte, pour une contre-épreuve), et où la lancer. */
  suite: string;
  where?: Where;
  /** Les tests de la suite qui tiennent ce passage (`bun test -t`), quand la suite en a d'autres. */
  only?: string;
  /** Contre-épreuve : la suite doit rester verte. */
  vert?: true;
};

const ADDRESS = "server/src/plugins/searxng-address.ts";
const TRANSPORT = "server/src/plugins/searxng.ts";
const CATALOGUE = "server/src/plugins/catalogue.ts";
const TOOLS = "server/src/plugins/tools.ts";
const RESEARCH = "shared/research.ts";
const CONFIG = "server/src/config.ts";
const APP = "server/src/app.ts";
const EGRESS = "server/src/browser/egress.ts";
const ROUTES = "server/src/browser/routes.ts";
const TARGET = "server/src/computer/target.ts";
const BAR = "app/src/components/browser/browser-bar.tsx";
const SCREEN = "app/src/components/browser/browser-screen.tsx";
const BOT_BROWSER = "app/src/components/computer/bot-browser.tsx";
const APP_ADDRESS = "app/src/lib/browser/address.ts";

const UNIT = "tests/searxng.test.ts";
const INTEGRATION = "tests/searxng.integration.test.ts";
const BROWSER_ROUTES = "tests/browser-routes.integration.test.ts";
const PERSON_PAGE = "tests/browser-page.test.tsx";
const BOT_PAGE = "tests/bot-browser.test.tsx";
const INTEGRATION_SUITES = new Set([INTEGRATION, BROWSER_ROUTES]);
/** Dans la suite des routes du navigateur, les tests de la route `/navigate` de la personne. */
const PERSON_ROUTE = "SearXNG page|record, narrate, tabs, navigate";
/** Dans celle de l'écran Navigateur, les tests de sa barre d'adresse. */
const PERSON_BAR = "SearXNG|the page is the browser";

const one = (from: string, to: string) => [[from, to]] as const;

const MUTANTS: Mutant[] = [
  // --- Fermée sans variable (exigé par #41).
  {
    name: "fermée : l'entrée est offerte sans SEARXNG_URL",
    file: CATALOGUE,
    edits: one(
      "if (vendor === SEARXNG_VENDOR) return searxngEndpoint(environment) !== null;",
      "if (vendor === SEARXNG_VENDOR) return true;",
    ),
    suite: UNIT,
  },
  {
    name: "fermée : l'appel d'un connecteur en base part quand même",
    file: CATALOGUE,
    edits: one(
      "if (vendor === SEARXNG_VENDOR) return searxngEndpoint(environment) !== null;",
      "if (vendor === SEARXNG_VENDOR) return true;",
    ),
    suite: INTEGRATION,
  },
  {
    name: "fermée : le transport appelle une adresse par défaut",
    file: TRANSPORT,
    edits: one(
      "const endpoint = searxngEndpoint();",
      'const endpoint = searxngEndpoint() ?? "http://searxng:8080/search";',
    ),
    suite: UNIT,
  },
  {
    name: "fermée : une adresse mal écrite ne refuse plus le démarrage",
    file: CONFIG,
    edits: one("if (searxngProblem) {", "if (false) {"),
    suite: UNIT,
  },
  // --- Un seul hôte (exigé par #41).
  {
    name: "hôte : le transport appelle l'adresse de la ligne en base",
    file: TRANSPORT,
    edits: one(
      "response = await fetch(endpoint, {",
      "response = await fetch(_connection.url, {",
    ),
    suite: UNIT,
  },
  {
    name: "hôte : l'adresse de la ligne en base, de bout en bout",
    file: TRANSPORT,
    edits: one(
      "response = await fetch(endpoint, {",
      "response = await fetch(_connection.url, {",
    ),
    suite: INTEGRATION,
  },
  {
    name: "hôte : une redirection est suivie",
    file: TRANSPORT,
    edits: one('redirect: "manual",', 'redirect: "follow",'),
    suite: UNIT,
  },
  {
    name: "hôte : une réponse de redirection est lue comme une autre",
    file: TRANSPORT,
    edits: one(
      `response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)`,
      "false",
    ),
    suite: UNIT,
  },
  {
    name: "hôte : l'adresse des métadonnées du nuage est admise",
    file: ADDRESS,
    edits: one("if (isNeverAllowedHostname(url.hostname))", "if (false)"),
    suite: UNIT,
  },
  {
    name: "hôte : un identifiant dans SEARXNG_URL est admis",
    file: ADDRESS,
    edits: one("if (url.username || url.password)\n", "if (false)\n"),
    suite: UNIT,
  },
  {
    name: "hôte : une requête ou un fragment dans SEARXNG_URL est admis",
    file: ADDRESS,
    edits: one(
      'if (url.search || url.hash || raw.includes("?") || raw.includes("#"))',
      "if (false)",
    ),
    suite: UNIT,
  },
  {
    name: "hôte : un autre protocole que http(s) est admis",
    file: ADDRESS,
    edits: one(
      'if (url.protocol !== "http:" && url.protocol !== "https:")\n    return {',
      "if (false)\n    return {",
    ),
    suite: UNIT,
  },
  {
    name: "hôte : un autre chemin que /search est appelé",
    file: ADDRESS,
    edits: one(
      'export const SEARXNG_SEARCH_PATH = "/search";',
      'export const SEARXNG_SEARCH_PATH = "/";',
    ),
    suite: UNIT,
  },
  // --- Requête sans identité (exigé par #41).
  {
    name: "identité : la personne part dans le corps",
    file: TRANSPORT,
    edits: one(
      'const form = new URLSearchParams({ q: query, format: "json", pageno: "1" });',
      'const form = new URLSearchParams({ q: query, format: "json", pageno: "1", user: String(_connection.actorId) });',
    ),
    suite: UNIT,
  },
  {
    name: "identité : la personne part, de bout en bout",
    file: TRANSPORT,
    edits: one(
      'const form = new URLSearchParams({ q: query, format: "json", pageno: "1" });',
      'const form = new URLSearchParams({ q: query, format: "json", pageno: "1", user: String(_connection.actorId) });',
    ),
    suite: INTEGRATION,
  },
  {
    name: "identité : les arguments ajoutés par le modèle partent",
    file: TRANSPORT,
    edits: one(
      'const form = new URLSearchParams({ q: query, format: "json", pageno: "1" });',
      'const form = new URLSearchParams({ ...(args as Record<string, string>), q: query, format: "json", pageno: "1" });',
    ),
    suite: UNIT,
  },
  {
    name: "identité : un jeton part en en-tête",
    file: TRANSPORT,
    edits: one(
      'accept: "application/json",',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      'accept: "application/json", authorization: `Bearer ${_connection.token}`,',
    ),
    suite: UNIT,
  },
  {
    name: "identité : la requête part dans l'adresse",
    file: TRANSPORT,
    edits: one(
      "response = await fetch(endpoint, {",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      "response = await fetch(`${endpoint}?q=${encodeURIComponent(query)}`, {",
    ),
    suite: UNIT,
  },
  // --- Résultat piégé (exigé par #41).
  {
    name: "piège : une adresse javascript:, data: ou file: est gardée",
    file: TRANSPORT,
    edits: one(
      'if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;',
      "if (false) return undefined;",
    ),
    suite: UNIT,
  },
  {
    name: "piège : une adresse avec identifiant est gardée",
    file: TRANSPORT,
    edits: one(
      "if (url.username || url.password) return undefined;",
      "if (false) return undefined;",
    ),
    suite: UNIT,
  },
  {
    name: "piège : les caractères de contrôle restent",
    file: TRANSPORT,
    edits: one(
      'const text = value.replace(/[\\u0000-\\u001f\\u007f-\\u009f]+/g, " ");',
      "const text = value;",
    ),
    suite: UNIT,
  },
  {
    name: "piège : le résultat n'est plus dans l'enveloppe de contenu non fiable",
    file: TOOLS,
    edits: one(
      ': markUntrusted(result.text, "connector result");',
      ": result.text;",
    ),
    suite: UNIT,
  },
  {
    name: "piège : un titre n'est plus borné",
    file: TRANSPORT,
    edits: one(
      "const title = plain(entry.title, MAX_TITLE_CHARS);",
      "const title = plain(entry.title, 1_000_000);",
    ),
    suite: UNIT,
  },
  // --- Plafonds.
  {
    name: "plafond : le nombre de résultats n'est plus borné",
    file: TRANSPORT,
    edits: one(
      "const maxResults = Math.min(Math.max(asked, 1), MAX_RESULTS);",
      "const maxResults = Math.max(asked, 1);",
    ),
    suite: UNIT,
  },
  {
    name: "plafond : une requête trop longue part",
    file: TRANSPORT,
    edits: one("if (query.length > MAX_QUERY_CHARS)", "if (false)"),
    suite: UNIT,
  },
  {
    name: "plafond : le budget du serveur n'arrête rien",
    file: TRANSPORT,
    edits: one(
      "if (recentSearches.length >= SEARCHES_PER_MINUTE) return false;",
      "if (false) return false;",
    ),
    suite: UNIT,
  },
  // --- Ce que le collègue IA est dit.
  {
    name: "consigne : SearXNG n'est plus un fournisseur de recherche",
    file: RESEARCH,
    edits: one("    searxng: SEARXNG,\n", ""),
    suite: UNIT,
  },
  {
    name: "consigne : un fournisseur sans lecture de pages est ignoré",
    file: TOOLS,
    edits: one(
      "else if (reader) provider = { entry, search: held.search, reader };",
      "else if (false) provider = { entry, search: held.search, reader };",
    ),
    suite: UNIT,
  },
  // --- La barre d'adresse et la politique réseau du navigateur de la personne.
  {
    name: "/api/me ne donne plus la page de SearXNG",
    file: APP,
    edits: one("searchPage: searxngSearchPage(),", "searchPage: null,"),
    suite: UNIT,
  },
  {
    name: "le navigateur de la personne n'admet plus l'origine de SearXNG",
    file: EGRESS,
    edits: one("...(search ? rulesFor(search) : []),", ""),
    suite: UNIT,
  },
  {
    name: "le navigateur de la personne admet tout le réseau de SearXNG",
    file: EGRESS,
    edits: one(
      "...(search ? rulesFor(search) : []),",
      '...(search ? [{ type: "cidr" as const, value: "172.16.0.0/12" }, ...rulesFor(search)] : []),',
    ),
    suite: UNIT,
  },
  {
    name: "la route du navigateur de la personne applique le plancher des collègues IA",
    file: ROUTES,
    edits: [
      [
        'import { checkComputerAddress } from "../computer/target";',
        'import { checkComputerAddress, checkNavigationTarget } from "../computer/target";',
      ],
      [
        'if ("url" in body && !isWebAddress(body.url))',
        'if ("url" in body && (!isWebAddress(body.url) || !checkNavigationTarget(body.url).allowed))',
      ],
    ],
    suite: BROWSER_ROUTES,
    only: PERSON_ROUTE,
  },
  {
    name: "la barre de la personne ne cherche plus dans SearXNG",
    file: SCREEN,
    edits: one("searchPage={user?.searchPage}", "searchPage={null}"),
    suite: PERSON_PAGE,
    only: PERSON_BAR,
    where: "app",
  },
  {
    name: "la barre oublie la page qu'on lui donne",
    file: BAR,
    edits: one(
      "const url = addressFrom(draft ?? address, searchPage);",
      "const url = addressFrom(draft ?? address);",
    ),
    suite: PERSON_PAGE,
    only: PERSON_BAR,
    where: "app",
  },
  {
    name: "la barre d'un collègue IA cherche dans SearXNG",
    file: BOT_BROWSER,
    edits: [
      [
        "  const clearing = useClearBrowserData(clear);\n  const ids = useId();",
        "  const clearing = useClearBrowserData(clear);\n  const searchPage = useQuery(currentUserQueryOptions()).data?.searchPage;\n  const ids = useId();",
      ],
      [
        "            onMove={(action) => navigate.mutate({ action })}\n            // Only for the person holding the wheel",
        "            onMove={(action) => navigate.mutate({ action })}\n            searchPage={searchPage}\n            // Only for the person holding the wheel",
      ],
    ],
    suite: BOT_PAGE,
    where: "app",
  },
  {
    name: "sans SearXNG, la barre cherche sur Google",
    file: APP_ADDRESS,
    edits: one(
      'export const FALLBACK_SEARCH = "https://www.qwant.com/?q=";',
      'export const FALLBACK_SEARCH = "https://www.google.com/search?q=";',
    ),
    suite: PERSON_PAGE,
    only: PERSON_BAR,
    where: "app",
  },
  // --- Contre-épreuve : fermer le plancher des collègues IA ne ferme pas SearXNG à la personne.
  {
    name: "contre-épreuve : le plancher des collègues IA refuse les noms à un seul mot",
    file: TARGET,
    edits: one(
      "    INTERNAL_HOSTNAMES.has(hostname) ||\n",
      '    !hostname.includes(".") ||\n    INTERNAL_HOSTNAMES.has(hostname) ||\n',
    ),
    suite: BROWSER_ROUTES,
    only: PERSON_ROUTE,
    vert: true,
  },
  {
    name: "contre-épreuve : idem, pour /api/me et la politique réseau",
    file: TARGET,
    edits: one(
      "    INTERNAL_HOSTNAMES.has(hostname) ||\n",
      '    !hostname.includes(".") ||\n    INTERNAL_HOSTNAMES.has(hostname) ||\n',
    ),
    suite: UNIT,
    vert: true,
  },
];

/**
 * Lancée avec le Bun qui fait tourner ce script, sans shell : sous Windows, `cmd.exe` lirait le `|` d'un filtre
 * `-t` comme un tube.
 */
function runSuite(suite: string, where: Where, only?: string): boolean {
  const run = spawnSync(
    process.execPath,
    ["test", suite, ...(only ? ["-t", only] : [])],
    { cwd: join(ROOT, where), encoding: "utf8" },
  );
  return run.status === 0;
}

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = MUTANTS.filter(
  (mutant) => database || !INTEGRATION_SUITES.has(mutant.suite),
);
const runs = new Map<string, Mutant>();
for (const mutant of measured)
  runs.set(
    `${mutant.where ?? "server"} ${mutant.suite} ${mutant.only ?? ""}`,
    mutant,
  );
for (const [run, { suite, where, only }] of runs) {
  if (!runSuite(suite, where ?? "server", only)) {
    console.error(`${run} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; ok: boolean; vert: boolean }[] = [];
for (const mutant of measured) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits) {
    const count = mutated.split(from).length - 1;
    if (count !== 1) {
      console.error(
        `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
    mutated = mutated.replace(from, () => to);
  }
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(path, mutated);
    const green = runSuite(mutant.suite, mutant.where ?? "server", mutant.only);
    results.push({
      name: mutant.name,
      ok: mutant.vert ? green : !green,
      vert: Boolean(mutant.vert),
    });
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
}

for (const { name, ok, vert } of results) {
  const label = vert
    ? ok
      ? "vert   "
      : "ROUGIT "
    : ok
      ? "tué    "
      : "SURVIT ";
  console.log(`${label} ${name}`);
}
const unmeasured = MUTANTS.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(`NON MESURÉ ${mutant.name} (TEST_DATABASE_URL absent)`);
}
const failed = results.filter((result) => !result.ok);
const killed = results.filter((result) => !result.vert && result.ok).length;
const mutants = results.filter((result) => !result.vert).length;
const checks = results.filter((result) => result.vert);
console.log(
  `\n${killed}/${mutants} mutants tués, ${checks.filter((check) => check.ok).length}/${checks.length} contre-épreuves vertes${unmeasured.length ? `, ${unmeasured.length} non mesurés` : ""}.`,
);
process.exit(failed.length === 0 && unmeasured.length === 0 ? 0 : 1);
