// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des règles du connecteur Docs (La Suite) : fermé tant que la configuration manque ou ne
 * vaut rien ; l'hôte de Docs et les adresses du fournisseur d'identité sont ceux de la configuration,
 * jamais ceux d'un appelant ou de la base ; le jeton ne part que vers l'API de Docs, sans suivre de
 * redirection ; la création d'un document est une écriture, soumise à la personne à chaque fois ; un
 * appel ne part jamais sur le compte d'une autre personne ; une carte Slack ou Teams qui coupe une
 * action fermée, ou une action d'un ordinateur (#822) ou un envoi reconnu (#750), fermés ou non, ne
 * l'autorise pas.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-lasuite.ts
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-lasuite.ts 3 7    # seulement ces numéros
 *
 * Chaque mutant modifie une ligne de la règle, lance la suite qui doit la tenir, puis remet le fichier
 * tel qu'il était. Un mutant est tué quand la suite échoue. Le script sort en erreur si une suite
 * échoue sans mutant, ou si un mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seule la
 * suite d'intégration voit sont annoncés non mesurés et le script sort en erreur.
 *
 * Escouade (#517) : un mutant a pour numéro sa place dans la liste, à partir de 1, affiché sur sa
 * ligne. Le script lançait tous ses mutants, quels que soient les numéros donnés.
 *
 * Même forme que `mutants-invitation.ts`. Une copie de travail aux fins de ligne CRLF (Windows,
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
  numerosDemandes,
  verifierLesTextes,
} from "./support/mutants";

const SERVER = join(import.meta.dir, "..");
const APP = join(SERVER, "..", "app");
const CONFIG_SUITE = "tests/lasuite-config.test.ts";
const TRANSPORT_SUITE = "tests/lasuite-docs.test.ts";
const INTEGRATION = "tests/lasuite-docs-connection.integration.test.ts";
const REVOCATION_SUITE = "tests/lasuite-docs-revocation.integration.test.ts";

type Mutant = {
  name: string;
  file: string;
  from: string;
  to: string;
  /** La suite qui doit rougir. */
  suite: string;
  /** Le dossier d'où lancer la suite, et auquel `file` se rapporte : `server/` par défaut. */
  workspace?: "app";
};

const CONFIG = "src/plugins/lasuite.ts";
const CATALOGUE = "src/plugins/catalogue.ts";
const RULE = "src/approvals/always-ask.ts";
const MODEL = "src/plugins/plugin-store/model.ts";
const DOCS = "src/plugins/lasuite-docs.ts";
/** #1769 : la recherche de Fichiers, et la suite qui la tient. */
const DRIVE = "src/plugins/lasuite-drive.ts";
const DRIVE_SUITE = "tests/lasuite-drive.test.ts";
const TRANSPORT = "src/plugins/transport.ts";
const POLICY = "src/approvals/policy.ts";
const CARD = "src/components/approvals/inline-approval.tsx";
const CALLS = "src/plugins/plugin-store/calls.ts";
const TYPES = "src/approvals/types.ts";
const CARD_SUITE = "tests/approval-closed-card-details.test.tsx";
const CHAT = "src/delivery/opentag.ts";
const CHAT_AGENT = "src/delivery/opentag-agent.ts";
const CHAT_SUITE = "tests/delivery-routes.test.ts";
const CONTEXT = "src/plugins/plugin-store/context.ts";
const SERVERS = "src/plugins/plugin-store/servers.ts";
const CONNECTIONS = "src/plugins/plugin-store/connections.ts";

const MUTANTS: Mutant[] = [
  // La configuration : une adresse douteuse ferme, elle n'est jamais admise.
  {
    name: "http est admis sans que l'hôte soit nommé dans MCP_ALLOWED_HOSTS",
    file: CONFIG,
    from: '    url.protocol === "http:" &&',
    to: "    false &&",
    suite: CONFIG_SUITE,
  },
  {
    name: "une adresse qui porte un identifiant est admise",
    file: CONFIG,
    from: "if (url.username || url.password) {",
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "une adresse qui porte un paramètre ou un fragment est admise",
    file: CONFIG,
    from: 'if (url.search || url.hash || raw.includes("?") || raw.includes("#")) {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse des identifiants du cloud est admise quand elle est nommée",
    file: CONFIG,
    from: "if (isNeverAllowedHostname(host)) {",
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'origine de Docs peut porter un chemin",
    file: CONFIG,
    from: 'if (shape === "origin" && url.pathname !== "/") {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "les scopes écrits peuvent se passer d'openid",
    file: CONFIG,
    from: 'if (!scopes.includes("openid")) {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  // Le catalogue : fermé sans configuration, l'hôte et les adresses OAuth de la configuration.
  {
    name: "Docs reste ouvert sans configuration",
    file: CATALOGUE,
    from: 'if (entry?.configuredBy === "lasuite") {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "les adresses OAuth de La Suite ne viennent plus de la configuration",
    file: CATALOGUE,
    // Escouade (#354) : depuis Fichiers (#76), Docs et Fichiers passent par la même branche.
    from: 'if (auth.issuer === "lasuite" || auth.issuer === "lasuite-drive") {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "le consentement demande les scopes de l'entrée au lieu de ceux de la configuration",
    file: CATALOGUE,
    from: "scopes: endpoints.scopes ?? auth.scopes,",
    to: "scopes: auth.scopes,",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'adresse de l'appelant passe avant celle de la configuration",
    file: CATALOGUE,
    // Escouade (#354) : l'origine de la configuration passe par `laSuiteOriginOf` depuis #76.
    from: "      ? laSuiteOriginOf(entry, environment)\n      : (entry.host ?? instanceHost ?? null);",
    to: "      ? (instanceHost ?? laSuiteOriginOf(entry, environment))\n      : (entry.host ?? instanceHost ?? null);",
    suite: CONFIG_SUITE,
  },
  {
    name: "tout hôte est admis pour Docs",
    file: CATALOGUE,
    from: "    return origin !== null && origin === host;",
    to: "    return true;",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'hôte de Docs s'ajoute comme un serveur MCP par une adresse saisie",
    file: CATALOGUE,
    from: "        ? laSuiteOriginOf(entry, environment)\n        : entry.host;",
    to: "        ? null\n        : entry.host;",
    suite: CONFIG_SUITE,
  },
  {
    name: "une ligne modifiée en base garde son adresse pour Docs (le jeton part vers elle)",
    file: MODEL,
    from: "if (!entry || (entry.host === null && entry.configuredBy === undefined))",
    to: "if (!entry || entry.host === null)",
    suite: INTEGRATION,
  },
  // L'écriture : déclarée, soumise à chaque fois, sur le compte de la personne.
  {
    name: "le catalogue ne soumet plus la création à la personne",
    file: CATALOGUE,
    from: 'alwaysAsk: Object.freeze(["create_document"]),',
    to: "alwaysAsk: Object.freeze([]),",
    suite: INTEGRATION,
  },
  {
    // Sans effet sur l'appel (un outil que l'entrée ne range pas est une écriture), mais l'entrée doit
    // ranger chaque outil du transport : c'est ce que la suite de configuration vérifie.
    name: "la création n'est plus déclarée comme une écriture",
    file: CATALOGUE,
    from: 'writeTools: Object.freeze(["create_document"]),',
    to: "writeTools: Object.freeze([]),",
    suite: CONFIG_SUITE,
  },
  {
    // La liste des écritures l'emporte sur celle des lectures (`classifyTool`) : il faut changer les deux.
    name: "la création passe des écritures aux lectures",
    file: CATALOGUE,
    from: 'writeTools: Object.freeze(["create_document"]),\n    /*\n     * Tous les outils de `lasuite-docs.ts` qui ne font que lire. Un outil ajouté plus tard au\n     * transport est une écriture tant qu\'il n\'est pas nommé ici.\n     */\n    readTools: Object.freeze([\n      "search_documents",',
    to: 'writeTools: Object.freeze([]),\n    readTools: Object.freeze([\n      "create_document",\n      "search_documents",',
    suite: INTEGRATION,
  },
  {
    name: "la carte de Docs prend la phrase de l'invitation",
    file: RULE,
    from: "reason: entry.alwaysAskReasons?.[tool] ?? ALWAYS_ASK_REASON,",
    to: "reason: ALWAYS_ASK_REASON,",
    suite: CONFIG_SUITE,
  },
  {
    name: "un administrateur qui laisse les envois à la personne ne l'emporte plus sur la règle",
    file: POLICY,
    from: 'return closed?.behaviour === "hand_off" ? closed : naming(always);',
    to: "return naming(always);",
    suite: CONFIG_SUITE,
  },
  {
    name: "un administrateur qui fait demander les envois remplace la phrase de Docs",
    file: POLICY,
    from: 'return closed?.behaviour === "hand_off" ? closed : naming(always);',
    to: "return closed ?? naming(always);",
    suite: CONFIG_SUITE,
  },
  {
    name: "une carte sans réponse permanente ne montre plus ce qui sera créé",
    file: CARD,
    from: "{...(!offersStandingRule(request.action) ||",
    to: "{...(false ||",
    suite: CARD_SUITE,
    workspace: "app",
  },
  {
    name: "Docs n'est plus réservé au compte de la personne",
    file: CATALOGUE,
    from: '    askerAccountOnly: true,\n    docsUrl:\n      "https://github.com/suitenumerique/docs/',
    to: '    docsUrl:\n      "https://github.com/suitenumerique/docs/',
    suite: INTEGRATION,
  },
  {
    name: "le registre donne à Docs le transport de Microsoft 365",
    file: TRANSPORT,
    from: '"lasuite-docs": laSuiteDocs,',
    to: '"lasuite-docs": microsoftGraph,',
    suite: INTEGRATION,
  },
  // Le transport : le jeton ne part que vers l'API de la configuration.
  {
    name: "une connexion qui nomme une autre adresse est appelée",
    file: DOCS,
    from: 'if (connection.url.replace(/\\/+$/, "") !== configuration.docsApiUrl) {',
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une redirection est suivie",
    file: DOCS,
    from: 'redirect: "manual",',
    to: 'redirect: "follow",',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une réponse 3xx n'est pas dite comme une redirection",
    file: DOCS,
    from: "if (response.status >= 300 && response.status < 400) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un appel part sans jeton",
    file: DOCS,
    from: "if (!connection.token) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un identifiant venu du modèle n'est plus vérifié comme UUID",
    file: "src/plugins/lasuite-docs-card.ts",
    from: "return UUID.test(trimmed) ? trimmed.toLowerCase() : null;",
    to: "return trimmed;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le fichier envoyé n'a plus l'extension .md que Docs exige",
    file: DOCS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte à muter est ce code, tel quel.
    from: "return /\\.md$/i.test(title) ? title : `${title}.md`;",
    to: "return title;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "sous un parent, ce que la carte ne montre pas en entier est envoyé",
    file: DOCS,
    from: "if (parentId && !shownWhole(args) && !longDocsPreview(args)) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  // Montré en entier : refusé avant la carte, sinon la personne validerait un texte coupé ou masqué.
  {
    name: "l'appel qui ne tiendrait pas sur la carte n'est plus refusé avant elle",
    file: CALLS,
    from: "const notShown = notShownWholeRefusal(entry, toolName, shown);",
    to: "const notShown = null;",
    suite: INTEGRATION,
  },
  {
    name: "la carte passe pour tout montrer, quoi qu'elle coupe ou masque",
    file: TYPES,
    from: "return isDeepStrictEqual(approvalPreview(args), args);",
    to: "return true;",
    suite: CONFIG_SUITE,
  },
  {
    name: "l'aperçu coupe un texte qui tient pile dans la limite",
    file: TYPES,
    from: "args.length > APPROVAL_PREVIEW_CHARS",
    to: "args.length >= APPROVAL_PREVIEW_CHARS",
    suite: CONFIG_SUITE,
  },
  {
    name: "Docs ne dit plus que le parent rend la création visible à d'autres",
    file: CATALOGUE,
    from: 'shownWholeWhen: Object.freeze({ create_document: "parentId" }),',
    to: "",
    suite: CONFIG_SUITE,
  },
  {
    name: "un parent vide passe pour un parent",
    file: RULE,
    from: '    value === "" ||\n',
    to: "",
    suite: CONFIG_SUITE,
  },
  {
    name: "une barre dans le titre n'est plus remplacée (Docs en perdrait le début)",
    file: DOCS,
    from: '    .replace(/[/\\\\]/g, "-")\n',
    to: "",
    suite: TRANSPORT_SUITE,
  },
  // Les gardes que la revue d'agent a trouvées sans mutant.
  {
    name: "une adresse qui n'est ni https ni http est admise",
    file: CONFIG,
    from: 'if (url.protocol !== "https:" && url.protocol !== "http:") {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "un point final sur l'hôte est admis (l'ajout par adresse ne reconnaît plus Docs)",
    file: CONFIG,
    from: 'if (url.hostname.endsWith(".")) {',
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "le transport appelle Docs sans configuration",
    file: DOCS,
    from: "if (!configuration) {",
    to: "if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une réponse de Docs est lue quelle que soit sa taille",
    file: DOCS,
    from: 'if (text.length > max) return unread("too_long");',
    to: "",
    suite: TRANSPORT_SUITE,
  },
  // Slack et Teams : une carte qui coupe une action fermée ne l'autorise pas.
  {
    name: "une carte Slack qui coupe une action fermée l'autorise quand même",
    file: CHAT_AGENT,
    from: "  return readWhole && !shownWholeInChat(action.args);",
    to: "  return false;",
    suite: CHAT_SUITE,
  },
  {
    name: "la garde vaut pour toute action, fermée ou non",
    file: CHAT_AGENT,
    from: "  return readWhole && !shownWholeInChat(action.args);",
    to: "  return !shownWholeInChat(action.args);",
    suite: CHAT_SUITE,
  },
  // #750 : un envoi reconnu d'une catégorie rouverte, dont la carte n'est pas fermée.
  {
    name: "un envoi coupé d'une catégorie rouverte s'autorise de nouveau depuis Slack",
    file: CHAT_AGENT,
    from: "    action.policy?.closed === true || recognizedSend(action) !== undefined;",
    to: "    action.policy?.closed === true;",
    suite: CHAT_SUITE,
  },
  {
    name: "seuls les envois reconnus restent gardés : une action fermée ordinaire coupée s'autorise depuis Slack",
    file: CHAT_AGENT,
    from: "    action.policy?.closed === true || recognizedSend(action) !== undefined;",
    to: "    recognizedSend(action) !== undefined;",
    suite: CHAT_SUITE,
  },
  {
    name: "la destination d'une page Notion ne compte plus pour un envoi reconnu d'une catégorie rouverte",
    file: CHAT_AGENT,
    from: "    readWhole &&\n    !shownWholeInChat(action.args, action.toolRef, action.notionDestination)",
    to: "    action.policy?.closed === true &&\n    !shownWholeInChat(action.args, action.toolRef, action.notionDestination)",
    suite: CHAT_SUITE,
  },
  // #104 : une action fermée coupée n'arrive pas en carte, et une carte plus ancienne ne l'autorise pas.
  {
    name: "une action fermée que Slack couperait y arrive quand même en carte",
    file: CHAT_AGENT,
    from: "  if (notDecidedInChat(record.action))",
    to: "  if (false)",
    suite: CHAT_SUITE,
  },
  {
    name: "une carte Slack plus ancienne autorise une action fermée coupée",
    file: CHAT_AGENT,
    from: "  if (resume.confirmed && notDecidedInChat(record.action))",
    to: "  if (false)",
    suite: CHAT_SUITE,
  },
  // #822 : une action d'un ordinateur, fermée ou non, que la carte Slack couperait n'y arrive pas en
  // carte, et une carte plus ancienne ne l'autorise pas.
  {
    name: "une action d'un ordinateur que Slack couperait y arrive en carte et s'y autorise",
    file: CHAT_AGENT,
    from: "  if (ownApprovalTool(action.toolRef))\n    return !shownWholeInChat(",
    to: "  if (false)\n    return !shownWholeInChat(",
    suite: CHAT_SUITE,
  },
  {
    name: "la garde vaut pour l'ordinateur d'un collègue IA, plus pour un dossier de l'ordinateur de l'agent",
    file: CHAT_AGENT,
    from: "  if (ownApprovalTool(action.toolRef))\n",
    to: '  if (action.toolRef.startsWith("computer_"))\n',
    suite: CHAT_SUITE,
  },
  {
    name: "une action d'un ordinateur se décide toujours dans Escouade, même quand la carte Slack la montre en entier",
    file: CHAT_AGENT,
    from: "    return !shownWholeInChat(\n      action.args,",
    to: "    return true || !shownWholeInChat(\n      action.args,",
    suite: CHAT_SUITE,
  },
  {
    name: "ce que l'aperçu masque passe pour montré en entier dans Slack",
    file: CHAT,
    from: "  if (!shownWhole(args)) return false;",
    to: "",
    suite: CHAT_SUITE,
  },
  {
    name: "plus de dix lignes passent pour montrées en entier dans Slack",
    file: CHAT,
    from: "    details.length <= CHAT_CARD_FIELDS &&",
    to: "",
    suite: CHAT_SUITE,
  },
  {
    name: "une valeur coupée à 300 caractères passe pour montrée en entier dans Slack",
    file: CHAT,
    from: "        value.length <= CHAT_CARD_VALUE_CHARS,",
    to: "        true,",
    suite: CHAT_SUITE,
  },
  // #75 : le jeton d'une personne révoqué chez le fournisseur d'identité, quand Escouade cesse de le
  // détenir.
  {
    name: "l'adresse de révocation peut viser un autre hôte que le point de jetons",
    file: CONFIG,
    from: "if (new URL(revocation).host !== new URL(token).host) {",
    to: "if (false) {",
    suite: CONFIG_SUITE,
  },
  {
    name: "rien n'est révoqué chez le fournisseur, même avec LASUITE_OIDC_REVOCATION_URL",
    file: CONTEXT,
    from: "if (!revocationUrl) return null;",
    to: "if (true) return null;",
    suite: REVOCATION_SUITE,
  },
  {
    name: "le registre dit révoqué quand le fournisseur a refusé",
    file: CONTEXT,
    from: "      : {\n          vendorRevocationRequested: false,\n          revocationFailure: revoked.failure,\n        };",
    to: "      : { vendorRevocationRequested: true };",
    suite: REVOCATION_SUITE,
  },
  {
    name: "toute réponse sans erreur vaut révocation, redirection comprise",
    file: MODEL,
    from: "if (response.status === 200) return { ok: true };",
    to: "if (response.status < 400) return { ok: true };",
    suite: REVOCATION_SUITE,
  },
  {
    name: "une personne retirée garde son jeton chez le fournisseur",
    file: CONNECTIONS,
    // #364 : l'appel au fournisseur est dans `withdrawalRevocationAsSaid`, un cran plus loin ; le
    // texte d'avant s'appliquait encore, mais à l'appel qui l'enveloppe.
    // #494 : où révoquer se lit avant le verrou (`vendorRevocationPlan`).
    from: "        const plan = await vendorRevocationPlan({\n          serverId: credential.provider,\n",
    to: '        const plan = await vendorRevocationPlan({\n          serverId: "",\n',
    suite: REVOCATION_SUITE,
  },
  {
    name: "le connecteur retiré laisse les jetons des personnes chez le fournisseur",
    file: SERVERS,
    // #364 : de même, l'appel à `revokeAtVendor` et non celui qui l'enveloppe.
    // #494 : de même, `vendorRevocationPlan`, une fois pour toutes les personnes.
    from: "      const plan = await vendorRevocationPlan({\n        serverId,\n        client: clientForRevocation,",
    to: '      const plan = await vendorRevocationPlan({\n        serverId: "",\n        client: clientForRevocation,',
    suite: REVOCATION_SUITE,
  },
  {
    name: "le client est lu après que le retrait du connecteur l'a révoqué",
    file: SERVERS,
    // #494 : passé à `vendorRevocationPlan`, un cran moins indenté.
    from: "        client: clientForRevocation,\n",
    to: "",
    suite: REVOCATION_SUITE,
  },
  // #104 : les deux gardes que rien ne tenait.
  {
    name: "un libellé coupé à 60 caractères passe pour montré en entier dans Slack",
    file: CHAT,
    from: "        label.length <= CHAT_CARD_LABEL_CHARS &&",
    to: "        true &&",
    suite: CHAT_SUITE,
  },
  {
    name: "ce qui n'est pas un objet passe pour montré en entier dans Slack",
    file: CHAT,
    from: "    return JSON.stringify(args).length <= CHAT_CARD_VALUE_CHARS;",
    to: "    return true;",
    suite: CHAT_SUITE,
  },
  // #104 : une lecture coupée se dit coupée ; le corps d'une redirection n'est pas gardé.
  {
    name: "une lecture coupée passe pour autre chose que du JSON",
    file: DOCS,
    from: '        ? "timeout"\n        : "cut",',
    to: '        ? "not_json"\n        : "not_json",',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "le corps d'une redirection de Docs n'est pas abandonné",
    file: DOCS,
    from: "    await response.body?.cancel().catch(() => {});",
    to: "",
    suite: TRANSPORT_SUITE,
  },
  // #73 : sous un parent, la carte montre son titre et qui le voit, lus avant elle.
  {
    name: "la carte d'une création sous un parent ne porte pas son titre",
    file: DOCS,
    from: "  shown.parentTitle = title;",
    to: "",
    suite: INTEGRATION,
  },
  {
    name: "un parent illisible arrive quand même sur la carte",
    file: DOCS,
    from: "  if (!read.ok)\n",
    to: "  if (false)\n",
    suite: INTEGRATION,
  },
  {
    name: "un parent fermé à la création arrive quand même sur la carte",
    file: DOCS,
    from: "  if (parent.abilities?.children_create === false)",
    to: "  if (false)",
    suite: INTEGRATION,
  },
  {
    name: "une ligne de parent écrite par le modèle arrive sur la carte",
    file: DOCS,
    from: "  for (const key of CREATE_KEYS) if (key in args) shown[key] = args[key];",
    to: "  Object.assign(shown, args);",
    suite: INTEGRATION,
  },
  {
    name: "la lecture d'avant la carte n'est pas portée par l'appel",
    file: CALLS,
    from: "      if (shownRead) {\n        vendorArgs = shownRead.args;",
    to: "      if (false) {\n        vendorArgs = shownRead.args;",
    suite: INTEGRATION,
  },
  {
    name: "ce que la lecture rend n'est pas rejugé par la règle de la carte",
    file: CALLS,
    from: "        vendorArgs = shownRead.args;\n        await refuseNotShown(vendorArgs);",
    to: "        vendorArgs = shownRead.args;",
    suite: INTEGRATION,
  },
  {
    name: "le refus de la lecture d'avant la carte n'arrête pas l'appel",
    file: CALLS,
    from: "        throw new PluginRefusedError(shownRead.refusal, null);",
    to: "",
    suite: INTEGRATION,
  },
  {
    name: "le jeton de la lecture n'est pas repris pour l'appel",
    file: CALLS,
    from: "          earlyToken && Date.now() - earlyToken.at < EARLY_TOKEN_MAX_AGE_MS",
    to: "          false && earlyToken",
    suite: INTEGRATION,
  },
  {
    name: "un jeton qui ne s'ouvre pas avant la carte ne laisse aucune ligne au registre",
    file: CALLS,
    from: "      } catch (error) {\n        await recordCallFailed(error);",
    to: "      } catch (error) {\n        void error;",
    suite: INTEGRATION,
  },
  // Escouade (#637) : le document créé avec son contenu porte le titre de la carte, sans `.md`.
  {
    name: "le document créé avec son contenu n'est plus renommé : son titre garde .md",
    file: DOCS,
    from: "    if (withFile && created.title !== title && id !== parentId) {",
    to: "    if (false) {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un renommage refusé fait passer pour un échec la création qui a eu lieu",
    file: DOCS,
    from: "      else note = renamed.note;",
    to: "      else return failure(renamed.note);",
    suite: TRANSPORT_SUITE,
  },
  // Revue de la PR 644 : jamais le parent ; une note juste ; le Stop ne coupe pas le renommage.
  {
    name: "le parent est renommé quand Docs rend son identifiant pour le document créé",
    file: DOCS,
    from: " && id !== parentId) {",
    to: ") {",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un 5xx au renommage se dit refus, alors que le renommage a pu avoir lieu",
    file: DOCS,
    from: "status === undefined || status >= 500",
    to: "status === undefined",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un Stop tombé pendant la création coupe le renommage",
    file: DOCS,
    from: "    { body: { title }, write: true },",
    to: "    { body: { title } },",
    suite: "tests/arret-des-connecteurs.test.ts",
  },
  // #1707 : une lecture refusée (403) dit pourquoi, sans rien deviner.
  {
    name: "un 403 de lecture n'est pas départagé : la corbeille se lit comme un refus à deux causes",
    file: DOCS,
    from: "        result.status === 403\n          ? await pourquoiLectureRefusee(",
    to: "        result.status === 0\n          ? await pourquoiLectureRefusee(",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un document à la corbeille se dit lecture fermée par l'instance",
    file: DOCS,
    from: "    return documentALaCorbeille(corbeille);",
    to: "    return LECTURE_FERMEE_A_L_API;",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "un document que la personne n'ouvre pas se dit lecture fermée par l'instance",
    file: DOCS,
    from: '  if (!lu.ok || lu.body === null || typeof lu.body !== "object") return said;',
    to: '  if (!lu.ok || lu.body === null || typeof lu.body !== "object")\n    return LECTURE_FERMEE_A_L_API;',
    suite: TRANSPORT_SUITE,
  },
  // #1769 : les guillemets qui entourent une recherche ne sont pas cherchés, et une recherche vide
  // de plusieurs mots dit qu'elle cherche d'un seul tenant.
  {
    name: "les guillemets qui entourent une recherche ne sont jamais retirés",
    file: DOCS,
    from: "    if (!fermants || titre.length < 3",
    to: "    if (fermants || titre.length < 3",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "Docs reçoit la requête avec ses guillemets",
    file: DOCS,
    from: '      { title: titre, ordering: "-updated_at" },',
    to: '      { title: query.slice(0, 200), ordering: "-updated_at" },',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "une recherche vide de plusieurs mots dans Docs ne dit pas qu'elle cherche d'un seul tenant",
    file: DOCS,
    from: '        rechercheDUnSeulTenant("Docs", titre),\n',
    to: "",
    suite: TRANSPORT_SUITE,
  },
  {
    name: "Docs trouve sans dire que les guillemets sont partis",
    file: DOCS,
    from: '  if (avant && lines.length) lines.unshift(avant, "");',
    to: '  if (false && avant && lines.length) lines.unshift(avant, "");',
    suite: TRANSPORT_SUITE,
  },
  {
    name: "Fichiers reçoit la requête avec ses guillemets",
    file: DRIVE,
    from: "    const { titre: title, sansGuillemets } = titreCherche(query);",
    to: "    const { sansGuillemets } = titreCherche(query);\n    const title = query;",
    suite: DRIVE_SUITE,
  },
  {
    name: "Fichiers trouve sans dire que les guillemets sont partis",
    file: DRIVE,
    from: "  const head = [retires, scope].filter(Boolean)",
    to: "  const head = [scope].filter(Boolean)",
    suite: DRIVE_SUITE,
  },
  {
    name: "une recherche vide de plusieurs mots dans Fichiers ne dit pas qu'elle cherche d'un seul tenant",
    file: DRIVE,
    from: '      rechercheDUnSeulTenant("Drive", title),\n',
    to: "",
    suite: DRIVE_SUITE,
  },
];

/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(suite: string, workspace?: "app"): Promise<Jugement> {
  const run = await lancerSuite(["test", suite], {
    cwd: workspace === "app" ? APP : SERVER,
  });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(mutant.workspace === "app" ? APP : SERVER, mutant.file),
    edits: [[mutant.from, mutant.to]],
  })),
);

// Escouade (#517) : les numéros donnés en arguments, tous sinon, comme dans le banc commun.
const demandes = numerosDemandes(process.argv.slice(2));
const choisis = MUTANTS.map((mutant, index) => ({
  ...mutant,
  n: index + 1,
})).filter((mutant) => demandes.length === 0 || demandes.includes(mutant.n));
const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = choisis.filter(
  (mutant) =>
    database ||
    (mutant.suite !== INTEGRATION && mutant.suite !== REVOCATION_SUITE),
);
const suites = new Map(
  measured.map((mutant) => [
    `${mutant.workspace ?? ""}:${mutant.suite}`,
    mutant,
  ]),
);
for (const { suite, workspace } of suites.values()) {
  if ((await runSuite(suite, workspace)).verdict !== "survit") {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { n: number; name: string; jugement: Jugement }[] = [];
for (const mutant of measured) {
  const path = join(mutant.workspace === "app" ? APP : SERVER, mutant.file);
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
    () => runSuite(mutant.suite, mutant.workspace),
  );
  results.push({ n: mutant.n, name: mutant.name, jugement });
}

for (const { n, name, jugement } of results) {
  console.log(ligneDuJugement(jugement, `${String(n).padStart(2)}. ${name}`));
}
const unmeasured = choisis.filter((mutant) => !measured.includes(mutant));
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
