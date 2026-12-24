// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la question d'un collègue IA appelé en relais (#698, relevé en suivant #628) : la
 * question que pose le collègue appelé rejoint la conversation du collègue qui lui a passé le relais,
 * dans un groupe comme dans une conversation à un collègue, pour la personne qui a lancé le tour ; sa
 * réponse suit les droits du moment (service du groupe, appartenance au groupe) ; et sans relais
 * signé, avec un bail expiré ou un relais signé pour un autre fil, rien n'est posé.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-question-relais.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-question-relais.ts 1 3   # seulement ces numéros
 *
 * Le mutant 8 est le défaut de #698 : la route de la question ne reçoit plus le bail du relais, et
 * la question du collègue appelé est refusée (« That question could not reach its source
 * conversation. »). L'essai à deux collègues distincts le tue.
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * Escouade (#942) : à plusieurs personnes, la question attend l'accord du partage privé. Les sept
 * premiers mutants tiennent sa remise par cet accord, une fois le relais fini, et ses refus.
 *
 * Sur le modèle de `mutants-registre-services.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const ESSAI = "server/tests/group-ask-person.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([ESSAI]);

const ESCALATION = "server/src/agents/escalation.ts";
const BRANCHEMENT = "server/src/agents/coordination-wiring.ts";
const AUTORISATION = "server/src/agents/handoff-tool.ts";
const GROUPE = "server/src/channels/group.ts";
const SOURCES = "server/src/channels/run-source.ts";
const EXECUTION = "server/src/approvals/execute.ts";
const PARTAGE = "server/src/proactive/private-share.ts";
const REPONSE = "server/src/approvals/questions.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "destination" | "autorisation" | "réponse";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Escouade (#942) : à plusieurs personnes, l'accord du partage privé pose la question.
  {
    name: "l'accord du partage cherche la conversation sans le relais signé : la question n'arrive pas",
    group: "destination",
    file: EXECUTION,
    from: "      threadId: relais?.threadId ?? action.threadId,",
    to: "      threadId: action.threadId,",
    suites: [ESSAI],
  },
  {
    name: "l'accord demande au collègue appelé de renvoyer, alors que son relais est fini",
    group: "destination",
    file: EXECUTION,
    from: "      if (relais && deps.poserApresAccord) {",
    to: "      if (false && relais && deps.poserApresAccord) {",
    suites: [ESSAI],
  },
  {
    name: "le relais signé d'un autre collègue IA vaut pour celui-ci",
    group: "autorisation",
    file: EXECUTION,
    from: "      lu && lu.actorId === action.actorId && lu.botId === action.botId",
    to: "      lu",
    suites: [ESSAI],
  },
  {
    name: "un relais fini pose une question sans accord en cours d'exécution",
    group: "autorisation",
    file: AUTORISATION,
    from: "        !accord ||\n        !input.run.handoff ||",
    to: "        !input.run.handoff ||",
    suites: [ESSAI],
  },
  {
    name: "la question part dans un groupe que la personne ne peut plus que lire",
    group: "autorisation",
    file: AUTORISATION,
    from: "  return !(await authority.lectureSeule(run.threadId, run.actorId));",
    to: "  return true;",
    suites: [ESSAI],
  },
  {
    name: "la question part au nom d'un collègue IA que la personne n'a plus",
    group: "autorisation",
    file: AUTORISATION,
    from: "  if (!run.handoff || !run.threadId || !(await authority.canUseBot(run)))\n    return false;",
    to: "  if (!run.handoff || !run.threadId) return false;",
    suites: [ESSAI],
  },
  {
    name: "l'accord en cours d'exécution ne fait pas partir la question",
    group: "autorisation",
    file: PARTAGE,
    from: "      if (input.accordExecute === record.id) return claimedBy(record);",
    to: "",
    suites: [ESSAI],
  },
  // La destination : la question du collègue appelé trouve la conversation du relais.
  {
    name: "l'outil des questions ne passe plus le bail du relais à la route : la question est refusée",
    group: "destination",
    file: ESCALATION,
    from: "          ...(from.handoff ? { handoff: from.handoff } : {}),\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "la route cherche la conversation sans le bail du relais",
    group: "destination",
    file: BRANCHEMENT,
    from: "        ...saved,\n        ...(handoff ? { handoff } : {}),\n      });\n",
    to: "        ...saved,\n      });\n",
    suites: [ESSAI],
  },
  {
    name: "la question enregistrée garde le bail du relais",
    group: "destination",
    file: BRANCHEMENT,
    from: "          ...saved,\n          ...(config.services?.length && sourceThreadId\n",
    to: "          ...saved,\n          ...(handoff ? { handoff } : {}),\n          ...(config.services?.length && sourceThreadId\n",
    suites: [ESSAI],
  },
  {
    name: "dans une conversation à un collègue, un relais ne trouve plus la conversation",
    group: "destination",
    file: SOURCES,
    from: "      (run.handoff ? (sources[0] ?? null) : null)\n",
    to: "      null\n",
    suites: [ESSAI],
  },
  // L'autorisation : sans relais signé et en cours pour ce fil, rien n'est posé.
  {
    name: "le fil de groupe d'un collègue s'ouvre à tout collègue, relais ou non",
    group: "autorisation",
    file: GROUPE,
    from: "  return row.botId === run.botId || run.handoff ? row : null;\n",
    to: "  return row;\n",
    suites: [ESSAI],
  },
  {
    name: "un relais au bail expiré coordonne encore",
    group: "autorisation",
    file: AUTORISATION,
    from: `        sql\`\${workItems.leaseUntil} > now()\`,\n`,
    to: "",
    suites: [ESSAI],
  },
  {
    name: "un relais signé pour un autre fil que celui de la file est accepté",
    group: "autorisation",
    file: AUTORISATION,
    from: "    work.threadId === run.threadId &&\n",
    to: "",
    suites: [ESSAI],
  },
  // La réponse : elle va au groupe, et suit les droits du moment.
  {
    name: "la réponse à une question de groupe ne va plus au groupe",
    group: "réponse",
    file: REPONSE,
    from: "        if (group) {\n",
    to: "        if (false) {\n",
    suites: [ESSAI],
  },
  {
    name: "la réponse ne relit plus la conversation de la question avant d'être prise",
    group: "réponse",
    file: REPONSE,
    from: "      await authorise(parsed.data);\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "la réponse entre dans le groupe sans relire son service",
    group: "réponse",
    file: REPONSE,
    from: "            declaredServices,\n          ).catch((error) => {\n",
    to: "            [],\n          ).catch((error) => {\n",
    suites: [ESSAI],
  },
  {
    name: "le tour du groupe qui reprend la réponse ne porte plus le fil du groupe",
    group: "réponse",
    file: GROUPE,
    from: "  const runTurn = runInSourceThread(deps.runTurn);\n",
    to: "  const runTurn = deps.runTurn;\n",
    suites: [ESSAI],
  },
  {
    name: "répondue dans la conversation, la question d'un relais n'y continue plus",
    group: "réponse",
    file: REPONSE,
    from: '  (question.initiator === undefined || question.initiator.kind === "person");\n',
    to: "  question.initiator === undefined;\n",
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
