// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'identité (#24, #115) : le nom du produit que le paquet donne, partout où un collègue IA
 * ou une personne le lit, et le sous-titre « Powered by OpenBot » des anciens collègues IA.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-identite.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-identite.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie une ligne, lance les suites qui doivent la tenir, puis remet le fichier
 * octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur
 * d'import ou un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant,
 * si un texte à muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou
 * si un mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit
 * sont annoncés non mesurés, et le script sort en erreur.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH.
 *
 * Sur le modèle de `mutants-menage-v1.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const TENANT = "server/tests/tenant-package.test.ts";
const IDENTITY = "server/tests/identite-produit.test.ts";
const OAUTH = "server/tests/plugin-oauth.test.ts";
const HARNESSES = "shared/harnesses.test.ts";
const APP_FRENCH = "app/tests/chemin-francais-24.test.tsx";
const GUARD = "app/tests/interface-en-francais-imports.test.ts";
const ATTACHMENTS = "server/tests/attachment-routes.test.ts";
const VOCABULARY = "server/tests/store-vendor-vocabulary.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([TENANT, ATTACHMENTS, VOCABULARY]);

const PACKAGE = "server/src/tenant-package.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "#115" | "#24";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // #115 : le sous-titre des anciens collègues IA. Escouade (#354) : depuis #121, les anciens noms
  // sont une liste (OpenBot, Escouade, et ceux que le déploiement a notés), dont le nom du paquet est
  // retiré ; les deux premiers mutants visent cette liste.
  {
    name: "l'ancien sous-titre « Powered by OpenBot » passe tel quel",
    group: "#115",
    file: PACKAGE,
    from: "    ...new Set([OPENBOT_HARNESS_NAME, DEFAULT_PRODUCT_NAME, ...recordedNames]),",
    to: "    ...new Set([DEFAULT_PRODUCT_NAME, ...recordedNames]),",
    suites: [TENANT],
  },
  {
    name: "le nom du paquet compte parmi ses anciens noms : le paquet OpenBot a des sous-titres à réécrire",
    group: "#115",
    file: PACKAGE,
    from: "  ].filter((name) => name !== productName);",
    to: "  ];",
    suites: [TENANT],
  },
  {
    name: "un sous-titre que la personne a réécrit change aussi",
    group: "#115",
    file: PACKAGE,
    from: "            eq(agentProfiles.title, former),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "            sql`starts_with(${agentProfiles.title}, ${former})`,",
    suites: [TENANT],
  },
  {
    name: "un collègue IA qui tourne ailleurs change aussi",
    group: "#115",
    file: PACKAGE,
    from: '                    eq(agentTable.type, "built_in"),',
    to: "                    undefined,",
    suites: [TENANT],
  },
  {
    name: "un collègue IA que le paquet déclare change aussi",
    group: "#115",
    file: PACKAGE,
    from: "                      ? notInArray(agentTable.id, declaredAgentIds)",
    to: "                      ? undefined",
    suites: [TENANT],
  },
  {
    name: "le nouveau sous-titre dit un nom figé, pas celui du paquet",
    group: "#115",
    file: PACKAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      [`Powered by ${name}`, `Powered by ${productName}`],",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "      [`Powered by ${name}`, `Powered by Escouade`],",
    suites: [TENANT],
  },
  {
    name: "la graine du collègue IA de départ reprend l'ancienne constante",
    group: "#115",
    file: PACKAGE,
    from: "      : tenantPackage.productName;",
    to: "      : OPENBOT_HARNESS_NAME;",
    suites: [TENANT],
  },
  // #115 : les refus et erreurs d'outils que lit le collègue IA.
  {
    name: "un refus de navigation dit OpenBot",
    group: "#115",
    file: "server/src/computer/target.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      reason: `That address holds ${productName()}'s own cloud keys, so the Bot can never open it.`,",
    to: "      reason: `That address holds OpenBot's own cloud keys, so the Bot can never open it.`,",
    suites: [IDENTITY],
  },
  {
    name: "un nouvel essai dit OpenBot",
    group: "#115",
    file: "server/src/plugins/transient.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "${productName()} tried it ${tries} times",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "OpenBot tried it ${tries} times",
    suites: [IDENTITY],
  },
  {
    name: "les dossiers disent un nom lu à l'import",
    group: "#115",
    file: "server/src/host-access/tools.ts",
    from: "  const product = productName();",
    to: '  const product = "Escouade";',
    suites: [IDENTITY],
  },
  {
    name: "le fournisseur OAuth lit OpenBot",
    group: "#115",
    file: "server/src/plugins/oauth.ts",
    from: "        client_name: productName(),",
    to: '        client_name: "OpenBot",',
    suites: [OAUTH],
  },
  {
    name: "une pièce jointe illisible dit OpenBot",
    group: "#115",
    file: "server/src/channels/attachments.ts",
    // Escouade (#187) : la phrase est au catalogue (`attachment.type_refused`) ; le nom du produit
    // lui arrive par ses `params`.
    from: "          type: describeType(mimeType),\n          product: productName(),\n",
    to: '          type: describeType(mimeType),\n          product: "OpenBot",\n',
    suites: [ATTACHMENTS],
  },
  {
    name: "le refus d'un nom réservé à une application connectée dit OpenBot",
    group: "#115",
    file: "server/src/plugins/plugin-store/context.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "is an app people connect through ${productName()}, and people",
    to: "is an app people connect through OpenBot, and people",
    suites: [VOCABULARY],
  },
  // #115 : un accesseur redevenu propriété lirait le nom à l'import.
  {
    name: "le navigateur de la personne fige le nom dans son refus",
    group: "#115",
    file: "server/src/browser/routes.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "  get notSetUp() {\n    return `Your browser can't open right now. Ask an admin to check ${productName()}'s setup.`;\n  },",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "  notSetUp: `Your browser can't open right now. Ask an admin to check ${productName()}'s setup.`,",
    suites: [IDENTITY],
  },
  {
    name: "le navigateur d'un collègue IA fige le nom dans son refus",
    group: "#115",
    file: "server/src/browser/bot-browser.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "  get clearedNotFinished() {\n    return `The Bot's browser was cleared, but ${productName()} couldn't finish. Clear it again.`;\n  },",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "  clearedNotFinished: `The Bot's browser was cleared, but ${productName()} couldn't finish. Clear it again.`,",
    suites: [IDENTITY],
  },
  // #115 : les petits points de la revue de #113.
  {
    name: "un sous-titre français ne suit plus le renommage d'un framework",
    group: "#115",
    file: "shared/harnesses.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '        new RegExp(`(Powered by|Fonctionne avec) ${escaped}(?![\\\\w(])`, "g"),',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: '        new RegExp(`(Powered by) ${escaped}(?![\\\\w(])`, "g"),',
    suites: [HARNESSES],
  },
  {
    name: "les recherches restent en anglais dans l'interface",
    group: "#115",
    file: "app/src/lib/i18n/tool-words.ts",
    from: "  return appNameIn(server, tool, locale());",
    to: "  return appNameIn(server, tool);",
    suites: [APP_FRENCH],
  },
  {
    name: "le garde-fou laisse importer appToolName en anglais",
    group: "#115",
    file: GUARD,
    // Escouade (#255) : le motif nomme aussi `approvalPhrase` et `approvalWords`, après `appToolName`.
    from: "ownToolAttempt|appToolName|approvalPhrase",
    to: "ownToolAttempt|approvalPhrase",
    suites: [GUARD],
  },
  // #24 : le chemin français, qui n'avait que des tests en anglais.
  {
    name: "le sous-titre d'un nouveau collègue IA reste en anglais",
    group: "#24",
    // Escouade (#354) : la fiche le tient de `productSubtitle` depuis #121.
    file: "app/src/lib/agents/subtitle.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "  return t(`Fonctionne avec ${PRODUCT}`, `Powered by ${PRODUCT}`);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "  return `Powered by ${PRODUCT}`;",
    suites: [APP_FRENCH],
  },
  {
    name: "l'indicateur du fil reste en anglais",
    group: "#24",
    file: "app/src/components/channels/chat-transcript.tsx",
    from: '      {t("Réflexion…", "Thinking")}',
    to: '      {"Thinking"}',
    suites: [APP_FRENCH],
  },
];

/**
 * Escouade (#364) : le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous
 * les mutants, mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne, et
 * une suite qui la dépasse est arrêtée avec son groupe de processus, le mutant comptant comme tué
 * (« délai ») ; le fichier muté est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle
 * des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
