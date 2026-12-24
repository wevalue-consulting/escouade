// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du registre sur une instance à services (spec 17, question 12) : les questions d'un
 * collègue IA (#771, suite de #631). Sur une instance à services, la ligne d'une question
 * (`ask_person`, `agent.escalated` et `agent.escalation_failed`) ne garde que sa longueur, même quand
 * seule la personne de la conversation la lit ; le lecteur du registre retire le texte des lignes déjà
 * écrites, même marquées `ownerOnly`, pour l'API, l'export CSV et l'écran, qui la lit ; les outils de
 * coordination tiennent l'instance à services de la configuration. Sans services, rien ne change.
 *
 * Et une écriture Grist reprise par la personne (#696, suite de la revue croisée de #693) : au premier
 * retour comme à la relecture de sa carte, elle est dite faite par la personne, à la conversation
 * comme au registre, sans refus de service ni écriture rejouée ; une écriture validée part une fois,
 * et son résultat n'est rendu que si ses organisations restent ouvertes à la personne. Seules la
 * phrase de la porte et la marque du magasin disent la reprise : un autre rejeu en chaîne reste un
 * résultat de l'application, et une application qui écrit la phrase reste dans son enveloppe.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-registre-services.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-registre-services.ts 1 3   # seulement ces numéros
 *
 * Le mutant 1 est celui que demande l'issue, fait d'abord à la main : l'outil des questions garde le
 * texte sur une instance à services. L'essai à deux comptes de deux services le tue.
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * Sur le modèle de `mutants-memoire-service.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const ESSAI = "server/tests/cloisonnement-deux-services.integration.test.ts";
const QUESTIONS = "server/tests/registre-questions-services.test.ts";
const RELAIS = "server/tests/registre-relais-services.test.ts";
/** #696 : l'enveloppe du contenu tiers, autour de la réponse d'une application. */
const ENVELOPPE = "server/tests/untrusted-content.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const GRIST = "server/tests/grist-connection.integration.test.ts";
const NEEDS_DATABASE = new Set([ESSAI, GRIST]);

/** #772 : le branchement, lu dans la source de `index.ts`. */
const SERVICES_LUS = "server/tests/services-enabled-branchement.test.ts";
const SERVEUR = "server/src/index.ts";
const APPLICATION = "server/src/app.ts";

const ESCALATION = "server/src/agents/escalation.ts";
const REGLE = "server/src/agents/meme-personne.ts";
const LECTEUR = "server/src/audit-partage-prive.ts";
const COORDINATION = "server/src/agents/handoff-tool.ts";
const BRANCHEMENT = "server/src/agents/coordination-wiring.ts";
/** #696 : le magasin des connecteurs, la réponse du collègue IA, et la porte des validations. */
const MAGASIN = "server/src/plugins/plugin-store/calls.ts";
const REPONSE = "server/src/plugins/tools.ts";
const PORTE = "server/src/approvals/service.ts";
/** #696 : la ligne d'une étape dans la conversation, et l'étape dans une suite repliée. */
const LIGNE = "app/src/components/channels/chat-transcript.tsx";
const ETAPES = "app/src/components/channels/tool-activity.tsx";
const FRANCAIS = "app/tests/interface-en-francais.test.tsx";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group:
    | "écriture"
    | "lecture"
    | "règle"
    | "branchement"
    | "reprise"
    | "restitution";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // L'écriture : la ligne d'une question ne garde que sa longueur.
  {
    name: "l'outil des questions garde le texte sur une instance à services",
    group: "écriture",
    file: ESCALATION,
    from: "    readByOthers !== true,\n    options.servicesEnabled === true,\n",
    to: "    readByOthers !== true,\n    false,\n",
    suites: [ESSAI, QUESTIONS],
  },
  {
    name: "sans services, l'outil des questions ne garde plus le texte que sa seule personne lit",
    group: "écriture",
    file: ESCALATION,
    from: "    readByOthers !== true,\n    options.servicesEnabled === true,\n",
    to: "    false,\n    options.servicesEnabled === true,\n",
    suites: [ESSAI, QUESTIONS],
  },
  // La règle, commune aux relais et aux questions.
  {
    name: "la règle commune ignore l'instance à services",
    group: "règle",
    file: REGLE,
    from: "  return !servicesEnabled && resteAUneSeulePersonne;",
    to: "  return resteAUneSeulePersonne;",
    suites: [ESSAI, QUESTIONS, RELAIS],
  },
  // La lecture : les lignes déjà écrites, même marquées.
  {
    name: "le lecteur rend le texte d'une question marquée sur une instance à services",
    group: "lecture",
    file: LECTEUR,
    from: "    if (texteDeLaQuestionAuRegistre(seuleLaPersonneLaLisait, servicesEnabled))",
    to: "    if (seuleLaPersonneLaLisait)",
    suites: [ESSAI, QUESTIONS, RELAIS],
  },
  {
    name: "sans services, le lecteur retire le texte d'une question marquée",
    group: "lecture",
    file: LECTEUR,
    from: "    if (texteDeLaQuestionAuRegistre(seuleLaPersonneLaLisait, servicesEnabled))",
    to: "    if (false)",
    suites: [ESSAI, QUESTIONS],
  },
  // Le branchement : de la configuration à l'outil des questions.
  {
    name: "les outils de coordination ne passent pas l'instance à services à l'outil des questions",
    group: "branchement",
    file: COORDINATION,
    from: "      servicesEnabled: options.servicesEnabled === true,\n",
    to: "",
    suites: [ESSAI, QUESTIONS],
  },
  {
    name: "wireCoordination ne lit pas les services de la configuration",
    group: "branchement",
    file: BRANCHEMENT,
    from: "    servicesEnabled: Boolean(config.services?.length),\n",
    to: "",
    suites: [ESSAI],
  },
  // #696 : une écriture Grist reprise par la personne.
  {
    name: "une reprise par la personne est lue comme un résultat de Grist, et refusée pour son organisation",
    group: "reprise",
    file: MAGASIN,
    from: '        typeof approval.replay === "string" &&\n        doneByPerson(approval.replay)\n',
    to: "        false\n",
    suites: [ESSAI],
  },
  {
    name: "le magasin ne marque pas la reprise par la personne",
    group: "reprise",
    file: MAGASIN,
    from: "          isError: false,\n          handledByPerson: true,\n",
    to: "          isError: false,\n",
    suites: [ESSAI],
  },
  {
    name: "la phrase de la reprise arrive au collègue IA dans l'enveloppe du contenu tiers",
    group: "reprise",
    file: REPONSE,
    from: "  if (result.handledByPerson) return HANDLED_BY_PERSON;\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "la conversation montre la phrase de la reprise écrite pour le collègue IA",
    group: "reprise",
    file: LIGNE,
    from: "              doneByYou(answer)\n",
    to: "              false\n",
    suites: [FRANCAIS],
  },
  {
    name: "une suite d'étapes repliée montre la phrase de la reprise écrite pour le collègue IA",
    group: "reprise",
    file: ETAPES,
    from: "          doneByYou(answer)\n",
    to: "          false\n",
    suites: [FRANCAIS],
  },
  {
    name: "la porte laisse partir une écriture que la personne a reprise",
    group: "reprise",
    file: PORTE,
    from: "        return { replay: HANDLED_BY_PERSON, complete: async () => undefined };",
    to: "        return { complete: async () => undefined };",
    suites: [ESSAI],
  },
  {
    name: "un résultat d'écriture Grist est rendu sans relire les organisations de la personne",
    group: "restitution",
    file: MAGASIN,
    from: "        if (gristByService) return deliverGrist(answer);",
    to: "        if (false) return deliverGrist(answer);",
    suites: [ESSAI],
  },
  // #696, revue de la PR : seule la marque dit la reprise, jamais un autre texte.
  {
    name: "tout rejeu en chaîne est dit fait par la personne, sans relire ses organisations",
    group: "reprise",
    file: MAGASIN,
    from: '        typeof approval.replay === "string" &&\n        doneByPerson(approval.replay)\n',
    to: '        typeof approval.replay === "string"\n',
    suites: [ESSAI],
  },
  {
    name: "une application qui écrit la phrase de la reprise sort de son enveloppe",
    group: "reprise",
    file: REPONSE,
    from: "  if (result.handledByPerson) return HANDLED_BY_PERSON;\n",
    to: "  if (result.handledByPerson || result.text?.trim() === HANDLED_BY_PERSON)\n    return HANDLED_BY_PERSON;\n",
    suites: [ENVELOPPE],
  },
  {
    name: "un reçu Grist est rendu après la clôture du permis sans revérifier le service",
    group: "restitution",
    file: MAGASIN,
    from: "          if (gristByService && (!answer.isError || answer.gristOrganizations))",
    to: "          if (false)",
    suites: [GRIST],
  },
  {
    name: "une seule organisation suffit à rendre un reçu Grist commun à plusieurs",
    group: "restitution",
    file: MAGASIN,
    from: "!answer.gristOrganizations.every((id) => current?.includes(id))",
    to: "!answer.gristOrganizations.some((id) => current?.includes(id))",
    suites: [ESSAI],
  },
  // #772 : le branchement de `servicesEnabled` et de `botsJoignables`.
  {
    name: "index.ts ne dit plus au bureau des relais que l'instance a des services",
    group: "branchement",
    file: SERVEUR,
    from: "  servicesEnabled,\n  // The asking conversation, told it is now waiting on the Bot it asked.",
    to: "  // The asking conversation, told it is now waiting on the Bot it asked.",
    suites: [SERVICES_LUS],
  },
  {
    name: "index.ts ne dit plus aux conversations de groupe que l'instance a des services",
    group: "branchement",
    file: SERVEUR,
    from: "  servicesEnabled,\n  activity: activiteDuGroupe(",
    to: "  activity: activiteDuGroupe(",
    suites: [SERVICES_LUS],
  },
  {
    name: "index.ts ne dit plus au lecteur du registre que l'instance a des services",
    group: "branchement",
    file: SERVEUR,
    from: "createAuditReader(database, { servicesEnabled }),",
    to: "createAuditReader(database),",
    suites: [SERVICES_LUS],
  },
  {
    name: "app.ts filtre les fonctions de données aussi sur une instance sans services",
    group: "branchement",
    file: APPLICATION,
    from: "config.services?.length && agentProfileStore\n          ? botsJoignables(",
    to: "agentProfileStore\n          ? botsJoignables(",
    suites: [ESSAI],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous les mutants,
 * mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne ; le fichier muté
 * est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
