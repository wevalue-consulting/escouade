// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la consultation (#82) : un collègue IA consulte un collègue que ses droits `bot` lui
 * ouvrent, en lecture seule (spec 16 : plus de chef d'équipe marqué). Chaque garantie de la spec 01 (« Ce qu'on ajoute », 1 à 3) est cassée à son tour, et une
 * suite doit le voir.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-consultation.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-consultation.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie une ligne de la règle, lance les suites qui doivent la tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une
 * erreur d'import ou un plantage ne compte pas, ce n'est pas une suite qui voit la différence. Le
 * script sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît pas une fois
 * exactement, si un fichier n'est pas rendu tel quel, ou si un mutant survit. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 *
 * NE SONT PAS MUTÉS, et pourquoi :
 *  - le reste du câblage de `server/src/index.ts` (portée, équipes) : aucun test ne démarre le
 *    serveur entier. La suite d'intégration en est le miroir. L'échéance, elle, passe par
 *    `agents/cablage-du-tour.ts`, muté ici ;
 *  - `turnTimeoutMs: delai.ms` dans `subagent.ts` : le minuteur compté depuis le lancement l'arrête
 *    toujours avant, ce filet ne se voit donc pas ;
 *  - les textes de chaque refus un par un : `equipe.test.ts` les relit dans la spec, et un mutant
 *    par texte n'apprendrait rien de plus que les deux qui sont ici ;
 *  - (#150) le texte de la demande retirée, passé tel quel à `withdrawPending` par `index.ts` : la
 *    suite d'intégration en est le miroir, et le choix du texte, dans `subagent.ts`, est muté ;
 *  - (#152) le registre passé par `index.ts` à la consultation (`registre: auditSink(…)`) : la
 *    suite d'intégration en est le miroir. Les consignes du spécialiste et la description de l'outil
 *    mot par mot : `equipe.test.ts` les relit dans la spec ; le choix de chacune est muté ici.
 *
 * Escouade (#711) : le filtre « Lancé par » du registre propose la consultation (groupe « filtre ») :
 * le menu, sa puce et le code envoyé à l'écran, pour la liste comme pour l'export ; l'origine
 * enregistrée et une question au registre au serveur ; et, sur la vraie base, ce que le filtre
 * trouve, sans rien faire lire de plus à un administrateur, sur une instance à services comme sans.
 *
 * Sur le modèle de `mutants-menage-v1.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const EQUIPE_TESTS = "server/tests/equipe.test.ts";
const CONSULTATION_TESTS = "server/tests/consultation.test.ts";
const PROMPT_TESTS = "server/tests/team-lead-prompt.test.ts";
const INTEGRATION = "server/tests/consultation.integration.test.ts";
const GRIST_INTEGRATION = "server/tests/consultation-grist.integration.test.ts";
const SHARED_SUBAGENT = "shared/subagent.test.ts";
const SHARED_CONSULTATION = "shared/consultation.test.ts";
const CARTE = "app/tests/subtask-step.test.tsx";
const REGISTRE = "app/tests/audit-consultation.test.tsx";
const CABLAGE_TESTS = "server/tests/cablage-du-tour.test.ts";
const LIVRAISON_TESTS = "server/tests/agent-handoff-delivery.test.ts";
// Escouade (#711) : le filtre « Lancé par » du registre, à l'écran et au serveur.
const FILTRE_ECRAN = "app/tests/registre-lance-par-consultation.test.tsx";
const FILTRE_SERVEUR = "server/tests/registre-filtre-consultation.test.ts";
const FILTRE_INTEGRATION =
  "server/tests/registre-filtre-consultation.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([
  INTEGRATION,
  GRIST_INTEGRATION,
  FILTRE_INTEGRATION,
]);

const EQUIPE = "server/src/agents/equipe.ts";
const CONSULTATION = "server/src/agents/consultation.ts";
const SUBAGENT = "server/src/agents/subagent.ts";
const RESTRICTION = "server/src/proactive/restriction.ts";
const CALLS = "server/src/plugins/plugin-store/calls.ts";
const COPILOT = "server/src/copilot.ts";
const RUN_TURN = "toolkit/src/run-turn.ts";
const RESOLVER = "server/src/agents/agent-resolver.ts";
const CABLAGE = "server/src/agents/cablage-du-tour.ts";
const RELAIS = "server/src/agents/handoff-wiring.ts";
const LIVRAISON = "server/src/agents/handoff-delivery.ts";
const RUN_MODE = "server/src/agents/run-mode.ts";
const CALLBACK = "server/src/agents/callback-token.ts";
const SHARED_USE = "server/src/plugins/shared-use.ts";
const RESULTAT = "shared/subagent.ts";
const PERSONNE = "shared/consultation.ts";
const ACTIVITE = "app/src/components/channels/tool-activity.tsx";
const ETAPE = "app/src/components/channels/subtask-step.tsx";
const AFFICHAGE = "app/src/lib/plugins/tool-result.ts";
const CELLULES = "app/src/components/audit/audit-cells.tsx";
// Escouade (#127) : la carte d'une consultation et « Demander à ».
const CARTE_CONSULTATION = "app/tests/carte-consultation.test.tsx";
const DEMANDER_A = "app/tests/demander-a.test.ts";
const DEMONSTRATION = "app/tests/demander-a-demonstration.test.tsx";
const TEXTE_CONFIE = "app/src/lib/subagents/demander-a.ts";
const NOUVELLE = "app/src/routes/_authed/_app/channel/new.tsx";
const VUE = "app/src/components/channels/conversation-view.tsx";
const REQUETES = "app/src/lib/agents/queries.ts";
// Escouade (#150) : les six suites de la consultation, et trois relevées par les revues.
const TOOL_SEARCH = "server/src/agents/tool-search.ts";
const CALL_POLICY = "server/src/plugins/plugin-store/call-policy.ts";
const DRY_RUN = "server/src/computer/policy-dry-run.ts";
const ET_SI = "shared/what-if.ts";
const ET_SI_CHECK = "server/src/what-if-check.ts";
const ACTIVE_BOT = "app/src/lib/copilot/active-bot.tsx";
const CONVERSATION_APP = "app/src/components/channels/channel-chat.tsx";
const CARTE_CONVERSATION = "app/tests/carte-consultation-conversation.test.tsx";
const TOOL_SEARCH_TESTS = "server/tests/tool-search.test.ts";
const DRY_RUN_TESTS = "server/tests/policy-dry-run.test.ts";
const ET_SI_TESTS = "server/tests/what-if-consultation.test.ts";
const TELEMETRIE = "server/tests/product-telemetry-stop-outcome.test.ts";
// Escouade (#711)
const FILTRES = "app/src/components/audit/audit-filters.tsx";
const REGISTRE_SERVEUR = "server/src/audit.ts";
const QUESTION_AU_REGISTRE = "server/src/audit-ask.ts";
const PAGE_DU_REGISTRE = "app/src/components/manage/audit-page.tsx";
/*
 * Escouade (#945) : la liste des tours sans témoin, que lisent la couleur de « Lancé par », la vue
 * « Sans témoin » et la consigne d'une question au registre, et leurs deux tests.
 */
const SANS_TEMOIN = "shared/audit-filters.ts";
const SANS_TEMOIN_ECRAN = "app/tests/audit-sans-temoin.test.tsx";
const SANS_TEMOIN_CONSIGNE = "server/tests/audit-ask.test.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group:
    | "équipe"
    | "lecture seule"
    | "lancement"
    | "délai"
    | "retour"
    | "carte"
    | "registre"
    | "filtre"
    // Escouade (#1584) : la carte de connexion du collègue consulté.
    | "connexion"
    // Escouade (#1757) : le fuseau de la personne, porté au tour consulté.
    | "fuseau";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // L'équipe : le demandeur intégré, les droits, la visibilité, la pause, relus et échouant fermé.
  {
    // Spec 16 (#564) : à la place du marqueur, le droit `bot` lu au verdict.
    name: "le droit bot n'est pas lu au verdict",
    group: "équipe",
    file: EQUIPE,
    from: "droits(chefId).then((ids) => new Set(ids))",
    to: "droits(chefId).then(() => ({ has: (_id: string) => true }))",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS, INTEGRATION],
  },
  {
    // Spec 16 (question 6) : le demandeur reste un collègue intégré.
    name: "la règle du demandeur intégré est retirée",
    group: "équipe",
    file: EQUIPE,
    from: "      if (!integre)\n",
    to: "      if (false)\n",
    suites: [EQUIPE_TESTS, INTEGRATION],
  },
  {
    name: "un demandeur distant lit la section consultation",
    group: "équipe",
    file: EQUIPE,
    from: "      return estIntegre(ligne) && permis.length > 0;",
    to: "      return permis.length > 0;",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue sans droit bot est de l'équipe",
    group: "équipe",
    file: EQUIPE,
    from: "permis.has(profile.id) &&",
    to: "true &&",
    suites: [EQUIPE_TESTS, INTEGRATION],
  },
  {
    name: "le chef est de sa propre équipe",
    group: "équipe",
    file: EQUIPE,
    from: "profile.id !== chefId &&",
    to: "true &&",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue que la personne a caché est de l'équipe",
    group: "équipe",
    file: EQUIPE,
    from: "!profile.hidden &&",
    to: "true &&",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue supprimé est de l'équipe",
    group: "équipe",
    file: EQUIPE,
    from: "profile.deletedAt === null,",
    to: "true,",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un genre illisible passe pour intégré",
    group: "équipe",
    file: EQUIPE,
    from: 'distant: genres.get(profile.id) !== "built_in",',
    to: 'distant: genres.get(profile.id) === "remote_ag_ui",',
    suites: [EQUIPE_TESTS],
  },
  {
    name: "une pause illisible passe pour une absence de pause",
    group: "équipe",
    file: EQUIPE,
    from: "enPause: await deps.enPause(actorId, profile.id).catch(() => true),",
    to: "enPause: await deps.enPause(actorId, profile.id).catch(() => false),",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue sans droit bot lit la section consultation",
    group: "équipe",
    file: EQUIPE,
    from: "      return estIntegre(ligne) && permis.length > 0;",
    to: "      return estIntegre(ligne) && permis.length >= 0;",
    suites: [EQUIPE_TESTS, INTEGRATION],
  },
  {
    name: "un collègue distant est consulté",
    group: "équipe",
    file: EQUIPE,
    from: "  if (membre.distant) return",
    to: "  if (false) return",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS, INTEGRATION],
  },
  // #151 : un collègue créé dans l'interface, « Intégré » sur sa page, n'est pas dit hors d'Escouade.
  {
    name: "un collègue créé dans l'interface est dit tourner hors d'Escouade",
    group: "équipe",
    file: EQUIPE,
    from: "  return membre.creeDansLInterface\n",
    to: "  return false\n",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "tout collègue relié à une adresse passe pour créé dans l'interface",
    group: "équipe",
    file: EQUIPE,
    from: "            profile.endpoint === deps.adresseDuDeploiement\n",
    to: "            true\n",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "deux adresses absentes passent pour la même",
    group: "équipe",
    file: EQUIPE,
    from: '            ...(typeof profile.endpoint === "string" &&\n',
    to: "            ...(true &&\n",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue en pause est consulté",
    group: "équipe",
    file: EQUIPE,
    from: "  if (membre.enPause) return",
    to: "  if (false) return",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS, INTEGRATION],
  },
  /*
   * Escouade (#1452, #1459) : le collègue nommé, par son identifiant ou par son nom affiché porté par
   * un seul collègue. Une règle dans `shared/consultation.ts`, pour le serveur et pour l'écran.
   */
  {
    name: "l'identifiant nommé doit être écrit exactement : casse, espaces autour, accents",
    group: "équipe",
    file: PERSONNE,
    from: "  const parId = liste.find((candidat) => cleDeCollegue(candidat.id) === voulu);",
    to: "  const parId = liste.find((candidat) => candidat.id === nomme);",
    suites: [EQUIPE_TESTS, SHARED_CONSULTATION],
  },
  {
    name: "le nom affiché d'un collègue de la liste n'est pas reconnu",
    group: "équipe",
    file: PERSONNE,
    from: "  return parNom.length === 1 ? parNom[0] : undefined;",
    to: "  return undefined;",
    suites: [
      EQUIPE_TESTS,
      CONSULTATION_TESTS,
      SHARED_CONSULTATION,
      CARTE_CONSULTATION,
    ],
  },
  {
    name: "un nom que portent deux collègues en choisit un",
    group: "équipe",
    file: PERSONNE,
    from: "  return parNom.length === 1 ? parNom[0] : undefined;",
    to: "  return parNom[0];",
    suites: [EQUIPE_TESTS, SHARED_CONSULTATION],
  },
  {
    name: "le refus hors de l'équipe ne dit plus de répondre sans lui",
    group: "équipe",
    file: EQUIPE,
    from: `  "Réponds sans lui et dis-le, sans conclure qu'il n'existe pas ni proposer de le créer.";`,
    to: `  "";`,
    suites: [EQUIPE_TESTS],
  },
  {
    name: "les consignes du chef s'écartent de la spec",
    group: "équipe",
    file: EQUIPE,
    from: '"1. Découpe-la en questions, une par collègue concerné.",',
    to: '"1. Découpe-la en questions.",',
    suites: [EQUIPE_TESTS],
  },
  {
    name: "la liste de l'équipe ne donne pas l'identifiant à nommer",
    group: "équipe",
    file: EQUIPE,
    from: `\`- \${membre.name} (\${membre.id})\${`,
    to: `\`- \${membre.name}\${`,
    suites: [EQUIPE_TESTS, PROMPT_TESTS, INTEGRATION],
  },
  {
    name: "la section consultation n'est pas dans le prompt",
    group: "équipe",
    file: COPILOT,
    from: 'promptSection("consultation", consignesDuChef(run.equipe))',
    to: "[]",
    suites: [PROMPT_TESTS, INTEGRATION],
  },
  {
    name: "le tour du chef ne lit pas son équipe",
    group: "équipe",
    file: COPILOT,
    from: "const equipe = await equipeDuChef(passing);",
    to: "const equipe = null;",
    suites: [INTEGRATION],
  },
  {
    name: "l'équipe du tour n'arrive pas jusqu'au prompt",
    group: "équipe",
    file: COPILOT,
    from: "        ...(equipe ? { equipe } : {}),\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "l'équipe lue à chaque tour lit tout le monde avant de savoir s'il consulte",
    group: "équipe",
    file: SUBAGENT,
    from: "!consultation ||\n            !(await consultation.equipes.consulte(parent.botId))",
    to: "!consultation",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "l'équipe lue à chaque tour compte les collègues en pause et distants",
    group: "équipe",
    file: SUBAGENT,
    from: "return equipe.chef.integre ? consultables(equipe) : null;",
    to: "return equipe.chef.integre ? equipe.membres : null;",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },

  // La lecture seule : la liste blanche au chargement, à chaque exécution, et à la porte des appels.
  {
    name: "un spécialiste consulté garde tous ses outils",
    group: "lecture seule",
    file: RESTRICTION,
    from: "  if (isConsultationInitiator(initiator)) {",
    to: "  if (false) {",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "la liste blanche admet tout",
    group: "lecture seule",
    file: RESTRICTION,
    from: "CONSULTATION_OWN_READS.has(tool.name) || allowed.has(tool.ref);",
    to: "true;",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un outil intégré de plus est admis",
    group: "lecture seule",
    file: CONSULTATION,
    from: '  "show_app_access",\n]);',
    to: '  "show_app_access",\n  "remember_personal_fact",\n]);',
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la liste blanche n'est pas revérifiée à l'exécution",
    group: "lecture seule",
    file: RESTRICTION,
    from: "if (!admitted(await reads(botId), tool))",
    to: "if (false)",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un spécialiste consulté reçoit la coordination",
    group: "lecture seule",
    file: RESTRICTION,
    from: " && !isConsultationInitiator(initiator)",
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la porte de chaque appel laisse passer une consultation",
    group: "lecture seule",
    file: CALLS,
    from: "        isConsultationInitiator(input.initiator) &&\n",
    to: "        false &&\n",
    suites: [INTEGRATION, GRIST_INTEGRATION],
  },
  {
    name: "la porte de chaque appel admet tout outil en consultation",
    group: "lecture seule",
    file: CALLS,
    from: "luEnConsultation(entry, serverId, toolName, advertised[0])",
    to: "true",
    suites: [INTEGRATION, GRIST_INTEGRATION],
  },
  {
    name: "la recherche sur le web s'ouvre à une consultation",
    group: "lecture seule",
    file: CONSULTATION,
    from: "return Object.hasOwn(RESEARCH_TOOLS, serverId);",
    to: "return false;",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "la porte oublie la recherche sur le web",
    group: "lecture seule",
    file: CONSULTATION,
    from: "return !rechercheSurLeWeb(serverId) && reviewedRead(",
    to: "return reviewedRead(",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "la portée oublie la recherche sur le web",
    group: "lecture seule",
    file: CONSULTATION,
    from: "      if (rechercheSurLeWeb(server.id)) continue;\n",
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la portée admet toute lecture, revue ou non",
    group: "lecture seule",
    file: CONSULTATION,
    from: "if (tool.reviewedRead) reads.add(tool.ref);",
    to: "reads.add(tool.ref);",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un spécialiste consulté reçoit les outils d'ordinateur",
    group: "lecture seule",
    file: SUBAGENT,
    from: "? { turnTimeoutMs: delai.ms, toolsForTurn: async () => [] }",
    to: "? { turnTimeoutMs: delai.ms }",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "une consultation relue d'un autre processus redevient la personne",
    group: "lecture seule",
    file: CALLBACK,
    from: '    kind !== "consultation" &&\n',
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un compte partagé suit une consultation sans racine",
    group: "lecture seule",
    file: SHARED_USE,
    from: '        !initiator.origin ||\n        initiator.origin.kind === "handoff" ||\n        initiator.origin.kind === "consultation"',
    to: '        initiator.origin.kind === "handoff" ||\n        initiator.origin.kind === "consultation"',
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "une consultation ne tourne plus comme sa demande",
    group: "lecture seule",
    file: RUN_MODE,
    from: '    case "consultation":\n',
    to: "",
    suites: [CONSULTATION_TESTS],
  },

  // Le lancement : plafond commun, place rendue, collègue nommé, initiateur, point de suivi.
  {
    name: "le plafond laisse passer un sixième lancement",
    group: "lancement",
    file: SUBAGENT,
    from: "if (started >= perAnswer) return refuse(refus.plafond(perAnswer));",
    to: "if (started > perAnswer) return refuse(refus.plafond(perAnswer));",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un refus garde la place qu'il a prise",
    group: "lancement",
    file: SUBAGENT,
    from: 'if (typeof decide !== "object") started -= 1;',
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "nommer le chef autrement écrit lance une consultation",
    group: "lancement",
    file: SUBAGENT,
    from: "nomme && nomme.toLowerCase() !== parent.botId.toLowerCase()",
    to: "nomme && nomme !== parent.botId",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un point de suivi laisse consulter",
    group: "lancement",
    file: SUBAGENT,
    from: "            ? refuse(refus.pointDeSuivi())\n",
    to: "            ? {}\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "sans consultation câblée, nommer un collègue lance une copie du demandeur",
    group: "lancement",
    file: SUBAGENT,
    from: "if (!consultation)\n          return refuse(refus.horsEquipe(consulte, [], parent.botId));",
    to: "if (!consultation)\n          return {};",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "le verdict de l'équipe est ignoré",
    group: "lancement",
    file: SUBAGENT,
    from: "if (!verdict.ok) return refuse(verdict.refus);",
    to: "if (!verdict.ok) return {};",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "c'est une copie du chef qui est lancée",
    group: "lancement",
    file: SUBAGENT,
    from: "agentId: collegue?.id ?? parent.botId,",
    to: "agentId: parent.botId,",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "l'initiateur de la consultation ne nomme pas le tour du chef",
    group: "lancement",
    file: SUBAGENT,
    from: "                    parent.runId ?? parent.threadId,\n",
    to: "                    parent.threadId,\n",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },

  // Le délai : 4 minutes depuis le lancement, raccourci par l'échéance du chef, refus sous 60 s.
  {
    name: "moins de 60 s avant l'échéance, la consultation part quand même",
    group: "délai",
    file: SUBAGENT,
    from: "        if (!delai)\n          return refuse(refus.tempsInsuffisant(verdict.collegue.name));\n",
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "pile 60 s avant l'échéance, la consultation part",
    group: "délai",
    file: EQUIPE,
    from: "if (reste <= 0) return null;",
    to: "if (reste < 0) return null;",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "l'échéance du chef ne raccourcit pas le délai",
    group: "délai",
    file: EQUIPE,
    from: "  return reste < plein\n",
    to: "  return false\n",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS],
  },
  {
    name: "le délai compte depuis la fin de la construction du collègue",
    group: "délai",
    file: SUBAGENT,
    from: "setTimeout(() => minuterie.abort(delaiDepasse()), delai?.ms)",
    to: "setTimeout(() => undefined, delai?.ms)",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "une consultation arrêtée par son minuteur passe pour une autre erreur",
    group: "délai",
    file: SUBAGENT,
    from: "error instanceof TurnTimedOutError ||\n                minuterie?.signal.aborted",
    to: "error instanceof TurnTimedOutError",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un tour arrêté par son délai ne se reconnaît plus",
    group: "délai",
    file: RUN_TURN,
    from: "      await stopped;\n      throw new TurnTimedOutError(",
    to: "      await stopped;\n      throw new Error(",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "le collègue IA construit ne connaît pas son échéance",
    group: "délai",
    file: RUN_TURN,
    from: "      ...(depth ? { depth } : {}),\n      echeance,\n",
    to: "      ...(depth ? { depth } : {}),\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "le résolveur ne passe pas l'échéance à run_subagent",
    group: "délai",
    file: RESOLVER,
    from: "            context?.echeance,\n",
    to: "            undefined,\n",
    suites: [CONSULTATION_TESTS],
  },

  {
    name: "un tour de routine construit le chef sans son échéance",
    group: "délai",
    file: CABLAGE,
    from: "        ...(subagent ? { subagent } : {}),\n        ...(echeance ? { echeance } : {}),\n",
    to: "        ...(subagent ? { subagent } : {}),\n",
    suites: [CABLAGE_TESTS],
  },
  {
    name: "la coordination du tour ne passe pas l'échéance au sous-agent",
    group: "délai",
    file: CABLAGE,
    from: "          ...(depth ? { depth } : {}),\n          // L'échéance du tour sans navigateur qui demande.\n          ...(echeance ? { echeance } : {}),\n",
    to: "          ...(depth ? { depth } : {}),\n",
    suites: [CABLAGE_TESTS],
  },
  {
    name: "un relais construit le chef sans échéance",
    group: "délai",
    file: LIVRAISON,
    from: "            echeance: Date.now() + deadlineMs,\n",
    to: "",
    suites: [LIVRAISON_TESTS],
  },
  {
    name: "le câblage du relais perd l'échéance",
    group: "délai",
    file: RELAIS,
    from: "      initiator: handoffInitiator(fromBotId, initiator),\n      ...(echeance ? { echeance } : {}),\n",
    to: "      initiator: handoffInitiator(fromBotId, initiator),\n",
    suites: [CABLAGE_TESTS],
  },
  {
    name: "le runtime ne passe pas l'échéance d'un relais au résolveur",
    group: "délai",
    file: COPILOT,
    from: "        ...(input.echeance ? { echeance: input.echeance } : {}),\n",
    to: "",
    suites: [CABLAGE_TESTS],
  },

  // Ce qui revient au chef : l'enveloppe, les textes de la spec, le renvoi au bouton.
  {
    name: "la réponse du spécialiste arrive sans l'enveloppe",
    group: "retour",
    file: SUBAGENT,
    // Escouade (#1521) : l'appel s'étend sur plusieurs lignes depuis la ligne des sources lues.
    from: "              answer: enveloppe(\n                collegue\n",
    to: "              answer: (\n                collegue\n",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "la réponse consultée ne porte pas ce que le collègue a lu dans les données ouvertes (#1521)",
    group: "retour",
    file: SUBAGENT,
    from: "                      sourcesDuConsulte(messages()),\n",
    to: "                      [],\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "ce que le spécialiste a dit avant de s'arrêter arrive sans l'enveloppe",
    group: "retour",
    file: SUBAGENT,
    from: "{ said: enveloppe(said) }",
    to: "{ said }",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un arrêt avant validation dit au chef d'appeler l'outil lui-même",
    group: "retour",
    file: SUBAGENT,
    from: "            if (collegue) {\n              const textes = echecs.arretAvantValidation(",
    to: "            if (false) {\n              const textes = echecs.arretAvantValidation(",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "une consultation qui échoue est rendue comme un sous-agent",
    group: "retour",
    file: SUBAGENT,
    from: "if (collegue && (epuisee || !suspension)) {",
    to: "if (false) {",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un refus pour quota n'est pas reconnu",
    group: "retour",
    file: SUBAGENT,
    from: "                  : estUnRefusPourQuota(error)\n",
    to: "                  : false\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un 429 du fournisseur n'est pas un refus pour quota",
    group: "retour",
    file: EQUIPE,
    from: 'refusal?.kind === "rate_limit" ||',
    to: "false ||",
    suites: [EQUIPE_TESTS],
  },
  {
    name: "la phrase du serveur pour une limite n'est pas reconnue",
    group: "retour",
    file: EQUIPE,
    from: "link.message.includes(LIMITE) ||",
    to: "false ||",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS],
  },
  {
    name: "le message d'un autre échec arrive au chef hors de l'enveloppe",
    group: "retour",
    file: EQUIPE,
    from: `\${markUntrusted(raison.trim(), \`\${nom}'s error\`)}`,
    to: `\${raison.trim()}`,
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS],
  },
  {
    // Escouade (#760) : `horsDu` suit la règle commune (`de`, #557).
    name: "le nom du produit est élidé devant une consonne",
    group: "retour",
    file: EQUIPE,
    from: `return \`hors \${de(produit)}\`;`,
    to: `return \`hors d'\${produit}\`;`,
    suites: [EQUIPE_TESTS],
  },
  {
    name: "le résultat perd le collègue consulté",
    group: "retour",
    file: RESULTAT,
    from: "    ...consulted,\n",
    to: "",
    suites: [SHARED_SUBAGENT, CONSULTATION_TESTS],
  },
  {
    name: "le résultat perd le texte de la personne",
    group: "retour",
    file: RESULTAT,
    from: '...(typeof personne === "string" && personne.trim() ? { personne } : {}),',
    to: "",
    suites: [SHARED_SUBAGENT, CONSULTATION_TESTS],
  },
  {
    name: "la ligne de la personne ne se relit pas",
    group: "retour",
    file: PERSONNE,
    from: 'return typeof personne === "string" && personne.trim() ? personne : null;',
    to: "return null;",
    suites: [SHARED_CONSULTATION, CONSULTATION_TESTS, CARTE],
  },

  // La carte et le registre : ce que lit la personne.
  {
    name: "la carte montre la consigne au modèle au lieu du texte de la personne (refus)",
    group: "carte",
    file: ACTIVITE,
    from: "? (texteDeLaPersonne(refusal) ?? refusal)",
    to: "? refusal",
    suites: [CARTE],
  },
  {
    name: "la carte montre l'avertissement de l'enveloppe",
    group: "carte",
    file: AFFICHAGE,
    from: "const trimmed = withoutUntrustedEnvelope(asText(text)).trim();",
    to: "const trimmed = asText(text).trim();",
    suites: [CARTE],
  },
  {
    name: "la carte montre la consigne au modèle au lieu du texte de la personne (échec)",
    group: "carte",
    file: ACTIVITE,
    from: "? (result.personne ?? result.error)",
    to: "? result.error",
    suites: [CARTE],
  },
  {
    name: "la carte d'un arrêt dit que le collègue IA demandera dans la conversation",
    group: "carte",
    file: ETAPE,
    from: "{personne ??",
    to: "{undefined ??",
    suites: [CARTE],
  },
  {
    name: "la carte d'un arrêt ne montre pas les arguments enveloppés",
    group: "carte",
    file: ETAPE,
    from: 'if (typeof args !== "string") return args;',
    to: "return args;",
    suites: [CARTE],
  },
  {
    name: "le registre dit qu'une personne a lancé la consultation",
    group: "carte",
    file: CELLULES,
    from: '    case "consultation":\n      return t("Consulté par un collègue IA", "Consulted by a Bot");\n',
    to: "",
    suites: [REGISTRE],
  },
  {
    // Escouade (#945) : la couleur, la vue « Sans témoin » et la consigne lisent une seule liste.
    name: "le registre ne compte pas une consultation parmi les tours sans témoin",
    group: "carte",
    file: SANS_TEMOIN,
    from: '  "consultation",\n',
    to: "",
    suites: [REGISTRE, SANS_TEMOIN_ECRAN, SANS_TEMOIN_CONSIGNE],
  },
  // #127 : la carte d'une consultation, le message d'attente, et « Demander à ».
  {
    name: "un chef d'équipe qui se nomme lui-même passe pour consulter un collègue",
    group: "carte",
    file: ACTIVITE,
    from: "    return consultation && moi.has(consultation.id.toLowerCase())\n",
    to: "    return false\n",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "dans une conversation, le collègue à l'écran n'est pas reconnu quand il se nomme",
    group: "carte",
    file: ACTIVITE,
    from: "    ecran,\n  ].filter(",
    to: "  ].filter(",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "avec un agent configuré sous son identifiant, il n'est pas reconnu quand il se nomme",
    group: "carte",
    file: ACTIVITE,
    from: "    botOfAgent(chat?.agentId ? { agentId: chat.agentId } : undefined),\n",
    to: "",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation que le serveur a confirmée redevient une sous-tâche au nom du collègue à l'écran",
    group: "carte",
    file: ACTIVITE,
    from: "    if (moi.size === 0 || !step.subtask || step.subtask.result?.colleague)",
    to: "    if (moi.size === 0 || !step.subtask)",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "« Demander à » sur une consultation arrêtée écrit autre chose que l'outil",
    group: "carte",
    file: ETAPE,
    from: '        ? { etat, tache: task ?? "", outil: handedBack.tool }',
    to: '        ? { etat, tache: task ?? "", outil: handedBack.reason }',
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation que le tour a laissée a l'état d'une consultation rendue",
    group: "carte",
    file: ETAPE,
    from: '  if (step.pending) return "non-terminee";\n',
    to: "",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "le message d'attente ne nomme pas les spécialistes",
    group: "carte",
    file: ACTIVITE,
    from: "          running && consulting.length\n",
    to: "          false\n",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "un spécialiste au travail est nommé par son identifiant, pas par son nom",
    group: "carte",
    file: ACTIVITE,
    from: "    const nom = collegueDesigne(roster ?? [], consultation.id)?.name;",
    to: "    const nom = undefined;",
    suites: [CARTE_CONSULTATION],
  },
  // Escouade (#1459) : la tête d'une consultation nommée par le nom affiché, dès son départ.
  {
    name: "la ligne repliée ne reconnaît le collègue consulté que par son identifiant",
    group: "carte",
    file: ACTIVITE,
    from: "    const collegue = collegueDesigne(roster ?? [], consultation.id);",
    to: "    const collegue = roster?.find((bot) => bot.id === consultation.id);",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "la ligne repliée montre deux têtes pour « Rédaction » et redaction",
    group: "carte",
    file: ACTIVITE,
    from: "    const cle = (collegue?.id ?? consultation.id).toLowerCase();",
    to: "    const cle = consultation.id.toLowerCase();",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "la carte ne reconnaît le collègue consulté que par son identifiant",
    group: "carte",
    file: ETAPE,
    from: "  const liste_ = liste.data ? collegueDesigne(liste.data, id) : undefined;",
    to: "  const liste_ = liste.data?.find((bot) => bot.id === id);",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation refusée se dit consultée",
    group: "carte",
    file: ACTIVITE,
    from: "    consultations.filter((step) => !step.refused).map(nomDuConsulte),",
    to: "    consultations.map(nomDuConsulte),",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation se compte aussi comme une sous-tâche",
    group: "carte",
    file: ACTIVITE,
    from: '  const subtasks = of("subtask").length - consultations.length;',
    to: '  const subtasks = of("subtask").length;',
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation refusée a l'état d'une consultation rendue",
    group: "carte",
    file: ETAPE,
    from: '  if (step.refused) return "refusee";\n',
    to: "",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "une consultation arrêtée avant une lecture à valider a l'état d'une consultation rendue",
    group: "carte",
    file: ETAPE,
    from: '  if (result && "handedBack" in result) return "arretee";',
    to: '  if (false) return "arretee";',
    suites: [CARTE_CONSULTATION, CARTE],
  },
  {
    name: "une consultation en échec n'a pas de bouton",
    group: "carte",
    file: ETAPE,
    from: '        : etat === "en-echec"\n',
    to: "        : false\n",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "un collègue que la personne ne peut pas utiliser n'a ni bouton ni renvoi à un administrateur",
    group: "carte",
    file: ETAPE,
    from: "  if (accessible === false)\n",
    to: "  if (false)\n",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "un collègue hors de la liste de la personne n'est jamais lu à part",
    group: "carte",
    file: ETAPE,
    from: "    enabled: acces && !liste.isPending && !liste_,",
    to: "    enabled: false,",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "un collègue inaccessible passe pour une panne de lecture",
    group: "carte",
    file: REQUETES,
    from: "      if (response.status === 404) return null;\n",
    to: "",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "« Demander à » ne confie pas le texte à la nouvelle conversation",
    group: "carte",
    file: ETAPE,
    from: "        if (!autreOnglet)\n          confierLeTexte",
    to: "        if (false)\n          confierLeTexte",
    suites: [DEMONSTRATION],
  },
  {
    name: "« Demander à » met la tâche dans l'adresse",
    group: "carte",
    file: ETAPE,
    from: "      search={{ agent: profil.id }}",
    to: "      search={{ agent: profil.id, tache: demande.tache } as never}",
    suites: [DEMONSTRATION],
  },
  {
    name: "la nouvelle conversation ne reprend pas le texte confié",
    group: "carte",
    file: NOUVELLE,
    from: "        {...(confie ? { initialValue: confie } : {})}\n",
    to: "",
    suites: [DEMONSTRATION],
  },
  {
    name: "la conversation ne passe pas le texte à sa zone de saisie",
    group: "carte",
    file: VUE,
    from: "          {...(initialValue ? { initialValue } : {})}\n",
    to: "",
    suites: [DEMONSTRATION],
  },
  {
    name: "le texte confié ne s'oublie jamais",
    group: "carte",
    file: TEXTE_CONFIE,
    from: "  confies.delete(conversation);\n",
    to: "",
    suites: [DEMANDER_A, DEMONSTRATION],
  },
  {
    name: "la nouvelle conversation n'oublie pas le texte confié : Précédent puis Suivant le réécrivent",
    group: "carte",
    file: NOUVELLE,
    from: "  useEffect(() => oublierLeTexte(composition), [composition]);\n",
    to: "",
    suites: [DEMONSTRATION],
  },
  {
    name: "la tâche et la réponse ne sont pas coupées à 2 000 caractères",
    group: "carte",
    file: TEXTE_CONFIE,
    from: '  if (caracteres.length <= max) return caracteres.join("");',
    to: '  return caracteres.join("");',
    suites: [DEMANDER_A],
  },
  {
    name: "la coupe compte en unités UTF-16 et casse un emoji",
    group: "carte",
    file: TEXTE_CONFIE,
    from: "  const caracteres = Array.from(texte.trim());",
    to: '  const caracteres = texte.trim().split("");',
    suites: [DEMANDER_A],
  },
  {
    name: "l'enveloppe est comptée dans la réponse avant d'être retirée",
    group: "carte",
    file: TEXTE_CONFIE,
    from: "      const reponse = fini(coupe(withoutUntrustedEnvelope(demande.reponse)));",
    to: "      const reponse = fini(withoutUntrustedEnvelope(coupe(demande.reponse)));",
    suites: [DEMANDER_A],
  },
  // #150 : les suites de la consultation.
  {
    name: "le modèle lit « dans les 4 minutes » même quand l'échéance a raccourci le délai",
    group: "retour",
    file: EQUIPE,
    from: `    modele: \`\${nom} n'a pas répondu à temps. Réponds sans sa réponse et dis-le.\`,`,
    to: `    modele: \`\${nom} n'a pas répondu dans les \${minutes()} minutes. Réponds sans sa réponse et dis-le.\`,`,
    suites: [EQUIPE_TESTS],
  },
  {
    name: "un collègue sans collègue consultable lit une liste vide au lieu de la phrase de la spec",
    group: "équipe",
    file: EQUIPE,
    from: "      : [PERSONNE_N_EST_CONSULTABLE];",
    to: '      : ["Tu peux consulter ces collègues IA :"];',
    suites: [EQUIPE_TESTS, PROMPT_TESTS],
  },
  {
    name: "un refus hors d'une équipe vide dit « Ton équipe : aucun collègue. »",
    group: "équipe",
    file: EQUIPE,
    from: "    : PERSONNE_N_EST_CONSULTABLE;",
    to: '    : "Ton équipe : aucun collègue.";',
    suites: [EQUIPE_TESTS],
  },
  {
    name: "la demande retirée d'une consultation garde le texte anglais d'un sous-agent",
    group: "retour",
    file: SUBAGENT,
    from: "              ? echecs.demandeRetiree(collegue.name)\n",
    to: "              ? SUBAGENT_HANDED_BACK\n",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "le modèle d'un spécialiste consulté reçoit les outils d'état du runtime",
    group: "lecture seule",
    file: COPILOT,
    from: "        ...(isConsultationInitiator(initiator) ? { consultation: true } : {}),\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "la configuration d'une consultation ne filtre pas son modèle",
    group: "lecture seule",
    file: COPILOT,
    from: "    run.consultation && isSearchingModel(unwrapped)",
    to: "    false && isSearchingModel(unwrapped)",
    suites: [TOOL_SEARCH_TESTS, INTEGRATION],
  },
  {
    name: "le filtre du modèle laisse passer les outils d'état",
    group: "lecture seule",
    file: TOOL_SEARCH,
    from: "          tools: options.tools.filter((tool) => !names.has(tool.name)),\n",
    to: "          tools: options.tools,\n",
    suites: [TOOL_SEARCH_TESTS, INTEGRATION],
  },
  {
    name: "le filtre passe par-dessus la recherche d'outils, que le décompte ne reconnaît plus",
    group: "lecture seule",
    file: COPILOT,
    from: "      wrapped ??\n      sansEtat ??\n",
    to: "      sansEtat ??\n      wrapped ??\n",
    suites: [TOOL_SEARCH_TESTS],
  },
  {
    name: "le rejeu d'un appel d'application compte une consultation comme la personne",
    group: "lecture seule",
    file: CALL_POLICY,
    from: '    kind !== "handoff" &&\n    kind !== "consultation"\n',
    to: '    kind !== "handoff"\n',
    suites: [DRY_RUN_TESTS, ET_SI_TESTS],
  },
  {
    name: "le rejeu d'une action de l'ordinateur compte une consultation comme la personne",
    group: "lecture seule",
    file: DRY_RUN,
    from: '  if (kind !== "routine" && kind !== "handoff" && kind !== "consultation")',
    to: '  if (kind !== "routine" && kind !== "handoff")',
    suites: [DRY_RUN_TESTS],
  },
  {
    name: "« Et si » lit une consultation comme la personne",
    group: "lecture seule",
    file: ET_SI,
    from: '  "memory",\n  "consultation",\n] as const;',
    to: '  "memory",\n] as const;',
    suites: [ET_SI_TESTS],
  },
  {
    name: "« Et si » ne dit pas qu'il ne rejoue pas la lecture seule d'une consultation",
    group: "lecture seule",
    file: ET_SI_CHECK,
    from: '  return initiator?.kind === "consultation"\n',
    to: "  return false\n",
    suites: [ET_SI_TESTS],
  },
  {
    name: "le minuteur d'une consultation arrête le tour sans dire que c'est son délai",
    group: "délai",
    file: SUBAGENT,
    from: "minuterie.abort(delaiDepasse())",
    to: "minuterie.abort()",
    suites: [TELEMETRIE],
  },
  {
    name: "un tour arrêté pour son délai par son hôte est compté comme une annulation",
    group: "délai",
    file: RUN_TURN,
    from: '  return signal?.reason instanceof TurnTimedOutError ? "timeout" : "cancelled";',
    to: '  return "cancelled";',
    suites: [TELEMETRIE],
  },
  {
    name: "la carte ne lit pas le collègue que la conversation donne dès son premier rendu",
    group: "carte",
    file: ACTIVE_BOT,
    from: "  return surface ?? declared;",
    to: "  return declared;",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "la conversation ne donne pas son collègue à ses cartes",
    group: "carte",
    file: VUE,
    from: "        <BotOnScreen botId={botOnScreen}>",
    to: "        <BotOnScreen botId={undefined}>",
    suites: [CARTE_CONSULTATION],
  },
  {
    name: "la conversation de l'app ne donne pas son collègue à la conversation qu'elle dessine",
    group: "carte",
    file: CONVERSATION_APP,
    from: "            botOnScreen={runtimeAgentId}\n",
    to: "",
    suites: [CARTE_CONVERSATION],
  },
  {
    name: "« Et si » ne dit pas, pour l'ordinateur, qu'il ne rejoue pas la lecture seule d'une consultation",
    group: "lecture seule",
    file: ET_SI_CHECK,
    from: "    ...consultationNotChecked(context.initiator),\n",
    to: "",
    suites: [ET_SI_TESTS],
  },
  // Spec 16 (#563) : « Demander à » nomme le collègue IA qui a consulté (question 13).
  {
    name: "« Demander à » ne nomme pas le collègue IA qui a consulté",
    group: "carte",
    file: TEXTE_CONFIE,
    from: "  const nom = consultant?.trim();",
    to: "  const nom = undefined as string | undefined;",
    suites: [DEMANDER_A],
  },
  {
    name: "la carte ne passe pas à « Demander à » le collègue IA dont le message la porte",
    group: "carte",
    file: ETAPE,
    from: "texteDemanderA(demande, consultant)",
    to: "texteDemanderA(demande)",
    suites: [CARTE_CONSULTATION],
  },
  // Revue de la PR 600 : le seul endroit où le nom du collègue entre en production.
  {
    name: "la conversation ne donne pas à ses cartes le nom de son collègue IA",
    group: "carte",
    file: CONVERSATION_APP,
    from: "<NomDuConsultantContext.Provider value={botProfile?.name}>",
    to: "<NomDuConsultantContext.Provider value={undefined}>",
    suites: [CARTE_CONVERSATION],
  },
  // Escouade (#152) : ce que lisent le spécialiste et le collègue qui consulte.
  {
    name: "le spécialiste consulté lit le cadrage d'un sous-agent",
    group: "lancement",
    file: SUBAGENT,
    from: "content: collegue\n                      ? messageDeConsultation({",
    to: "content: false\n                      ? messageDeConsultation({",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "le spécialiste consulté n'hérite plus du contenu tiers",
    group: "lancement",
    file: EQUIPE,
    from: "    ...(message.herite ? [OUTSIDE_CONTENT_INHERITED] : []),",
    to: "",
    suites: [EQUIPE_TESTS, CONSULTATION_TESTS],
  },
  {
    name: "le collègue qui consulte garde la description du sous-agent",
    group: "lancement",
    file: COPILOT,
    from: "[...offered, ...avecLaDescriptionPourConsulter(passing, equipe)]",
    to: "[...offered, ...passing]",
    suites: [INTEGRATION],
  },
  {
    name: "un collègue qui ne consulte personne reçoit la description pour consulter",
    group: "lancement",
    file: EQUIPE,
    from: "  if (equipe === null) return [...tools];\n",
    to: "",
    suites: [EQUIPE_TESTS],
  },
  // Escouade (#152) : la ligne du registre de chaque consultation lancée (spec 01, §5).
  {
    name: "une consultation rendue n'écrit rien au registre",
    group: "registre",
    file: SUBAGENT,
    from: "            await inscrire();\n",
    to: "",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "une consultation arrêtée avec le tour qui consulte n'écrit rien au registre",
    group: "registre",
    file: SUBAGENT,
    from: 'await inscrire({ reason: "stopped" });',
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un échec au registre dit toujours « error »",
    group: "registre",
    file: SUBAGENT,
    from: "await inscrire({ reason: raison });",
    to: 'await inscrire({ reason: "error" });',
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "une consultation arrêtée avant une lecture à valider ne dit pas l'outil au registre",
    group: "registre",
    file: SUBAGENT,
    from: 'await inscrire({ reason: "approval_needed", tool });',
    to: 'await inscrire({ reason: "approval_needed" });',
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la ligne du registre garde la tâche",
    group: "registre",
    file: SUBAGENT,
    from: "                  from: parent.botId,\n",
    to: "                  from: parent.botId,\n                  task: parsed.data.task,\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    /*
     * Escouade (#854) : écrite pendant la demande, la ligne reçoit la chaîne du registre lui-même
     * (`dansLaChaine`). La suite d'intégration voit ce mutant parce qu'un de ses tests fait écrire
     * la ligne pendant une autre demande, où seule la ligne garde la chaîne de la sienne.
     * Tué en intégration avec bun 1.4.3, la version que la CI épingle (#980) : ce test compte sur
     * `AsyncLocalStorage.snapshot()`.
     */
    name: "la ligne du registre perd la chaîne",
    group: "registre",
    file: SUBAGENT,
    from: "                  ...(chaine ? { chaine } : {}),\n                },",
    to: "                },",
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un registre qui n'écrit pas fait échouer la consultation",
    group: "registre",
    file: SUBAGENT,
    from: "            } catch (failure) {\n              console.error(",
    to: "            } catch (failure) {\n              throw failure;\n              console.error(",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "une consultation qui échoue passe pour rendue au registre",
    group: "registre",
    file: SUBAGENT,
    from: 'eventType: echec\n                  ? "agent.consultation_failed"\n                  : "agent.consulted",',
    to: 'eventType: "agent.consulted",',
    suites: [CONSULTATION_TESTS],
  },
  // Escouade (#711) : le filtre « Lancé par » du registre propose la consultation.
  {
    name: "le menu Lancé par ne propose pas la consultation",
    group: "filtre",
    file: FILTRES,
    from: '    {\n      kind: "consultation",\n      label: t(\n        "Une consultation entre collègues IA",\n        "A consultation between Bots",\n      ),\n    },\n',
    to: "",
    suites: [FILTRE_ECRAN],
  },
  {
    name: "la consultation prend le libellé du relais",
    group: "filtre",
    file: FILTRES,
    from: '        "Une consultation entre collègues IA",\n        "A consultation between Bots",\n',
    to: '        "Un autre collègue IA",\n        "Another Bot",\n',
    suites: [FILTRE_ECRAN],
  },
  {
    name: "le menu envoie un autre code que celui que le registre enregistre",
    group: "filtre",
    file: FILTRES,
    from: '      kind: "consultation",\n',
    to: '      kind: "consulted",\n',
    suites: [FILTRE_ECRAN],
  },
  {
    name: "la puce Lancé par affiche le code enregistré",
    group: "filtre",
    file: FILTRES,
    from: "some((filters.initiatorKind ?? []).map(startedByWords))",
    to: "some(filters.initiatorKind ?? [])",
    suites: [FILTRE_ECRAN],
  },
  {
    name: "le registre n'enregistre plus la consultation parmi ses origines",
    group: "filtre",
    file: REGISTRE_SERVEUR,
    from: "  // Escouade (#82) : le tour d'un spécialiste consulté par son chef d'équipe.\n  \"consultation\",\n",
    to: "",
    suites: [FILTRE_SERVEUR],
  },
  {
    name: "le modèle ne sait pas ce que la consultation désigne",
    group: "filtre",
    file: QUESTION_AU_REGISTRE,
    from: '  consultation: "a consulting Bot asking a colleague, who only reads",\n',
    to: "",
    suites: [FILTRE_SERVEUR],
  },
  {
    name: "la relecture d'une question au registre dit la consultation par son code",
    group: "filtre",
    file: QUESTION_AU_REGISTRE,
    from: '  // Escouade (#82)\n  consultation: "a consulting Bot",\n',
    to: "",
    suites: [FILTRE_SERVEUR],
  },
  {
    name: "le lecteur du registre ignore le filtre Lancé par",
    group: "filtre",
    file: REGISTRE_SERVEUR,
    from: "        matchesRequested(\n          auditEvents.initiatorKind,\n          requestedValues(query.initiatorKind),\n        ),\n",
    to: "",
    suites: [FILTRE_INTEGRATION],
  },
  {
    name: "une liste filtrée par origine garde le texte confié sur une instance à services",
    group: "filtre",
    file: REGISTRE_SERVEUR,
    from: "          { servicesEnabled: options.servicesEnabled === true },\n",
    to: "          {\n            servicesEnabled:\n              options.servicesEnabled === true && !query.initiatorKind,\n          },\n",
    suites: [FILTRE_INTEGRATION],
  },
  {
    name: "une liste filtrée par origine échappe au lecteur des partages privés",
    group: "filtre",
    file: REGISTRE_SERVEUR,
    from: "        events: await withoutPrivateShareText(\n",
    to: "        events: await (query.initiatorKind\n          ? async (_base: unknown, lignes: AuditEvent[]) => lignes\n          : withoutPrivateShareText)(\n",
    suites: [FILTRE_INTEGRATION],
  },
  {
    name: "l'export du registre ne demande pas l'origine que la liste demande",
    group: "filtre",
    file: PAGE_DU_REGISTRE,
    from: "href={auditExportUrl(search)}",
    to: 'href={auditExportUrl("")}',
    suites: [FILTRE_ECRAN],
  },
  // Escouade (#854) : suites de la PR 850. Ajoutés en fin de liste, sans renuméroter les autres.
  {
    name: "la ligne du registre attend le retrait des demandes en cours",
    group: "registre",
    file: SUBAGENT,
    from:
      '            await inscrire({ reason: "approval_needed", tool });\n' +
      "            await retirer(error);\n",
    to:
      "            await retirer(error);\n" +
      '            await inscrire({ reason: "approval_needed", tool });\n',
    suites: [CONSULTATION_TESTS, INTEGRATION],
  },
  {
    name: "un sous-agent passe par la ligne du registre d'une consultation",
    group: "registre",
    file: SUBAGENT,
    from: "if (!collegue || !registre) return;",
    to: "if (!registre) return;",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "une demande de consultation peut s'ouvrir après son retrait",
    group: "retour",
    file: "server/src/approvals/service.ts",
    from: "const retrait = retraitDeConsultation(action);",
    to: "const retrait = undefined;",
    suites: [INTEGRATION],
  },
  // Escouade (#1584) : la carte de connexion du collègue consulté. En fin de liste, sans renuméroter.
  {
    name: "la consultation ne rend pas les applications à connecter du collègue consulté",
    group: "connexion",
    file: SUBAGENT,
    from: "              ...(aConnecter.length ? { aConnecter } : {}),\n",
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "show_app_access qui dit l'application prête compte comme une application à connecter",
    group: "connexion",
    file: SUBAGENT,
    from: 'if (!carte || (carte.reason === "access" && carte.blocked !== true))',
    to: "if (!carte)",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "le résultat ordinaire d'un outil qui ressemble à une carte compte",
    group: "connexion",
    file: SUBAGENT,
    from: "      : outils.get(message.toolCallId) === SHOW_APP_ACCESS_TOOL\n",
    to: "      : true\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la carte relevée garde le collègue que nomme le refus",
    group: "connexion",
    file: SUBAGENT,
    from: "parApplication.set(carte.serverId, { ...carte, agentId: collegue });",
    to: "parApplication.set(carte.serverId, carte);",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "l'écran relit la carte au nom que dit l'entrée",
    group: "connexion",
    file: RESULTAT,
    from: "        agentId: collegue,\n",
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "la conversation ne dessine pas la carte de connexion d'une consultation",
    group: "connexion",
    file: ACTIVITE,
    from: "{consulte ? <ConnexionsDesConsultations steps={steps} /> : null}",
    to: "{null}",
    suites: [CARTE_CONSULTATION],
  },
  // Escouade (#1757) : le tour consulté, et le sous-agent, gardent le fuseau de la personne.
  {
    name: "le tour consulté perd le fuseau de la personne",
    group: "fuseau",
    file: SUBAGENT,
    from: "          const fuseau = runTimeZone(parentContext?.forwardedProps);\n",
    to: "          const fuseau: string | undefined = undefined;\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "le fuseau passe au tour consulté sans être vérifié",
    group: "fuseau",
    file: SUBAGENT,
    from: "          const fuseau = runTimeZone(parentContext?.forwardedProps);\n",
    to: "          const fuseau = (parentContext?.forwardedProps as Record<string, string> | undefined)?.[PERSON_TIME_ZONE_PROP];\n",
    suites: [CONSULTATION_TESTS],
  },
  // Escouade (#980) : un retrait qui lève. En fin de liste, sans renuméroter.
  {
    name: "un retrait qui lève empêche l'autre",
    group: "retour",
    file: SUBAGENT,
    from: "                echoues.push(failure);\n",
    to: "                throw failure;\n",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un retrait qui lève ne laisse aucune trace au journal",
    group: "retour",
    file: SUBAGENT,
    from: '                    type: "subagent-withdraw-failed",\n',
    to: "",
    suites: [CONSULTATION_TESTS],
  },
  {
    name: "un retrait qui lève passe pour fait",
    group: "retour",
    file: SUBAGENT,
    from: "            if (echoues.length > 0) throw echoues[0];\n",
    to: "",
    suites: [CONSULTATION_TESTS],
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
