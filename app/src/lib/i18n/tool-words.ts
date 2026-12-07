// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  appToolName as appNameIn,
  approvalPhrase as approvalPhraseIn,
  approvalWords as approvalWordsIn,
  ownToolAttempt as attemptIn,
  ownToolLabel as labelIn,
  readToolName as nameIn,
  type ToolName,
} from "@openbot/shared/tool-name";
import { locale } from "./index";

/**
 * Escouade (#24) : les étapes d'un collègue IA (« A ouvert la page », « Enregistrer un fichier »),
 * dans la langue de l'interface. `shared/tool-name.ts` les dit en anglais par défaut, pour le
 * serveur ; l'interface passe toujours par ici, et jamais directement par `shared`, ce que vérifie
 * `app/tests/interface-en-francais-imports.test.ts`.
 */

/** Une étape nommée comme la personne la nommerait. Voir `readToolName` dans `shared/tool-name.ts`. */
export function readToolName(name: string, running = false): ToolName {
  return nameIn(name, running, locale());
}

/**
 * L'outil d'une application, nommé comme la personne le nommerait. Escouade (#115) : les recherches
 * (« Rechercher sur le web ») sont dites dans la langue de l'interface. Voir `appToolName` dans
 * `shared/tool-name.ts`.
 */
export function appToolName(server: string, tool: string): ToolName {
  return appNameIn(server, tool, locale());
}

/** Une étape propre d'un collègue IA, ou null pour tout autre nom. */
export function ownToolLabel(name: string, running = false): string | null {
  return labelIn(name, running, locale());
}

/** Ce qu'une étape bloquée a tenté (« Enregistrer un fichier »), ou null. */
export function ownToolAttempt(name: string): string | null {
  return attemptIn(name, locale());
}

/** Ce qu'une validation attend, en un mot comme en plusieurs : voir `approvalWords` et `approvalPhrase`. */
type ApprovalAction = Parameters<typeof approvalWordsIn>[0];

/**
 * Escouade (#255) : ce qu'une validation demande de faire, et où, dans la langue de l'interface : le
 * titre de sa carte, sa ligne dans « Vous attendent » et dans ce que la personne a autorisé pour la
 * conversation. « Enregistrer un fichier todo.txt dans share », « Send email sur Gmail » : le nom de
 * l'action d'une application reste celui que l'application lui donne (spec 11, non-objectifs). Voir
 * `approvalPhrase` dans `shared/tool-name.ts`.
 */
export function approvalPhrase(action: ApprovalAction): string {
  return approvalPhraseIn(action, locale());
}

/** L'action et l'endroit à part, pour une ligne qui les montre séparément. Voir `approvalWords`. */
export function approvalWords(action: ApprovalAction): {
  action: string;
  place: string;
} {
  return approvalWordsIn(action, locale());
}
