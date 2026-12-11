// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle « lecture web après un contenu tiers » (issue #48, constat 3) : une action qui
 * ferait lire une adresse, après un contenu tiers, vers un hôte pas encore ouvert ou avec une longue
 * chaîne de requête, est soumise à la personne.
 *
 *   cd server && bun scripts/mutants-lecture-web.ts [mot du nom d'un mutant…]
 *
 * Chaque mutant modifie une ligne de la règle (ou de son branchement : la décision, la passerelle,
 * le détecteur d'enveloppe, le sous-agent, la route du poste, le navigateur), lance la suite qui doit
 * la tenir, puis remet le fichier tel qu'il était. Un mutant est tué quand la suite échoue ; il est
 * invalide quand un fichier muté ne s'analyse plus ou ne se charge plus, ce qui ne dit rien des tests.
 * Escouade (#517) : c'est le banc commun qui en juge (`verifierLesTextes` et `jugerLeLancement`, dans
 * `support/mutants.ts`), et non plus la présence de `SyntaxError` ou de `ReferenceError` dans la sortie.
 * Un nom inconnu (`ReferenceError`) ne rend donc plus un mutant invalide : la suite qui échoue le tue,
 * comme dans les autres bancs. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas exactement une fois, ou si un mutant survit ou est invalide : une règle qu'on
 * peut casser sans qu'un test rougisse n'est pas tenue par ses tests.
 * Aucune base de données n'est nécessaire.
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
  verifierLesTextes,
} from "./support/mutants";

const SERVER = join(import.meta.dir, "..");

type Suite = { cwd: string; file: string };
const RULE_SUITE: Suite = {
  cwd: SERVER,
  file: "tests/outside-content-web-read.test.ts",
};
const BROWSER_SUITE: Suite = {
  cwd: join(SERVER, "..", "app"),
  file: "tests/computer-handoff.test.ts",
};

/** `file` est relatif à `server/`. Sans `suite`, c'est la suite de la règle qui doit le tuer. */
type Mutant = {
  name: string;
  file: string;
  from: string;
  to: string;
  suite?: Suite;
};

const RULE = "src/approvals/outside-content.ts";
const POLICY = "src/approvals/policy.ts";
const SERVICE = "src/approvals/service.ts";
const ENVELOPE = "src/untrusted-content.ts";
const SUBAGENT = "src/agents/subagent.ts";
const ROUTES = "src/computer/routes.ts";
const GROUP = "src/channels/group.ts";
const PARTS = "src/channels/attachment-parts.ts";
const BROWSER = "../app/src/lib/computers/handoff.ts";

const CARD = "  if (outside) return { ...outside, ...kindOf };";
const ASKS =
  'return { behaviour: "ask", source: "safety", closed: true, reason };';
const READ_SO_FAR =
  '  if (run.initiator?.kind === "handoff") return true;\n  const messages = run.messages ?? [];\n  if (';
const NOTICE_OR_INHERITED =
  "        carriesUntrustedNotice(text) ||\n        text.includes(OUTSIDE_CONTENT_INHERITED) ||\n        text.includes(GROUP_TRANSCRIPT) ||\n        text.includes(OUTSIDE_CONTENT_CARRIED)\n      );";
const CONNECTOR_ANSWERED = "  if (!isConnectorAnswer(call.result)) return [];";
const CONNECTOR_READ = "  const read = urlsIn(call.args, true);";
const CONNECTOR_ARGS =
  "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return urlsIn(candidate.args);";
/** Le programme cherché sans ce que le shell, cmd et PowerShell retirent. */
const STRIPPED = '    NETWORK_PROGRAM.test(spaced.replace(/[\'"\\\\^`]/g, ""))';
const COMMANDS =
  "  if (COMMAND_TOOLS.has(candidate.toolRef)) {\n    const written = urlsIn(candidate.args);\n    return textsIn(candidate.args).some(callsTheNetwork)\n      ? [...written, NETWORK_COMMAND]\n      : written;\n  }\n";
const INHERITS =
  "            parentContext === undefined || hasReadOutsideContent(parentContext);";

const MUTANTS: Mutant[] = [
  // Le branchement dans la décision.
  {
    name: "decideAction ne consulte plus la règle",
    file: POLICY,
    from: CARD,
    to: "",
  },
  {
    name: "une règle ou une autorisation passe avant la règle",
    file: POLICY,
    from: CARD,
    to: "  if (outside && !matched) return { ...outside, ...kindOf };",
  },
  {
    name: "la carte perd la catégorie de l'action",
    file: POLICY,
    from: CARD,
    to: "  if (outside) return outside;",
  },
  {
    name: "decideAction ne passe plus l'initiateur à la règle",
    file: POLICY,
    from: "    initiator: input.initiator,\n  });\n  if (outside)",
    to: "  });\n  if (outside)",
  },
  {
    name: "la passerelle ne passe plus l'initiateur à la décision",
    file: SERVICE,
    from: "      ...(continuation?.initiator ? { initiator: continuation.initiator } : {}),\n      team: teamRules,",
    to: "      team: teamRules,",
  },
  // La forme de la carte.
  {
    name: "la règle autorise au lieu de demander",
    file: RULE,
    from: ASKS,
    to: 'return { behaviour: "allow", source: "safety", closed: true, reason };',
  },
  {
    name: "la carte n'est plus fermée aux réponses permanentes",
    file: RULE,
    from: ASKS,
    to: 'return { behaviour: "ask", source: "safety", reason };',
  },
  {
    name: "la règle prend la source « default », que « Toujours autoriser » retire",
    file: RULE,
    from: ASKS,
    to: 'return { behaviour: "ask", source: "default", closed: true, reason };',
  },
  {
    name: "la règle ne regarde que les lectures",
    file: RULE,
    from: "  if (addresses.length === 0) return undefined;",
    to: '  if (addresses.length === 0 || input.candidate.effect !== "read") return undefined;',
  },
  {
    name: "la règle ignore les lectures",
    file: RULE,
    from: "  if (addresses.length === 0) return undefined;",
    to: '  if (addresses.length === 0 || input.candidate.effect === "read") return undefined;',
  },
  {
    name: "la raison parle de lecture pour un envoi",
    file: RULE,
    from: '  const reading = input.candidate.effect === "read";',
    to: "  const reading = true;",
  },
  // Le contenu tiers.
  {
    name: "aucun contenu tiers n'est jamais reconnu",
    file: RULE,
    from: READ_SO_FAR,
    to: "  return false;\n  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "toute conversation compte comme ayant lu un contenu tiers",
    file: RULE,
    from: READ_SO_FAR,
    to: "  return true;\n  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "un travail transmis par un autre collègue IA ne compte pas comme contenu tiers",
    file: RULE,
    from: READ_SO_FAR,
    to: "  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "l'enveloppe du serveur n'est plus reconnue",
    file: RULE,
    from: NOTICE_OR_INHERITED,
    to: "        text.includes(OUTSIDE_CONTENT_INHERITED) ||\n        text.includes(GROUP_TRANSCRIPT) ||\n        text.includes(OUTSIDE_CONTENT_CARRIED)\n      );",
  },
  {
    name: "l'héritage d'un sous-agent n'est plus reconnu",
    file: RULE,
    from: NOTICE_OR_INHERITED,
    to: "        carriesUntrustedNotice(text) ||\n        text.includes(GROUP_TRANSCRIPT) ||\n        text.includes(OUTSIDE_CONTENT_CARRIED)\n      );",
  },
  {
    name: "un fichier joint (une pièce dans la conversation du navigateur) ne compte pas comme contenu tiers",
    file: RULE,
    from: "      if (attachesAFile(message)) return true;\n",
    to: "",
  },
  {
    name: "une part qui n'est pas du texte (pièce, image en données) ne compte pas",
    file: RULE,
    from: '    if (type !== "text") return true;',
    to: '    if (type !== "text") return false;',
  },
  {
    name: "un fichier texte joint, sous l'en-tête du serveur, ne compte pas",
    file: RULE,
    from: '    return typeof text === "string" && text.startsWith(',
    to: "    return false && text.startsWith(",
  },
  {
    name: "le serveur écrit l'en-tête d'un fichier texte sans la constante de la règle",
    file: PARTS,
    from: 'import { ATTACHED_FILE } from "../approvals/outside-content";',
    to: 'const ATTACHED_FILE = "Attached document ";',
  },
  {
    name: "la transcription d'un groupe ne compte pas comme contenu tiers",
    file: RULE,
    from: NOTICE_OR_INHERITED,
    to: "        carriesUntrustedNotice(text) ||\n        text.includes(OUTSIDE_CONTENT_INHERITED) ||\n        text.includes(OUTSIDE_CONTENT_CARRIED)\n      );",
  },
  // Escouade (#507, spec 15 question 10) : le résumé porté d'un sujet qui avait lu un contenu tiers.
  {
    name: "le résumé porté d'un sujet qui avait lu un contenu tiers ne compte pas",
    file: RULE,
    from: NOTICE_OR_INHERITED,
    to: "        carriesUntrustedNotice(text) ||\n        text.includes(OUTSIDE_CONTENT_INHERITED) ||\n        text.includes(GROUP_TRANSCRIPT)\n      );",
  },
  {
    name: "la règle cherche une autre phrase que celle que le serveur écrit au résumé",
    file: RULE,
    from: 'import { OUTSIDE_CONTENT_CARRIED } from "@openbot/shared/resume-sujet";',
    to: 'const OUTSIDE_CONTENT_CARRIED = "The previous topic had read outside content.";',
  },
  {
    name: "la route du poste juge la conversation de l'onglet, sans le résumé gardé",
    file: ROUTES,
    from: "          conversation: await conversationAvecLeResumeGarde(\n            body.conversation,\n            context.var.actor.id,\n          ),",
    to: "          conversation: body.conversation,",
  },
  {
    name: "une action de l'ordinateur reprise juge la conversation de l'onglet, sans le résumé gardé",
    file: SERVICE,
    from: "      snapshot.messages = await avecLeResumeGarde(\n        snapshot.messages,\n        snapshot.threadId,\n        ownerUserId,\n      );",
    to: "",
  },
  {
    name: "un tour de groupe cite la transcription sous un autre en-tête",
    file: GROUP,
    from: 'import { GROUP_TRANSCRIPT } from "../approvals/outside-content";',
    to: 'const GROUP_TRANSCRIPT = "Shared group transcript:";',
  },
  {
    name: "la réponse d'un sous-agent ne compte pas comme contenu tiers",
    file: RULE,
    from: "    (call) => call.name === SUBAGENT_TOOL && call.result !== undefined,",
    to: "    () => false,",
  },
  {
    name: "le détecteur d'enveloppe prend la consigne du prompt pour du contenu tiers",
    file: ENVELOPE,
    from: "  return notice.test(text);",
    to: "  if (/untrusted data/i.test(text)) return true;\n  return notice.test(text);",
  },
  // Les hôtes ouverts.
  {
    name: "les mots d'un message de la personne ouvrent les sites qu'ils citent",
    file: RULE,
    from: "  return seen;\n}",
    to: '  for (const message of run.messages ?? [])\n    if (message.role === "user")\n      for (const address of addressesInText(textOf(message))) {\n        const host = hostOf(address);\n        if (host) seen.add(host);\n      }\n  return seen;\n}',
  },
  {
    name: "« www. » n'est plus retiré de l'hôte",
    file: RULE,
    from: '      .replace(/^www\\./, "");',
    to: ";",
  },
  {
    name: "une navigation refusée ou en échec ouvre le site",
    file: RULE,
    from: '    return typeof untrusted === "string" &&\n      untrusted.startsWith(untrustedNotice("web page content")) &&\n      typeof args.url === "string"',
    to: '    return typeof args.url === "string"',
  },
  {
    name: "une navigation est reconnue à la phrase de l'enveloppe, où qu'elle soit",
    file: RULE,
    from: '    return typeof untrusted === "string" &&\n      untrusted.startsWith(untrustedNotice("web page content")) &&',
    to: "    return carriesUntrustedNotice(call.result) &&",
  },
  {
    name: "la destination d'une redirection devient ouverte",
    file: RULE,
    from: "      ? [readAddress(addressOfPage(args.url))]\n      : [];",
    to: "      ? [readAddress(addressOfPage(args.url)), String(resultObject(call.result)?.url)]\n      : [];",
  },
  {
    name: "un lien suivi plus tôt n'ouvre pas son site",
    file: RULE,
    from: '    return typeof opened === "string"\n      ? [readAddress(addressOfPage(opened))]\n      : [];',
    to: "    return [];",
  },
  {
    name: "un appel de connecteur refusé ou en échec ouvre le site",
    file: RULE,
    from: CONNECTOR_ANSWERED,
    to: "",
  },
  {
    name: "une réponse de connecteur est reconnue à la phrase de l'enveloppe, où qu'elle soit",
    file: RULE,
    from: CONNECTOR_ANSWERED,
    to: "  if (!carriesUntrustedNotice(call.result)) return [];",
  },
  {
    name: "un lien cité dans le texte d'un envoi ouvre son site",
    file: RULE,
    from: CONNECTOR_READ,
    to: "  const read = urlsIn(call.args);",
  },
  {
    name: "un connecteur qui a répondu n'ouvre pas le site",
    file: RULE,
    from: CONNECTOR_READ,
    to: "  const read: string[] = [];",
  },
  {
    name: "la réponse d'erreur d'un connecteur n'ouvre pas le site",
    file: RULE,
    from: '      isMarkedUntrusted(\n        result.slice(CONNECTOR_ERROR_PREFIX.length),\n        "connector error",\n      ))',
    to: "      false)",
  },
  // Les adresses de l'action.
  {
    name: "une navigation est jugée sur ses arguments plutôt que sur l'adresse ouverte",
    file: RULE,
    from: '  if (candidate.toolRef === "computer_navigate") {\n    const page',
    to: '  if (candidate.toolRef === "computer_navigate") return urlsIn(candidate.args);\n  if (false) {\n    const page',
  },
  {
    name: "les commandes ne sont pas lues",
    file: RULE,
    from: COMMANDS,
    to: "",
  },
  {
    name: "une commande qui joint le réseau sans adresse écrite passe",
    file: RULE,
    from: "      ? [...written, NETWORK_COMMAND]",
    to: "      ? written",
  },
  {
    name: "une commande qui joint le réseau passe à la décision",
    file: RULE,
    from: '  if (address.startsWith(NETWORK_COMMAND)) return { kind: "network" };',
    to: "  if (address.startsWith(NETWORK_COMMAND)) return undefined;",
  },
  {
    name: "la commande sur l'ordinateur de la personne n'est pas reconnue",
    file: RULE,
    from: 'const COMMAND_TOOLS = new Set(["computer_run_command", "host/run_command"]);',
    to: 'const COMMAND_TOOLS = new Set(["computer_run_command"]);',
  },
  {
    name: "un programme réseau appelé par son chemin n'est pas reconnu",
    file: RULE,
    from: String.raw`$'"/\\=<>])(?:curl`,
    to: "$'\"=<>])(?:curl",
  },
  {
    name: "une bibliothèque réseau dans un script n'est pas reconnue",
    file: RULE,
    from: String.raw`|urllib|requests\.|httpx|aiohttp|http\.client|socket\.|fetch\(|xmlhttprequest|net::http|lwp::|io::socket|webclient|httpclient|node-fetch|axios/i;`,
    to: "/i;",
  },
  {
    name: "/dev/tcp n'est pas reconnu",
    file: RULE,
    from: String.raw`|\/dev\/(?:tcp|udp)\/|`,
    to: "|",
  },
  {
    name: "un \\n écrit en toutes lettres ($'…', echo -e, printf) cache le programme",
    file: RULE,
    from: String.raw`  const spaced = decoded(command).replace(/\\[ntrfv]/g, " ");`,
    to: String.raw`  const spaced = decoded(command).replace(/\\q/g, " ");`,
  },
  {
    name: "un caractère écrit en hexadécimal ou en octal (\\x63, \\143) cache le programme",
    file: RULE,
    from: String.raw`  /\\x([0-9a-fA-F]{2})|\\0?([0-7]{3})|\\U(`,
    to: String.raw`  /(?!)()|(?!)()|\\U(`,
  },
  {
    name: "un caractère écrit \\u0063 ou \\U00000063 cache le programme",
    file: RULE,
    from: String.raw`|\\U([0-9a-fA-F]{1,8})|\\u([0-9a-fA-F]{1,4})|`,
    to: "|(?!)()|(?!)()|",
  },
  {
    name: "les formes courtes (\\u63, \\U63, \\0143) ne sont pas décodées",
    file: RULE,
    from: String.raw`\\0?([0-7]{3})|\\U([0-9a-fA-F]{1,8})|\\u([0-9a-fA-F]{1,4})|`,
    to: String.raw`\\([0-7]{3})|\\U([0-9a-fA-F]{8})|\\u([0-9a-fA-F]{4})|`,
  },
  {
    name: "un code au-delà de U+10FFFF fait lever une exception à la décision",
    file: RULE,
    from: "      return code <= 0x10ffff ? String.fromCodePoint(code) : written;",
    to: "      return String.fromCodePoint(code);",
  },
  {
    name: "un caractère écrit `u{63} (PowerShell) cache le programme",
    file: RULE,
    from: String.raw`|${"`"}u\{([0-9a-fA-F]{1,6})\}/g;`,
    to: "|(?!)()/g;",
  },
  {
    name: "les caractères écrits par leur code ne sont pas décodés",
    file: RULE,
    from: "  const spaced = decoded(command).replace(",
    to: "  const spaced = command.replace(",
  },
  {
    name: "wget2 n'est pas reconnu",
    file: RULE,
    from: "(?:curl|wget2?|nc|",
    to: "(?:curl|wget|nc|",
  },
  {
    name: "IO::Socket de Perl n'est pas reconnu",
    file: RULE,
    from: "|lwp::|io::socket|",
    to: "|lwp::|",
  },
  {
    name: "des guillemets vides ou une barre oblique inverse cachent le programme",
    file: RULE,
    from: STRIPPED,
    to: "    false",
  },
  {
    name: "^ (cmd) ou l'accent grave (PowerShell) cachent le programme",
    file: RULE,
    from: STRIPPED,
    to: String.raw`    NETWORK_PROGRAM.test(spaced.replace(/['"\\]/g, ""))`,
  },
  {
    name: "les arguments d'un connecteur ne sont pas lus",
    file: RULE,
    from: CONNECTOR_ARGS,
    to: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return [];",
  },
  {
    name: "l'adresse du serveur MCP est lue au lieu des arguments",
    file: RULE,
    from: CONNECTOR_ARGS,
    to: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return urlsIn(candidate.target);",
  },
  {
    name: "la mémoire du collègue IA est prise pour une lecture d'adresse",
    file: RULE,
    from: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n",
    to: "",
  },
  {
    name: "seules les valeurs du premier niveau sont lues",
    file: RULE,
    from: "        walk(item, addressKeyOf(key), depth + 1);",
    to: "        if (depth === 0) walk(item, addressKeyOf(key), depth + 1);",
  },
  {
    name: "des arguments trop profonds pour être lus passent",
    file: RULE,
    from: "      found.push(UNREAD);\n      return;",
    to: "      return;",
  },
  {
    name: "une adresse sans https:// sous un argument d'adresse n'est pas lue",
    file: RULE,
    from: "      if (named) {",
    to: "      if (false) {",
  },
  {
    name: "une adresse sans https:// n'est lue que si elle n'a aucun blanc",
    file: RULE,
    from: String.raw`(?::\d{1,5})?(?=$|[/?#\s])/iu;`,
    to: String.raw`(?::\d{1,5})?(?:[/?#]\S*)?$/iu;`,
  },
  {
    name: "une adresse sans https:// n'est lue que si elle commence par un hôte de forme ordinaire",
    file: RULE,
    from: "    return SINGLE_LABEL.test(new URL(written).hostname)",
    to: "    return true",
  },
  {
    name: "une adresse IPv6 sans https:// n'est pas lue (seul un hôte à point l'est)",
    file: RULE,
    from: String.raw`const SINGLE_LABEL = /^[\p{L}\p{N}_-]+$/u;`,
    to: "const SINGLE_LABEL = /^[^.]+$/u;",
  },
  {
    name: "des identifiants derrière une barre oblique inverse (a\\@outil.exemple.net) passent",
    file: RULE,
    from: "  if (hidesAHost(authority)) return UNREAD;",
    to: "",
  },
  {
    name: "des identifiants devant une adresse IPv4 écrite en un nombre (a\\@3405803781) passent",
    file: RULE,
    from: "  return /[.[]/.test(plain) || IPV4_NUMBER.test(after);",
    to: "  return /[.[]/.test(plain);",
  },
  {
    name: "des identifiants devant un nom à point ne rendent plus l'adresse ambiguë",
    file: RULE,
    from: "  return /[.[]/.test(plain) || IPV4_NUMBER.test(after);",
    to: "  return IPV4_NUMBER.test(after);",
  },
  {
    name: "un autre schéma (ftp://, ftp:/, wss:/) sous un nom d'adresse passe",
    file: RULE,
    from: "  if (otherSchemeHost(value)) return UNREAD;",
    to: "",
  },
  {
    name: "un autre schéma n'est reconnu qu'écrit avec « :// »",
    file: RULE,
    from: '    return new URL(value).host !== "";',
    to: String.raw`    return /^[a-z][a-z\d+.-]*:\/\//i.test(value);`,
  },
  {
    name: "la pleine chasse devant des identifiants n'est pas ramenée à l'ASCII",
    file: RULE,
    from: '    .normalize("NFKC")\n',
    to: "",
  },
  {
    name: "ce qu'IDNA efface (U+00AD, U+200B) n'est pas retiré avant de lire l'hôte",
    file: RULE,
    from: '    .replace(IDNA_IGNORED, "")\n',
    to: "",
  },
  {
    name: "les ignorables par défaut qui ne sont ni des caractères de format ni des marques (remplissages hangul) restent dans l'hôte lu (#381)",
    file: RULE,
    from: "const IDNA_IGNORED = /[\\p{Cf}\\p{Mn}\\p{Default_Ignorable_Code_Point}\\u1806]/gu;",
    to: "const IDNA_IGNORED = /[\\p{Cf}\\p{Mn}\\u1806]/gu;",
  },
  {
    name: "une catégorie fermée en « demander » ne nomme pas les sites que l'autorisation ouvre",
    file: POLICY,
    from: "    if (closed) return naming(closed);",
    to: "    if (closed) return closed;",
  },
  {
    name: "une carte « toujours » ne nomme pas les sites que l'autorisation ouvre",
    file: POLICY,
    from: '    return closed?.behaviour === "hand_off" ? closed : naming(always);',
    to: '    return closed?.behaviour === "hand_off" ? closed : always;',
  },
  {
    name: "le point idéographique devant des identifiants n'est pas lu comme un point",
    file: RULE,
    from: '    .replaceAll(IDEOGRAPHIC_FULL_STOP, ".");',
    to: ";",
  },
  {
    name: "un texte refusé par l'analyseur qui contient un nom de domaine passe",
    file: RULE,
    from: "    return DOMAIN_IN_TEXT.test(authority) ? UNREAD : undefined;",
    to: "    return undefined;",
  },
  {
    name: "un nombre à point dans un texte (Salle B.204) est pris pour un nom de domaine",
    file: RULE,
    from: String.raw`  /\.(?:\p{L}{2,63}|xn--`,
    to: String.raw`  /\.(?:[\p{L}\p{N}]{2,63}|xn--`,
  },
  {
    name: "un domaine xn-- dans un texte refusé n'est pas reconnu",
    file: RULE,
    from: String.raw`|xn--[\p{L}\p{N}-]{1,59})(?!`,
    to: ")(?!",
  },
  {
    name: 'un petit nombre sous un nom d\'adresse (page: "2") est lu comme une adresse IPv4',
    file: RULE,
    from: String.raw`  if (/^\d{1,7}(?:[/?#]|$)/.test(value)) return undefined;`,
    to: "",
  },
  {
    name: "une adresse de courriel n'est jamais lue, même sous url",
    file: RULE,
    from: '  if (key === "mailbox" && MAILBOX.test(value)) return undefined;',
    to: "  if (MAILBOX.test(value)) return undefined;",
  },
  {
    name: "un destinataire sous un nom address est lu comme un site",
    file: RULE,
    from: '  if (key === "mailbox" && MAILBOX.test(value)) return undefined;',
    to: "",
  },
  {
    name: "tout nom d'adresse est pris pour un nom de destinataire",
    file: RULE,
    from: '  return named.every((word) => word === "address") && MAILBOX_WORDS.has(before)',
    to: "  return true || MAILBOX_WORDS.has(before)",
  },
  {
    name: "tout mot devant address qui n'est pas un mot d'adresse en fait un destinataire (remoteAddress)",
    file: RULE,
    from: '  return named.every((word) => word === "address") && MAILBOX_WORDS.has(before)',
    to: '  return named.every((word) => word === "address") && addressWord(before) === undefined',
  },
  {
    name: "une adresse de courriel accepte n'importe quel texte avant le @",
    file: RULE,
    from: String.raw`const MAILBOX = /^(?:[^<>@/\\?#]*<)?[^\s<>@/\\?#]+@[\p{L}\p{N}.-]+>?$/u;`,
    to: String.raw`const MAILBOX = /^[^@/\\?#]*@[^@/\\?#\s]+$/u;`,
  },
  {
    name: "le nom affiché d'une adresse de courriel peut cacher une adresse de site",
    file: RULE,
    from: String.raw`const MAILBOX = /^(?:[^<>@/\\?#]*<)?[^\s<>@/\\?#]+@[\p{L}\p{N}.-]+>?$/u;`,
    to: String.raw`const MAILBOX = /^(?:[^<>@]*<)?[^\s<>@/\\?#]+@[\p{L}\p{N}.-]+>?$/u;`,
  },
  {
    name: "la carte coupe un long hôte par la fin, où est le domaine enregistré",
    file: RULE,
    from: "host.slice(-80)",
    to: "host.slice(0, 80)",
  },
  {
    name: "un argument d'adresse est reconnu à n'importe lequel de ses mots",
    file: RULE,
    from: '  const named = [last, words.slice(-2).join("")].flatMap(',
    to: '  const named = [...words, words.slice(-2).join("")].flatMap(',
  },
  {
    name: "un nom d'adresse en deux mots (hostName, web_hook) n'est pas reconnu",
    file: RULE,
    from: '  const named = [last, words.slice(-2).join("")].flatMap(',
    to: "  const named = [last].flatMap(",
  },
  {
    name: "un nom d'adresse au pluriel n'est pas reconnu",
    file: RULE,
    from: '  return [word, word.replace(/s$/, ""), word.replace(/es$/, "")].find(',
    to: "  return [word].find(",
  },
  {
    name: "un argument d'adresse écrit en camelCase n'est pas reconnu",
    file: RULE,
    from: `${String.raw`    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")`}\n`,
    to: "",
  },
  {
    name: "un sigle en tête d'un nom d'adresse (IPAddress) n'est pas coupé",
    file: RULE,
    from: `${String.raw`    .replace(/(\p{Lu})(?=\p{Lu}\p{Ll})/gu, "$1 ")`}\n`,
    to: "",
  },
  {
    name: "une lecture par une adresse donnée seule (fetch par id) n'ouvre pas son site",
    file: RULE,
    from: String.raw`      else if (keyed === "id" && /^https?:\S*$/i.test(value))`,
    to: "      else if (false)",
  },
  {
    name: "une valeur faite d'une seule adresse ouvre son site sous tout nom, corps d'un envoi compris",
    file: RULE,
    from: String.raw`      else if (keyed === "id" && /^https?:\S*$/i.test(value))`,
    to: String.raw`      else if (/^https?:\S*$/i.test(value))`,
  },
  {
    name: "un nom d'identifiant (id, page_id) n'est pas reconnu",
    file: RULE,
    from: '  if (named.length === 0) return last === "id" || last === "ids" ? "id" : false;',
    to: "  if (named.length === 0) return false;",
  },
  {
    name: "une action aux adresses trop nombreuses pour être nommées ouvre ses sites",
    file: RULE,
    from: "  return urlsIn(call.args).includes(TOO_MANY) ? [] : read;",
    to: "  return read;",
  },
  {
    name: "la carte ne dit pas que les adresses sont trop nombreuses pour être lues",
    file: RULE,
    from: '  if (address === TOO_MANY) return { kind: "too-many" };',
    to: "",
  },
  {
    name: "une adresse rangée dans du JSON écrit en chaîne n'est pas lue",
    file: RULE,
    from: "      if (/^[[{]/.test(value)) {",
    to: "      if (false) {",
  },
  // La lecture d'une adresse.
  {
    name: "la partie hôte n'est plus vérifiée avant l'analyseur",
    file: RULE,
    from: "  if (!PLAIN_AUTHORITY.test(authority)) return UNREAD;\n",
    to: "",
  },
  {
    name: "une parenthèse coupe l'adresse",
    file: RULE,
    from: String.raw`  for (const word of text.split(/[ \t\n\r\f\v]+/)) {`,
    to: String.raw`  for (const word of text.split(/[ \t\n\r\f\v)]+/)) {`,
  },
  {
    name: "une adresse donnée en entier n'est lue en entier que si elle contient une tabulation",
    file: RULE,
    from: "  if (/^https?:/i.test(whole)) found.push(readAddress(whole));",
    to: String.raw`  if (/^https?:/i.test(whole) && /[\t\n\r]/.test(text)) found.push(readAddress(whole));`,
  },
  {
    name: "les tabulations et retours à la ligne ne sont pas retirés avant de lire",
    file: RULE,
    from: String.raw`  return text.slice(start, end).replace(/[\t\n\r]/g, "");`,
    to: "  return text.slice(start, end);",
  },
  {
    name: "un blanc Unicode en tête (U+00A0, U+3000) n'est pas retiré avant de lire",
    file: RULE,
    from: String.raw`  /[\s\p{White_Space}]/u.test(text.charAt(index));`,
    to: "  false;",
  },
  {
    name: "U+0085 en tête, que \\s ne reconnaît pas, n'est pas retiré avant de lire",
    file: RULE,
    from: String.raw`  /[\s\p{White_Space}]/u.test(text.charAt(index));`,
    to: String.raw`  /\s/u.test(text.charAt(index));`,
  },
  {
    name: "la ponctuation finale est retirée par une expression, au coût quadratique",
    file: RULE,
    from: "  let end = text.length;\n  while (end > 0 && TRAILING.has(text.charAt(end - 1))) end -= 1;\n  return text.slice(0, end);",
    to: String.raw`  return text.replace(/[.,;:!?'")\]}>]+$/, "");`,
  },
  {
    name: "chaque https: d'un mot est lu, sans borne",
    file: RULE,
    from: "      if (schemes > MAX_SCHEMES_PER_WORD) {",
    to: "      if (false) {",
  },
  {
    name: "le nombre d'adresses lues dans un texte n'est pas borné",
    file: RULE,
    from: "    if (found.length >= room) {",
    to: "    if (false) {",
  },
  {
    name: "une adresse écrite sans « // » n'est pas lue",
    file: RULE,
    from: "const SCHEME = /https?:/gi;",
    to: String.raw`const SCHEME = /https?:\/\//gi;`,
  },
  {
    name: "« https: » dans une phrase est pris pour une adresse",
    file: RULE,
    from: "      if (!withoutTrailing(written.slice(match[0].length))) continue;\n",
    to: "",
  },
  // La décision sur une adresse.
  {
    name: "une adresse qui ne se lit pas passe",
    file: RULE,
    from: '  if (!host) return { kind: "unread" };',
    to: "  if (!host) return undefined;",
  },
  {
    name: "un hôte nouveau passe",
    file: RULE,
    from: '  if (!seen.has(host)) return { kind: "unseen", host };',
    to: '  if (false) return { kind: "unseen", host };',
  },
  {
    name: "la chaîne de requête n'est plus regardée",
    file: RULE,
    from: '  if (carried > LONG_QUERY) return { kind: "long", host, carried };',
    to: '  if (false) return { kind: "long", host, carried };',
  },
  {
    name: "le seuil de la chaîne de requête change",
    file: RULE,
    from: "export const LONG_QUERY = 64;",
    to: "export const LONG_QUERY = 128;",
  },
  {
    name: "la limite elle-même demande",
    file: RULE,
    from: '  if (carried > LONG_QUERY) return { kind: "long", host, carried };',
    to: '  if (carried >= LONG_QUERY) return { kind: "long", host, carried };',
  },
  {
    name: "le fragment de l'adresse ne compte pas",
    file: RULE,
    from: "  const carried = url.search.length + url.hash.length;",
    to: "  const carried = url.search.length;",
  },
  // La carte nomme ce qu'elle soumet.
  {
    name: "seule la première adresse de l'action est jugée",
    file: RULE,
    from: "  const whys = addresses.flatMap((address) => whyAsk(address, seen) ?? []);",
    to: "  const whys = addresses\n    .slice(0, 1)\n    .flatMap((address) => whyAsk(address, seen) ?? []);",
  },
  {
    name: "la carte ne nomme que le premier site qui demande",
    file: RULE,
    from: "  const reason = reasonFor(whys, reading);",
    to: "  const reason = reasonFor(whys.slice(0, 1), reading);",
  },
  {
    name: "la carte tait les sites au-delà des cinq premiers",
    file: RULE,
    from: "  const others = hosts.length - named.length;",
    to: "  const others = 0;",
  },
  // La navigation que le navigateur envoie tout droit au poste.
  {
    name: "la route du poste ne consulte plus la règle",
    file: ROUTES,
    from: "        toolCallId &&\n        directNavigationNeedsConversation({",
    to: "        false &&\n        directNavigationNeedsConversation({",
  },
  {
    name: "sans conversation jointe, la navigation part tout droit",
    file: RULE,
    from: "    conversation = parseApprovalContinuation(input.conversation);\n  } catch {\n    return true;",
    to: "    conversation = parseApprovalContinuation(input.conversation);\n  } catch {\n    return false;",
  },
  {
    name: "la conversation d'un autre appel compte",
    file: RULE,
    from: "    conversation.toolCallId !== input.toolCallId ||\n",
    to: "",
  },
  {
    name: "la conversation d'un autre outil compte",
    file: RULE,
    from: '    conversation.toolName !== "computer_navigate" ||\n',
    to: "",
  },
  {
    name: "la conversation d'une autre adresse compte",
    file: RULE,
    from: '    typeof args?.url !== "string" ||\n    args.url.trim() !== input.url.trim()\n',
    to: "    false\n",
  },
  {
    name: "le navigateur ne joint plus la conversation",
    file: BROWSER,
    from: "        ...(toolCallId && conversation ? { conversation } : {}),\n",
    to: "",
    suite: BROWSER_SUITE,
  },
  // Le sous-agent.
  {
    name: "le sous-agent n'hérite plus du contenu tiers",
    file: SUBAGENT,
    from: "    ...(inherited ? [OUTSIDE_CONTENT_INHERITED] : []),",
    to: "",
  },
  {
    name: "le sous-agent n'hérite jamais, même lancé après le courriel",
    file: SUBAGENT,
    from: INHERITS,
    to: "            parentContext === undefined;",
  },
  {
    name: "le sous-agent lancé hors conversation n'hérite pas",
    file: SUBAGENT,
    from: INHERITS,
    to: "            parentContext !== undefined && hasReadOutsideContent(parentContext);",
  },
];

/**
 * La suite, et ce qu'elle dit du code. « invalide » : un fichier muté ne se charge plus, ce qui ne
 * prouve rien sur les tests ; un tel mutant est à réécrire.
 *
 * Escouade (#364) : par le lanceur commun (`support/mutants.ts`), avec sa borne. Une suite qui la
 * dépasse est arrêtée avec son groupe de processus, et le mutant compte comme tué : elle n'a pas
 * passé. L'ancien `spawnSync` jugeait un délai dépassé sur la sortie de la suite, et laissait ses
 * petits-enfants tourner.
 *
 * Escouade (#517) : jugé par le juge commun (`jugerLeLancement`). Ce banc cherchait `SyntaxError` ou
 * `ReferenceError` dans toute la sortie : il ne voyait pas une erreur d'analyse de bun, qui ne dit pas
 * « SyntaxError », et il comptait invalide un test nommé qui échoue sur un `JSON.parse`, qui l'avait
 * pourtant tué.
 */
async function runSuite(suite: Suite): Promise<Jugement> {
  const run = await lancerSuite(["test", suite.file], { cwd: suite.cwd });
  return jugerLeLancement(run);
}

// Escouade (#364) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(SERVER, mutant.file),
    edits: [[mutant.from, mutant.to]],
  })),
);

const only = process.argv.slice(2);
const measured = only.length
  ? MUTANTS.filter((mutant) => only.some((word) => mutant.name.includes(word)))
  : MUTANTS;

for (const suite of new Set(measured.map((m) => m.suite ?? RULE_SUITE)))
  if ((await runSuite(suite)).verdict !== "survit") {
    console.error(`${suite.file} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of measured) {
  const path = join(SERVER, mutant.file);
  const original = readFileSync(path, "utf8");
  // Le fichier peut avoir été extrait avec des fins de ligne Windows : on compare sur des « \n ».
  const crlf = original.includes("\r\n");
  const text = crlf ? original.replaceAll("\r\n", "\n") : original;
  // Une fonction, pour que `$` dans le texte de remplacement reste littéral.
  const mutated = text.replace(mutant.from, () => mutant.to);
  const jugement = await avecLeFichierMute(
    path,
    original,
    crlf ? mutated.replaceAll("\n", "\r\n") : mutated,
    () => runSuite(mutant.suite ?? RULE_SUITE),
  );
  results.push({ name: mutant.name, jugement });
  // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
  console.log(ligneDuJugement(jugement, mutant.name));
}

process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
