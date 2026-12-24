// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des règles de l'application Grist (#88) : fermée tant que la configuration manque ou ne
 * vaut rien ; l'hôte et la clé sont ceux de la configuration, jamais ceux d'un appelant, de la base
 * ou du coffre ; la clé ne part que vers l'API de Grist, sans suivre de redirection ; un document
 * n'est lu ou écrit que s'il est dans l'organisation réservée ; les identifiants sont vérifiés avant
 * tout appel ; chaque limite de la spec 05 (100, 20, 2 000, 30 s, 2 000 000, 20 000) ; une écriture
 * dans une colonne de formule, ou de plus de 20 enregistrements, est refusée avant la carte ; les
 * écritures sont soumises à la personne à chaque fois.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-grist.ts
 *
 * Chaque mutant modifie une ligne de la règle, lance la suite qui doit la tenir, puis remet le fichier
 * tel qu'il était. Un mutant est tué quand la suite échoue. Le script sort en erreur si une suite
 * échoue sans mutant, ou si un mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seules les
 * suites d'intégration voient sont annoncés non mesurés et le script sort en erreur.
 *
 * Même forme que `mutants-lasuite.ts`. Une copie de travail aux fins de ligne CRLF (Windows,
 * `core.autocrlf`) est prise en compte : le texte à muter y est cherché avec les mêmes fins de ligne.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLeFichierMute,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  lancerSuite,
  ligneDuJugement,
  mutantsDemandes,
  sansEchec,
  verifierLesTextes,
} from "./support/mutants";

const SERVER = join(import.meta.dir, "..");
const CONFIG_SUITE = "tests/grist-config.test.ts";
/** Le démarrage d'une instance à services (`LASUITE_GRIST_SERVICES`). */
const SERVICES_CONFIG_SUITE = "tests/grist-services-config.test.ts";
const TRANSPORT_SUITE = "tests/grist.test.ts";
const INTEGRATION = "tests/grist-connection.integration.test.ts";
/** La route qui approuve une demande d'activation (`route-groups/app-access.ts`), sur une vraie base. */
const ROUTE_SUITE = "tests/app-access-routes.integration.test.ts";

type Mutant = {
  name: string;
  file: string;
  from: string;
  to: string;
  /** La suite qui doit rougir. */
  suite: string;
};

const CONFIG = "src/plugins/grist-config.ts";
const CATALOGUE = "src/plugins/catalogue.ts";
const ACCESS = "src/plugins/access.ts";
const APP_ACCESS = "src/plugins/app-access.ts";
const STORE_APP_ACCESS = "src/plugins/plugin-store/app-access.ts";
const MODEL = "src/plugins/plugin-store/model.ts";
const CALLS = "src/plugins/plugin-store/calls.ts";
const GRIST = "src/plugins/grist.ts";
const SERVERS = "src/plugins/plugin-store/servers.ts";
const ROUTES = "src/plugins/route-groups/app-access.ts";

