// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  appToolName as appNameIn,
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
