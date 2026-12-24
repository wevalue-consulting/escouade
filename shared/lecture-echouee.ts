// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { LOAD_SKILL } from "./methodes";

/**
 * Escouade (#2037) : les réponses par lesquelles un outil propre dit au collègue IA que sa lecture n'a
 * pas eu lieu. Ici, et non dans le serveur, pour que celui qui les écrit et l'interface qui les
 * reconnaît lisent le même texte : l'étape disait « A lu un fichier joint » d'un fichier jamais lu.
 */

/** `server/src/channels/texte-joint.ts`. */
export const TEXTE_JOINT_NON_LU = "The attached file was not read:";
/** `server/src/channels/classeur-joint.ts`. */
export const CLASSEUR_JOINT_NON_LU = "The attached spreadsheet was not read:";
/** `server/src/host-access/tools.ts` : une action dans un dossier partagé, écriture comprise. */
export const DOSSIER_NON_ABOUTI = "That host operation could not be completed:";
/** `server/src/agents/methodes.ts` : la compétence demandée n'est pas parmi celles du collègue IA. */
export const COMPETENCE_ABSENTE = "Aucune compétence « ";
/** `app/src/lib/copilot/skill-tools.tsx`. */
export const COMPETENCE_INCONNUE = "There is no skill called ";
/** `app/src/lib/agents/answers.ts`. */
export const COLLEGUE_INCONNU = "There is no coworker called ";

/** Ce qui n'a pas marché : une pièce jointe, une chose qui n'existe pas, ou l'étape elle-même. */
export type LectureEchouee = "piece-jointe" | "introuvable" | "etape";

const REPONSES: Readonly<Record<string, readonly [string, LectureEchouee]>> = {
  read_attached_text: [TEXTE_JOINT_NON_LU, "piece-jointe"],
  read_attached_spreadsheet: [CLASSEUR_JOINT_NON_LU, "piece-jointe"],
  [LOAD_SKILL]: [COMPETENCE_ABSENTE, "introuvable"],
  read_skill: [COMPETENCE_INCONNUE, "introuvable"],
  read_bot: [COLLEGUE_INCONNU, "introuvable"],
};

/**
 * Les lectures dont une exception arrive au fil en `Error: …` (le runtime ou CopilotKit l'écrivent).
 * Une liste, et non tout outil : la réponse d'une commande ou d'un agent externe peut commencer ainsi
 * sans que l'étape ait échoué.
 */
const LECTURES: ReadonlySet<string> = new Set([
  ...Object.keys(REPONSES),
  "list_skills",
  "list_skill_tools",
  "list_bots",
  "list_bot_skills",
  "recall_personal_memory",
  "list_follow_ups",
  "list_goals",
  // Son ancien nom, dans les conversations d'alors.
  "list_responsibilities",
]);

/**
 * L'échec que dit cette réponse de cet outil, ou undefined. Le nom de l'outil compte : le contenu d'un
 * autre peut citer l'une de ces phrases.
 */
export function lectureEchouee(
  name: string,
  answer: string,
): LectureEchouee | undefined {
  const reponse = Object.hasOwn(REPONSES, name) ? REPONSES[name] : undefined;
  if (reponse && answer.startsWith(reponse[0])) return reponse[1];
  if (name.startsWith("host_") && answer.startsWith(DOSSIER_NON_ABOUTI))
    return "etape";
  return LECTURES.has(name) && answer.startsWith("Error: ")
    ? "etape"
    : undefined;
}