const MUTANTS: Mutant[] = [
  // La configuration : une valeur douteuse ferme, elle n'est jamais complétée.
  {
    name: "une variable vide est prise pour posée",
    file: CONFIG,
    from: '.filter(([, value]) => value === "")',
    to: ".filter(([, value]) => value === undefined)",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse de Grist n'est pas vérifiée",
    file: CONFIG,
    from: 'if (rule) return { ok: false, cause: RULES[rule]("LASUITE_GRIST_URL") };',
    to: 'if (false) return { ok: false, cause: "" };',
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse de Grist peut porter un chemin",
    file: CONFIG,
    from: 'addressRuleBroken(url, allowedHosts, "origin")',
    to: 'addressRuleBroken(url, allowedHosts, "endpoint")',
    suite: CONFIG_SUITE,
  },
  {
    name: "la clé n'est pas vérifiée",
    file: CONFIG,
    from: "if (!API_KEY.test(apiKey)) {",
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "la clé peut porter une espace",
    file: CONFIG,
    from: "const API_KEY = /^[\\x21-\\x7e]{1,512}$/;",
    to: "const API_KEY = /^[\\x20-\\x7e]{1,512}$/;",
    suite: CONFIG_SUITE,
  },
  {
    name: "la clé n'a pas de longueur maximale",
    file: CONFIG,
    from: "const API_KEY = /^[\\x21-\\x7e]{1,512}$/;",
    to: "const API_KEY = /^[\\x21-\\x7e]{1,}$/;",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'organisation n'est pas vérifiée",
    file: CONFIG,
    from: "if (orgProblem) return { ok: false, cause: orgProblem };",
    to: "if (false) return { ok: false, cause: orgProblem };",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'organisation peut être current",
    file: CONFIG,
    from: 'org === "current" ||',
    to: "false ||",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'organisation peut être un nombre",
    file: CONFIG,
    from: "!/[a-z]/.test(org) ||",
    to: "false ||",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'organisation peut être un site personnel",
    file: CONFIG,
    from: 'org.startsWith("docs-")',
    to: "false",
    suite: CONFIG_SUITE,
  },
  // #1682 : o-<id> est un second nom, pour Grist, de l'organisation d'un autre service.
  {
    name: "l'organisation peut être o-…, l'identifiant d'une organisation",
    file: CONFIG,
    from: 'org.startsWith("o-")',
    to: "false",
    suite: CONFIG_SUITE,
  },
  {
    name: "un service peut nommer son organisation hors de la règle des noms",
    file: CONFIG,
    from: 'if (typeof organisation !== "string" || orgRefusal(organisation))',
    to: 'if (typeof organisation !== "string")',
    suite: SERVICES_CONFIG_SUITE,
  },

  // Le catalogue : fermé sans configuration, l'hôte de la configuration, la clé hors du magasin.
  {
    name: "Grist reste ouvert sans configuration",
    file: CATALOGUE,
    from: "const cause = gristSetupCause(environment);\n    if (cause)",
    to: "const cause = gristSetupCause(environment);\n    if (false)",
    suite: CONFIG_SUITE,
  },
  {
    name: "le modèle lit la phrase de l'administrateur",
    file: CATALOGUE,
    from: 'return reader === "admin"\n        ? gristClosedForAdmin(cause, environment)',
    to: 'return reader !== "admin"\n        ? gristClosedForAdmin(cause, environment)',
    suite: CONFIG_SUITE,
  },
  {
    name: "n'importe quel hôte est admis pour Grist",
    file: CATALOGUE,
    from: "return gristDeploymentFor(environment)?.origin === host;",
    to: "return true;",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse de l'appelant passe avant celle de la configuration",
    file: CATALOGUE,
    from: "const origin = gristDeploymentFor(environment)?.origin ?? null;",
    to: "const origin = instanceHost ?? gristDeploymentFor(environment)?.origin ?? null;",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse gardée en base est appelée au lieu de celle de la configuration",
    file: MODEL,
    from: "if (!entry || (entry.host === null && entry.configuredBy === undefined))",
    to: "if (!entry || entry.host === null)",
    suite: CONFIG_SUITE,
  },
  {
    name: "la clé de Grist est prise au coffre",
    file: CATALOGUE,
    // Escouade (#354) : Albert aussi est `deployment-config` ; le commentaire de Grist désigne sa ligne.
    from: '    // La clé du compte de service, lue dans la configuration à chaque appel : ni base, ni coffre.\n    auth: Object.freeze({ kind: "deployment-config" }),',
    to: '    // La clé du compte de service, lue dans la configuration à chaque appel : ni base, ni coffre.\n    auth: Object.freeze({ kind: "none" }),',
    suite: CONFIG_SUITE,
  },
  {
    name: "le magasin choisit une clé pour Grist",
    file: ACCESS,
    from: '  "deployment-config": "none",',
    to: '  "deployment-config": "deployment",',
    suite: CONFIG_SUITE,
  },
  {
    name: "une configuration absente ne rend pas Grist indisponible",
    file: APP_ACCESS,
    from: 'if (auth?.kind === "deployment-config" && !facts.hasCredential)',
    to: "if (false)",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'état de Grist suit la clé du coffre gardée sur la ligne",
    file: STORE_APP_ACCESS,
    from: 'entry?.auth.kind === "deployment-config"\n              ? closedEntryRefusal(entry) === null',
    to: "false\n              ? closedEntryRefusal(entry) === null",
    suite: INTEGRATION,
  },

  // Ce que lit l'administrateur : les variables à poser, au démarrage, à l'ajout, à l'approbation.
  {
    name: "l'ajout de Grist sans configuration ne dit pas quoi poser",
    file: SERVERS,
    from: "configurationRefusal(catalogueEntry(input.key)),",
    to: "null,",
    suite: INTEGRATION,
  },
  {
    name: "la relecture des outils au démarrage écrit la phrase du modèle",
    file: SERVERS,
    from: 'const closed = closedEntryRefusal(entry, process.env, "admin");',
    to: "const closed = closedEntryRefusal(entry);",
    suite: INTEGRATION,
  },
  {
    name: "l'approbation d'une demande Grist ne dit pas quoi poser",
    file: CATALOGUE,
    from: 'return entry?.auth.kind === "deployment-config"',
    to: "return false",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'approbation d'une demande Grist demande une adresse à saisir",
    file: ROUTES,
    from: "if (entry.host === null && entry.configuredBy === undefined)",
    to: "if (entry.host === null)",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'approbation d'une demande, Grist fermé, demande un jeton",
    file: ROUTES,
    from: "configurationRefusal(inspected.entry) ??",
    to: "null ??",
    suite: ROUTE_SUITE,
  },

  // Les outils : rangés, et les écritures soumises à chaque fois.
  {
    name: "une écriture Grist n'est plus une écriture revue",
    file: CATALOGUE,
    from: 'writeTools: Object.freeze(["add_records", "update_records"]),',
    to: 'writeTools: Object.freeze(["add_records"]),',
    suite: CONFIG_SUITE,
  },
  {
    name: "une lecture Grist n'est plus une lecture revue",
    file: CATALOGUE,
    from: 'readTools: Object.freeze(["list_documents", "list_tables", "read_records"]),',
    to: 'readTools: Object.freeze(["list_documents", "list_tables"]),',
    suite: CONFIG_SUITE,
  },
  {
    name: "la mise à jour n'est plus soumise à chaque fois",
    file: CATALOGUE,
    from: 'alwaysAsk: Object.freeze(["add_records", "update_records"]),',
    to: 'alwaysAsk: Object.freeze(["add_records"]),',
    suite: CONFIG_SUITE,
  },
  {
    name: "l'ajout n'est plus soumis à chaque fois",
    file: CATALOGUE,
    from: 'alwaysAsk: Object.freeze(["add_records", "update_records"]),',
    to: 'alwaysAsk: Object.freeze(["update_records"]),',
    suite: INTEGRATION,
  },

  // Avant la carte : ce que seul Grist sait, demandé avant de soumettre l'écriture.
  {
    name: "le refus avant la carte n'est pas demandé au transport",
    file: CALLS,
    from: "if (early) {",
    to: "if (false) {",
    suite: INTEGRATION,
  },

  // Le transport : la clé, l'adresse, les redirections.
  {
    name: "une connexion qui nomme une autre adresse est suivie",
    file: GRIST,
    from: 'connection.url.replace(/\\/+$/, "") !== configuration.apiUrl',
    to: "false",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une redirection est suivie",
    file: GRIST,
    from: 'redirect: "manual",',
    to: 'redirect: "follow",',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une réponse 3xx est lue comme un refus de Grist",
    file: GRIST,
    from: "if (response.status >= 300 && response.status < 400) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un refus du transport est rendu comme une erreur de Grist",
    file: GRIST,
    from: "if (error.refusal) throw new PluginRefusedError(error.message, null);",
    to: "if (false) throw new PluginRefusedError(error.message, null);",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une clé refusée ne dit pas quelle variable vérifier",
    file: GRIST,
    from: "if (status === 401) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },

  // L'organisation réservée, vérifiée à chaque appel.
  {
    name: "un document d'une autre organisation est admis",
    file: GRIST,
    from: "if (document?.workspace?.org?.id !== orgId) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un document que Grist ne montre pas est une erreur, pas un refus",
    file: GRIST,
    from: "  if (answer.status === 403 || answer.status === 404) {\n    return refuse(GRIST_REFUSALS.outsideSpace());",
    to: "  if (answer.status === 403 || answer.status === 404) {\n    return fail(GRIST_REFUSALS.outsideSpace());",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le document appelé n'est pas celui que Grist a vérifié",
    file: GRIST,
    from: "  return {\n    canonical,",
    to: "  return {\n    canonical: docId,",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un document vérifié sans identifiant valable est appelé",
    file: GRIST,
    from: "if (!canonical) return refuse(GRIST_REFUSALS.outsideSpace());",
    to: "",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une organisation d'identifiant 0 est admise",
    file: GRIST,
    from: "id <= 0) {\n    return fail(\n      `Grist a répondu sans l'identifiant de l'organisation",
    to: "id < 0) {\n    return fail(\n      `Grist a répondu sans l'identifiant de l'organisation",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le dossier d'exemples de Grist est listé",
    file: GRIST,
    from: "if (workspace.isSupportWorkspace === true) continue;",
    to: "",
    suite: TRANSPORT_SUITE,
  },

  // Les identifiants venus du modèle.
  {
    name: "un docId peut changer de segment",
    file: GRIST,
    from: "const DOC_ID = /^[A-Za-z0-9]{1,100}$/;",
    to: "const DOC_ID = /^[A-Za-z0-9./]{1,100}$/;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un docId peut dépasser 100 caractères",
    file: GRIST,
    from: "const DOC_ID = /^[A-Za-z0-9]{1,100}$/;",
    to: "const DOC_ID = /^[A-Za-z0-9]{1,200}$/;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un tableId peut commencer par _ (tables de métadonnées)",
    file: GRIST,
    from: "const TABLE_ID = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;",
    to: "const TABLE_ID = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un tableId peut dépasser 100 caractères",
    file: GRIST,
    from: "const TABLE_ID = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;",
    to: "const TABLE_ID = /^[A-Za-z][A-Za-z0-9_]{0,199}$/;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une table cachée d'import est admise",
    file: GRIST,
    from: '!value.startsWith("GristHidden_")',
    to: "true",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "list_tables montre les tables de métadonnées",
    file: GRIST,
    from: "(table) => tableIdOf(table.id) !== null,",
    to: "() => true,",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un filtre peut nommer autre chose qu'une colonne",
    file: GRIST,
    from: "if (!columnIdOf(column) || !Array.isArray(values)) return refuse(refusal);",
    to: "if (!Array.isArray(values)) return refuse(refusal);",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un tri peut nommer autre chose qu'une colonne",
    file: GRIST,
    from: 'if (typeof item !== "string" || !columnIdOf(item.replace(/^-/, "")))',
    to: 'if (typeof item !== "string")',
    suite: TRANSPORT_SUITE,
  },

  // Les limites de la spec 05.
  {
    name: "30 secondes deviennent 60",
    file: GRIST,
    from: "export const GRIST_TIMEOUT_MS = 30_000;",
    to: "export const GRIST_TIMEOUT_MS = 60_000;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "Grist qui ne répond pas est une erreur, pas un refus",
    file: GRIST,
    from: 'if (error instanceof Error && error.name === "TimeoutError") {',
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "101 documents au lieu de 100",
    file: GRIST,
    from: "export const MAX_DOCUMENTS = 100;",
    to: "export const MAX_DOCUMENTS = 101;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "101 tables au lieu de 100",
    file: GRIST,
    from: "export const MAX_TABLES = 100;",
    to: "export const MAX_TABLES = 101;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "101 enregistrements lus au lieu de 100",
    file: GRIST,
    from: "export const MAX_RECORDS_READ = 100;",
    to: "export const MAX_RECORDS_READ = 101;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "la lecture ne demande pas un enregistrement de plus pour savoir s'il y en a d'autres",
    file: GRIST,
    from: "limit: String(MAX_RECORDS_READ + 1),",
    to: "limit: String(MAX_RECORDS_READ),",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "21 enregistrements écrits au lieu de 20",
    file: GRIST,
    from: "export const MAX_RECORDS_WRITTEN = 20;",
    to: "export const MAX_RECORDS_WRITTEN = 21;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "21 colonnes écrites au lieu de 20",
    file: GRIST,
    from: "export const MAX_FIELDS = 20;",
    to: "export const MAX_FIELDS = 21;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un texte de 2 001 caractères est écrit",
    file: GRIST,
    from: "export const MAX_TEXT_CHARS = APPROVAL_PREVIEW_CHARS;",
    to: "export const MAX_TEXT_CHARS = APPROVAL_PREVIEW_CHARS + 1;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une réponse de 2 000 001 caractères est lue",
    file: GRIST,
    from: "export const MAX_GRIST_RESPONSE_CHARS = 2_000_000;",
    to: "export const MAX_GRIST_RESPONSE_CHARS = 2_000_001;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une erreur de 20 001 caractères est lue",
    file: GRIST,
    from: "const MAX_GRIST_ERROR_CHARS = 20_000;",
    to: "const MAX_GRIST_ERROR_CHARS = 20_001;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le détail d'une erreur ne suit plus la règle : ni coupé à 300 caractères, ni sans adresse",
    file: GRIST,
    // #367, point 5 : le détail suit la règle de l'erreur de Graph ; la coupe est la même. #472 :
    // cette règle est celle du détail d'une erreur (`messageDuReseau`), qui retire aussi l'adresse.
    from: '? messageDuReseau(said) : ""',
    to: '? markdownText(surUneLigne(said).trim()) : ""',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le résultat n'est pas coupé à 20 000 caractères pour le modèle",
    file: GRIST,
    from: '    ...asResult(lines.join("\\n")),\n    identifiers: { docId, tableId },',
    to: '    text: lines.join("\\n"),\n    isError: false,\n    truncated: false,\n    identifiers: { docId, tableId },',
    suite: TRANSPORT_SUITE,
  },

  // Les écritures : la forme, puis les colonnes.
  {
    name: "une colonne au nom de clé passe, l'inspection ne voyant que la forme en tableau",
    file: GRIST,
    from: "const inspection = inspectToolArguments({ records: recordsOf(plan) });",
    to: "const inspection = inspectToolArguments(args);",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le refus pour secret perd le verdict de l'inspection (#144)",
    file: GRIST,
    from: "throw new Stop(GRIST_SECRET_REFUSAL, true, inspection);",
    to: "throw new Stop(GRIST_SECRET_REFUSAL, true);",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le refus pour secret de Grist est consigné en before_approval (#144)",
    file: CALLS,
    from: 'const secret =\n          typeof early !== "string" && "inspection" in early\n            ? early.inspection\n            : null;',
    to: "const secret = null;",
    suite: INTEGRATION,
  },
  {
    name: "Grist injoignable pendant une écriture : rien ne dit de relire",
    file: GRIST,
    from: 'nothing:\n      "Rien ne dit que l\'écriture a eu lieu : relis les enregistrements avant de réessayer.",',
    to: 'nothing: "Rien n\'a été écrit.",',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une limite de requêtes de Grist passe pour un refus de la requête",
    file: GRIST,
    from: "if (status === 429) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un texte trop long pour la carte est écrit",
    file: GRIST,
    from: "if (value.length > MAX_TEXT_CHARS) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un nombre infini est écrit",
    file: GRIST,
    from: "if (Number.isFinite(value)) return value;",
    to: "return value;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne est nommée deux fois",
    file: GRIST,
    from: "if (columns.includes(column)) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un enregistrement porte moins de valeurs que de colonnes",
    file: GRIST,
    from: "if (!Array.isArray(values) || values.length !== columns.length) {",
    to: "if (!Array.isArray(values)) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une mise à jour désigne un enregistrement par autre chose qu'un entier positif",
    file: GRIST,
    from: '      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {',
    to: '      if (typeof id !== "number") {',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un enregistrement est mis à jour deux fois",
    file: GRIST,
    from: "if (ids.includes(id)) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne inconnue est écrite",
    file: GRIST,
    from: "    if (!column) {\n      return refuse(\n        `La table ",
    to: "    if (false) {\n      return refuse(\n        `La table ",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne de formule est écrite",
    file: GRIST,
    from: 'if (kind === "formula") return refuse(GRIST_REFUSALS.formulaColumn(name));',
    to: "",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne vide est écrite",
    file: GRIST,
    from: 'if (kind === "empty") {',
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne vide est prise pour une colonne de données",
    file: GRIST,
    from: 'if (fields.isFormula === false) return "data";',
    to: 'if (fields.isFormula === false || fields.formula === "") return "data";',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une colonne vide est prise pour une formule",
    file: GRIST,
    from: 'return fields.formula === "" ? "empty" : "formula";',
    to: 'return "formula";',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "les colonnes ne sont pas vérifiées de nouveau au moment d'écrire",
    file: GRIST,
    // Escouade (#379) : l'appel porte aussi l'arrêt du tour, d'où les lignes.
    from: "const plan = await checkedWrite(\n    configuration,\n    toolName,\n    args,\n    timeoutMs,\n    arret,\n  );",
    to: "const plan = writePlan(toolName, args);",
    suite: TRANSPORT_SUITE,
  },
];

/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(suite: string): Promise<Jugement> {
  const run = await lancerSuite(["test", suite], { cwd: SERVER });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(SERVER, mutant.file),
    edits: [[mutant.from, mutant.to]],
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
// Les suites d'intégration demandent une vraie base.
const measured = CHOISIS.filter(
  (mutant) => database || !mutant.suite.endsWith(".integration.test.ts"),
);
for (const suite of new Set(measured.map((mutant) => mutant.suite))) {
  if (!sansEchec(await runSuite(suite))) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of measured) {
  const path = join(SERVER, mutant.file);
  const original = readFileSync(path, "utf8");
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const from = mutant.from.replace(/\n/g, eol);
  const to = mutant.to.replace(/\n/g, eol);
  const count = original.split(from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
  const jugement = await avecLeFichierMute(
    path,
    original,
    original.replace(from, () => to),
    () => runSuite(mutant.suite),
  );
  results.push({ name: `${mutant.n}. ${mutant.name}`, jugement });
}

for (const { name, jugement } of results) {
  console.log(ligneDuJugement(jugement, name));
}
const unmeasured = CHOISIS.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(
    `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
  );
}
process.exit(
  bilanDesMutants(
    results.map((result) => result.jugement.verdict),
    unmeasured.length,
  ),
);
