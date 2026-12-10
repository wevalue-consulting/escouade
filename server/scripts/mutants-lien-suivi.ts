// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'adresse d'un lien suivi sur sa carte de validation (#819, suite de #804) : la carte
 * d'un lien que le collègue IA suit sur une page (`computer_click` ouvert comme `computer_navigate`)
 * montre en première ligne, sous « URL », l'adresse qu'il ouvrira, tirée de sa cible
 * (`target.pageUrl`), en entier, dans la conversation, sur la page du collègue IA et dans « Vous
 * attendent », sans la répéter quand un argument la montre déjà et sans la montrer pour un clic qui
 * reste un clic. Slack et Teams montrent la même ligne, la cible passée par l'aperçu qui masque un
 * secret, et la carte fermée d'un lien suivi ne s'y autorise que si l'adresse y tient en entier.
 *
 * Les mutants de la carte de #804 sont dans `mutants-vigilance.ts` (276 et suivants) ; ceux de la
 * garde de Slack et Teams pour une action fermée (#104), dans `mutants-lasuite.ts`. Ce banc-ci ne
 * tient que l'adresse d'un lien suivi, et ne lance aucune suite d'intégration.
 *
 *   bun server/scripts/mutants-lien-suivi.ts         # depuis la racine
 *   bun server/scripts/mutants-lien-suivi.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Aucune
 * de ces suites n'a besoin de base de données. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const APP_SUITE = "app/tests/carte-lien-suivi-adresse.test.tsx";
const UNIT_SUITE = "server/tests/carte-lien-suivi-adresse.test.ts";
const CHAT_SUITE = "server/tests/delivery-routes.test.ts";

// Les fichiers mutés.
const TOOL_NAME = "shared/tool-name.ts";
const TOOL_WORDS = "app/src/lib/i18n/tool-words.ts";
const WAITING = "app/src/components/approvals/waiting.tsx";
const INLINE_CARD = "app/src/components/approvals/inline-approval.tsx";
const CHAT = "server/src/delivery/opentag.ts";
const CHAT_AGENT = "server/src/delivery/opentag-agent.ts";

const MUTANTS: Mutant[] = [
  // La ligne de l'adresse (`approvalDetails`, `followedAddress`).
  {
    name: "la carte d'un lien suivi ne montre plus l'adresse qu'il ouvrira",
    group: "ligne",
    file: TOOL_NAME,
    from: '  const opens = address === undefined ? [] : [{ label: "URL", value: address }];\n',
    to: "  const opens: { label: string; value: string }[] = [];\n",
    suites: [APP_SUITE, UNIT_SUITE, CHAT_SUITE],
  },
  {
    name: "la ligne de l'adresse ne porte plus l'intitulé d'une navigation demandée par le modèle, « URL »",
    group: "ligne",
    file: TOOL_NAME,
    from: '[{ label: "URL", value: address }];\n',
    to: '[{ label: "Adresse", value: address }];\n',
    suites: [APP_SUITE, UNIT_SUITE],
  },
  {
    name: "l'adresse passe après les autres lignes",
    group: "ligne",
    file: TOOL_NAME,
    from: "  return [...opens, ...lines];\n",
    to: "  return [...lines, ...opens];\n",
    suites: [UNIT_SUITE],
  },
  {
    name: "un appel sans arguments perd la ligne de l'adresse",
    group: "ligne",
    file: TOOL_NAME,
    from: '  if (!args || typeof args !== "object" || Array.isArray(args)) return opens;\n',
    to: '  if (!args || typeof args !== "object" || Array.isArray(args)) return [];\n',
    suites: [UNIT_SUITE],
  },
  {
    name: "l'adresse est répétée quand un argument la montre déjà : une navigation demandée par le modèle a deux lignes « URL »",
    group: "ligne",
    file: TOOL_NAME,
    from: '  if (args && typeof args === "object" && Object.values(args).includes(page))\n    return undefined;\n',
    to: "",
    suites: [APP_SUITE, UNIT_SUITE, CHAT_SUITE],
  },
  {
    name: "un clic qui reste un clic montre l'adresse de la page déjà ouverte",
    group: "ligne",
    file: TOOL_NAME,
    from: '  if (toolRef !== "computer_navigate") return undefined;\n',
    to: "",
    suites: [APP_SUITE, UNIT_SUITE],
  },
  {
    name: "une adresse vide ou faite d'espaces fait une ligne",
    group: "ligne",
    file: TOOL_NAME,
    from: '  if (typeof page !== "string" || !page.trim()) return undefined;\n',
    to: '  if (typeof page !== "string") return undefined;\n',
    suites: [UNIT_SUITE],
  },
  // L'interface passe la cible à chaque carte.
  {
    name: "l'interface ne passe plus la cible aux lignes de la carte",
    group: "interface",
    file: TOOL_WORDS,
    from: "  return approvalDetailsIn(args, locale(), toolRef, destination, target);\n",
    to: "  return approvalDetailsIn(args, locale(), toolRef, destination);\n",
    suites: [APP_SUITE],
  },
  {
    name: "le cadre de ce qui partira ne lit plus la cible",
    group: "interface",
    file: WAITING,
    from: "  const details = approvalDetails(args, toolRef, destination, target);\n",
    to: "  const details = approvalDetails(args, toolRef, destination);\n",
    suites: [APP_SUITE],
  },
  {
    name: "sur la page du collègue IA, la ligne d'un lien suivi ne reçoit plus sa cible",
    group: "interface",
    file: WAITING,
    from: '          className="mt-1"\n          target={request.action.target}\n',
    to: '          className="mt-1"\n',
    suites: [APP_SUITE],
  },
  {
    name: "dans « Vous attendent », la ligne d'un lien suivi ne reçoit plus sa cible",
    group: "interface",
    file: WAITING,
    from: "          args={request.action.args}\n          target={request.action.target}\n",
    to: "          args={request.action.args}\n",
    suites: [APP_SUITE],
  },
  {
    name: "dans la conversation, la carte d'un lien suivi ne reçoit plus sa cible",
    group: "interface",
    file: INLINE_CARD,
    from: "                        target={request.action.target}\n",
    to: "",
    suites: [APP_SUITE],
  },
  // Slack et Teams.
  {
    name: "la carte Slack ne passe plus la cible à ses lignes",
    group: "messagerie",
    file: CHAT,
    from: "    destination,\n    target,\n  )\n    .slice(0, CHAT_CARD_FIELDS)",
    to: "    destination,\n  )\n    .slice(0, CHAT_CARD_FIELDS)",
    suites: [UNIT_SUITE, CHAT_SUITE],
  },
  {
    name: "la carte Slack ne reçoit plus la cible de la demande",
    group: "messagerie",
    file: CHAT_AGENT,
    from: "      approvalPreview(record.action.target),\n",
    to: "",
    suites: [CHAT_SUITE],
  },
  {
    name: "la carte Slack reçoit la cible sans l'aperçu : un jeton dans l'adresse y passe en clair",
    group: "messagerie",
    file: CHAT_AGENT,
    from: "      approvalPreview(record.action.target),\n",
    to: "      record.action.target,\n",
    suites: [CHAT_SUITE],
  },
  {
    name: "une adresse que la carte Slack masquerait passe pour montrée en entier",
    group: "messagerie",
    file: CHAT,
    from: "  if (address !== undefined && !shownWhole(address)) return false;\n",
    to: "",
    suites: [UNIT_SUITE, CHAT_SUITE],
  },
  {
    name: "une adresse de plus de 300 caractères passe pour montrée en entier dans Slack",
    group: "messagerie",
    file: CHAT,
    from: "    destination,\n    target,\n  );\n  return (",
    to: "    destination,\n  );\n  return (",
    suites: [UNIT_SUITE, CHAT_SUITE],
  },
  {
    name: "la carte fermée d'un lien suivi s'autorise depuis Slack même quand son adresse n'y tient pas",
    group: "messagerie",
    file: CHAT_AGENT,
    from: "    !shownWholeInChat(action.args, action.toolRef, undefined, action.target)\n",
    to: "    false\n",
    suites: [CHAT_SUITE],
  },
  {
    name: "la garde de l'adresse vaut pour une carte ordinaire : un lien suivi à l'adresse longue n'arrive plus en carte",
    group: "messagerie",
    file: CHAT_AGENT,
    from: "undefined &&\n    action.policy?.closed === true &&\n    !shownWholeInChat(action.args, action.toolRef, undefined, action.target)\n",
    to: "undefined &&\n    !shownWholeInChat(action.args, action.toolRef, undefined, action.target)\n",
    suites: [CHAT_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
