// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du ménage v1 (#42, #37) : les collègues IA à adresse externe réservés aux
 * administrateurs, et la traduction des refus (refus de validation, politique du déploiement) sans
 * changer le texte rendu au modèle.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-menage-v1.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-menage-v1.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie une ligne de la règle, lance les suites qui doivent la tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une
 * erreur d'import ou un plantage ne compte pas, ce n'est pas une suite qui voit la différence. Le
 * script sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît pas une fois
 * exactement, si un fichier n'est pas rendu tel quel, ou si un mutant survit. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH :
 * le client SQL de Bun 1.3 laisse une transaction ouverte après une erreur et bloque la suite
 * d'intégration ; la CI utilise la version de `packageManager`.
 *
 * Sur le modèle de `mutants-invitation.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const EXTERNAL_BOTS = "server/tests/external-bots.integration.test.ts";
const AGENT_ROUTES = "server/tests/agent-routes.test.ts";
const POLICY_FRENCH = "server/tests/policy-refusal-french.test.ts";
const COMPUTER_POLICY = "server/tests/computer-policy.test.ts";
const OUTCOMES = "shared/approval-outcomes.test.ts";
const APP_FRENCH = "app/tests/interface-en-francais.test.tsx";
const NEW_BOT = "app/tests/new-bot-sheet.test.tsx";
const THIS_COMPUTER = "app/tests/this-computer-hors-bureau.test.ts";
const DEVICES = "app/tests/devices-settings.test.tsx";
const COMPUTERS_PAGE = "app/tests/personal-settings.test.tsx";
const BOT_AUDIT = "server/tests/bot-lifecycle-audit.test.ts";
const ON_THIS_MACHINE = "server/tests/agent-on-this-machine.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([EXTERNAL_BOTS]);

const RULE = "server/src/agents/external-endpoint.ts";
const ROUTES = "server/src/agents/routes.ts";
const LOADER = "server/src/agents/runtime-agents.ts";
const PROFILES = "server/src/agents/profile-store.ts";
const UNAVAILABLE = "toolkit/src/copilotkit/agents.ts";
const REFUSAL = "shared/policy-refusal.ts";
const POLICY = "server/src/computer/policy.ts";
const APPROVAL_OUTCOMES = "shared/approval-outcomes.ts";
const SERVER_WORDS = "app/src/lib/i18n/server-words.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  /** #42, #37 ou « écrans » (les écrans sans effet masqués). */
  group: "#42" | "#37" | "écrans";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // #42 : la règle.
  {
    name: "un non-administrateur peut choisir une adresse externe",
    group: "#42",
    file: RULE,
    from: 'return role === "admin";',
    to: "return true;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "tout collègue IA externe part au lancement",
    group: "#42",
    file: RULE,
    from: 'return holder.fromPackage || holder.ownerRole === "admin";',
    to: "return true;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le collègue IA externe du paquet de l'exploitant est refusé",
    group: "#42",
    file: RULE,
    from: 'return holder.fromPackage || holder.ownerRole === "admin";',
    to: 'return holder.ownerRole === "admin";',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un propriétaire quelconque suffit pour partir",
    group: "#42",
    file: RULE,
    from: 'return holder.fromPackage || holder.ownerRole === "admin";',
    to: "return holder.fromPackage || holder.ownerRole !== null;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "sans détenteur connu, il part (ouvert par défaut)",
    group: "#42",
    file: RULE,
    from: "if (!holder) return false;",
    to: "if (!holder) return true;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "aucune adresse n'est externe",
    group: "#42",
    file: RULE,
    from: "return !isManagedEndpoint(endpoint.trim(), managedEndpoints);",
    to: "return false;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un collègue IA sans adresse passe pour externe",
    group: "#42",
    file: RULE,
    from: 'endpoint.trim() === "") return false;',
    to: 'endpoint.trim() === "") return true;',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "en mode mono-utilisateur, la seule personne n'est plus administrateur",
    group: "#42",
    file: RULE,
    from: 'return singleUser || owner.adminRow ? "admin" : "user";',
    to: 'return owner.adminRow ? "admin" : "user";',
    suites: [EXTERNAL_BOTS],
  },
  // #42 : chaque entrée du serveur.
  {
    name: "une coquille à l'essai de connexion est refusée comme adresse externe",
    group: "#42",
    file: ROUTES,
    from: "readsAsHttpUrl(body.endpoint) &&",
    to: "true &&",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "la modification ignore le mode mono-utilisateur",
    group: "#42",
    file: PROFILES,
    from: "const singleUser = options.singleUser === true;",
    to: "const singleUser = false;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "la création ne vérifie plus le rôle",
    group: "#42",
    file: ROUTES,
    from: "external(parsed.value.endpoint) &&",
    to: "false &&",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "l'essai de connexion ne vérifie plus le rôle",
    group: "#42",
    file: ROUTES,
    from: "external(body.endpoint) &&",
    to: "false &&",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un non-administrateur essaie un agent sur sa propre machine, et la requête part",
    group: "#42",
    file: ROUTES,
    from: "external(body.endpoint) &&",
    to: "false &&",
    suites: [ON_THIS_MACHINE],
  },
  {
    name: "la modification ne vérifie plus une nouvelle adresse externe",
    group: "#42",
    file: ROUTES,
    from: "if (asked !== undefined && external(asked)) {",
    to: "if (false) {",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "renvoyer l'adresse enregistrée telle quelle est refusé (ancien collègue IA bloqué)",
    group: "#42",
    file: ROUTES,
    from: "if (current && !sameAddress(asked, current.endpoint)) {",
    to: "if (current) {",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un administrateur pose une adresse externe sur le collègue IA d'un non-administrateur",
    group: "#42",
    file: ROUTES,
    from: "if (!mayRunExternalBot(await store.externalHolder(agentId))) {",
    to: "if (false) {",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "la copie ne vérifie plus le rôle",
    group: "#42",
    file: ROUTES,
    from: "if (source && external(source.endpoint)) {",
    to: "if (false) {",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un refus est inscrit sous une autre action du registre",
    group: "#42",
    file: ROUTES,
    from: '"bot.external_endpoint_refused", agentId',
    to: '"bot.isolation_refused", agentId',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le harnais choisi à l'installation passe pour externe",
    group: "#42",
    file: ROUTES,
    from: "const ownEndpoints = [...(managedRun?.endpoints ?? []), managedEndpoint];",
    to: "const ownEndpoints = [managedEndpoint];",
    suites: [EXTERNAL_BOTS, AGENT_ROUTES],
  },
  // #42 : le registre garde l'adresse sans secret.
  {
    name: "la création inscrit l'adresse avec ses identifiants et sa chaîne de requête",
    group: "#42",
    file: ROUTES,
    from: "? { endpoint: endpointForRecord(parsed.value.endpoint) }\n              : {}),\n            hasKey:",
    to: "? { endpoint: parsed.value.endpoint }\n              : {}),\n            hasKey:",
    suites: [BOT_AUDIT],
  },
  {
    name: "la modification inscrit l'adresse avec ses identifiants et sa chaîne de requête",
    group: "#42",
    file: ROUTES,
    from: "? { endpoint: endpointForRecord(parsed.value.endpoint) }\n              : {}),\n            ...(parsed.value.auth",
    to: "? { endpoint: parsed.value.endpoint }\n              : {}),\n            ...(parsed.value.auth",
    suites: [BOT_AUDIT],
  },
  {
    name: "le lancement refusé inscrit l'adresse avec ses identifiants et sa chaîne de requête",
    group: "#42",
    file: LOADER,
    from: "const endpoint = endpointForRecord(agent.endpoint);",
    to: "const endpoint = agent.endpoint;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le serveur inscrit un lancement refusé sous une autre action",
    group: "#42",
    file: LOADER,
    from: 'eventType: "bot.external_endpoint_refused",',
    to: 'eventType: "bot.isolation_refused",',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le serveur inscrit un lancement refusé comme une création",
    group: "#42",
    file: LOADER,
    from: 'attempted: "run",',
    to: 'attempted: "create",',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le serveur inscrit le compte local comme auteur du lancement",
    group: "#42",
    file: LOADER,
    from: "...(actor.id !== localAccountId ? { actorUserId: actor.id } : {}),",
    to: "...{ actorUserId: actor.id },",
    suites: [EXTERNAL_BOTS],
  },
  // #42 : au lancement, quelle que soit l'origine de la ligne.
  {
    name: "le chargeur ignore le mode mono-utilisateur",
    group: "#42",
    file: LOADER,
    from: "const singleUser = options.singleUser === true;",
    to: "const singleUser = false;",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un collègue IA Mastra échappe à la règle du lancement",
    group: "#42",
    file: LOADER,
    from: 'agent.type === "remote_ag_ui" || agent.type === "remote_mastra";',
    to: 'agent.type === "remote_ag_ui";',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le chargeur prend le harnais choisi à l'installation pour externe",
    group: "#42",
    file: LOADER,
    from: "const ownEndpoints = [managedAgent?.endpoint, managedAgent?.alsoRun];",
    to: "const ownEndpoints = [managedAgent?.endpoint];",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le chargeur ne vérifie plus l'adresse externe",
    group: "#42",
    file: LOADER,
    from: "isExternalEndpoint(agent.endpoint, ownEndpoints) &&",
    to: "false &&",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le chargeur lit le mauvais rôle du propriétaire",
    group: "#42",
    file: LOADER,
    from: 'eq(userRoles.role, "admin"),',
    to: 'eq(userRoles.role, "user"),',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le chargeur prend toute ligne pour une ligne du paquet",
    group: "#42",
    file: LOADER,
    from: "fromPackage: row.packageId !== null,",
    to: "fromPackage: true,",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un lancement refusé n'est plus inscrit au registre",
    group: "#42",
    file: LOADER,
    from: "onExternalRunRefused({ actor, agentId: agent.id, endpoint }),",
    to: "undefined,",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "l'agent indisponible n'appelle plus l'inscription au registre",
    group: "#42",
    file: UNAVAILABLE,
    from: "this.onRun?.();",
    to: "",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "le détenteur lu par la modification a le mauvais rôle",
    group: "#42",
    file: PROFILES,
    from: 'eq(userRoles.role, "admin"),',
    to: 'eq(userRoles.role, "user"),',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "tout propriétaire passe pour administrateur à la modification",
    group: "#42",
    file: PROFILES,
    from: "adminRow: row.adminRole !== null",
    to: "adminRow: true",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "tout propriétaire passe pour administrateur au lancement",
    group: "#42",
    file: LOADER,
    from: "adminRow: row.ownerIsAdmin !== null",
    to: "adminRow: true",
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "un collègue IA sans propriétaire passe pour celui d'un administrateur",
    group: "#42",
    file: RULE,
    from: "if (owner.userId === null) return null;",
    to: 'if (owner.userId === null) return "admin";',
    suites: [EXTERNAL_BOTS],
  },
  {
    name: "toute ligne passe pour une ligne du paquet à la modification",
    group: "#42",
    file: PROFILES,
    from: "fromPackage: row.packageId !== null,",
    to: "fromPackage: true,",
    suites: [EXTERNAL_BOTS],
  },
  // #37 : le texte rendu au modèle ne change pas.
  {
    name: "le début de la phrase rendue au modèle change",
    group: "#37",
    file: REFUSAL,
    from: `"This deployment's policy does not allow that: ";`,
    to: `"This deployment's policy does not permit that: ";`,
    suites: [POLICY_FRENCH, COMPUTER_POLICY],
  },
  {
    name: "la commande refusée est nommée autrement pour le modèle",
    group: "#37",
    file: REFUSAL,
    from: "return `the command \\`",
    to: "return `command \\`",
    suites: [POLICY_FRENCH, COMPUTER_POLICY],
  },
  {
    name: "le fichier refusé est nommé autrement pour le modèle",
    group: "#37",
    file: REFUSAL,
    from: "return `the file ",
    to: "return `file ",
    suites: [POLICY_FRENCH, COMPUTER_POLICY],
  },
  {
    name: "la politique décrit une commande comme un fichier",
    group: "#37",
    file: POLICY,
    from: '{ kind: "command", command: context.command },',
    to: '{ kind: "file", path: context.command },',
    suites: [POLICY_FRENCH, COMPUTER_POLICY],
  },
  // #37 : la relecture en français.
  {
    name: "la règle est cherchée depuis le début (une commande peut contenir ses mots)",
    group: "#37",
    file: REFUSAL,
    from: "const at = body.lastIndexOf(RULE_MARKER);",
    to: "const at = body.indexOf(RULE_MARKER);",
    suites: [POLICY_FRENCH],
  },
  {
    name: "les trois raisons fixes ne sont plus traduites",
    group: "#37",
    file: REFUSAL,
    from: "const fixed = FIXED_FR.get(text.trim());",
    to: "const fixed = undefined;",
    suites: [POLICY_FRENCH, APP_FRENCH],
  },
  {
    name: "l'issue d'une étape est toujours dite en français",
    group: "#37",
    file: APPROVAL_OUTCOMES,
    from: "if (known) return known[language];",
    to: "if (known) return known.fr;",
    suites: [OUTCOMES],
  },
  {
    name: "la langue par défaut de l'issue d'une étape devient le français",
    group: "#37",
    file: APPROVAL_OUTCOMES,
    from: 'language: OutcomeLanguage = "en",',
    to: 'language: OutcomeLanguage = "fr",',
    suites: [OUTCOMES],
  },
  {
    name: "un refus de la politique n'est plus traduit dans l'issue d'une étape",
    group: "#37",
    file: APPROVAL_OUTCOMES,
    // Escouade (#835) : relu en anglais aussi, pour la précision d'un refus jugé au focus.
    from: "const policy = policyRefusalForPerson(text, language);",
    to: "const policy = undefined;",
    suites: [APP_FRENCH],
  },
  {
    name: "« Not done » et « Not run » ne sont plus traduits",
    group: "#37",
    file: APPROVAL_OUTCOMES,
    from: 'return language === "fr" ? notDoneForPerson(first) : first;',
    to: "return first;",
    suites: [APP_FRENCH],
  },
  {
    name: "« You declined it. » revient en anglais",
    group: "#37",
    file: APPROVAL_OUTCOMES,
    from: `fr: "Vous l'avez refusé." }],`,
    to: `fr: "You declined it." }],`,
    suites: [APP_FRENCH],
  },
  {
    name: "l'interface ne passe plus sa langue",
    group: "#37",
    file: SERVER_WORDS,
    from: "return serverWords(outcomeIn(text, locale()));",
    to: "return serverWords(outcomeIn(text));",
    suites: [APP_FRENCH],
  },
  // Les écrans sans effet masqués.
  {
    name: "« Connecter un agent externe » est proposé à tous",
    group: "écrans",
    file: "app/src/components/agents/new-bot-sheet.tsx",
    from: '{step === "about" && builtInAvailable && admin && (',
    to: '{step === "about" && builtInAvailable && (',
    suites: [NEW_BOT],
  },
  {
    name: "Réglages → Cet ordinateur reste ouvert hors de l'application de bureau",
    group: "écrans",
    file: "app/src/routes/_authed/settings/this-computer.tsx",
    from: "if (desktopShell() === null)",
    to: "if (false)",
    suites: [THIS_COMPUTER],
  },
  {
    name: "« Vos appareils » reste affiché sans notification ni appareil",
    group: "écrans",
    file: "app/src/components/settings/devices.tsx",
    from: "if (reach.data && !reach.data.available.push && !reach.data.devices.length)",
    to: "if (false)",
    suites: [DEVICES],
  },
  {
    name: "« Vos appareils » disparaît quand les notifications ne se lisent pas",
    group: "écrans",
    file: "app/src/components/settings/devices.tsx",
    from: "if (reach.data && !reach.data.available.push && !reach.data.devices.length)",
    to: "if (!reach.data?.available.push && !reach.data?.devices.length)",
    suites: [DEVICES],
  },
  {
    name: "« Envois récents » reste affiché sans canal ni envoi",
    group: "écrans",
    file: "app/src/components/settings/devices.tsx",
    from: "if (reach.data && !anyChannel && !reach.data.deliveries.length) return null;",
    to: "",
    suites: [DEVICES],
  },
  {
    name: "« Envois récents » disparaît quand les notifications ne se lisent pas",
    group: "écrans",
    file: "app/src/components/settings/devices.tsx",
    from: "if (reach.data && !anyChannel && !reach.data.deliveries.length) return null;",
    to: "if (!anyChannel && !reach.data?.deliveries.length) return null;",
    suites: [DEVICES],
  },
  {
    name: "« L'application de bureau est hors ligne » s'affiche sans réponse du serveur",
    group: "écrans",
    file: "app/src/components/manage/computers-page.tsx",
    from: "{desktop && !connected && !loading ? (",
    to: "{!connected && !loading ? (",
    suites: [COMPUTERS_PAGE],
  },
  {
    name: "« hors ligne » est tu pour un serveur qui ne dit rien du bureau",
    group: "écrans",
    file: "app/src/components/manage/computers-page.tsx",
    from: "desktop={hostAccess.data !== undefined}",
    to: "desktop={hostAccess.data?.desktop === true}",
    suites: [COMPUTERS_PAGE],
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
