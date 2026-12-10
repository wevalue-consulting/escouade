// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/client";

/**
 * Escouade (#507, spec 15 §4) : la restauration du résumé porté au sujet, installée au démarrage.
 *
 * À part du service (`resume-sujet.ts`) pour que la règle des validations, la route du poste et les
 * exécutions la lisent sans tirer avec elle la base, le modèle et la consommation.
 */

/**
 * L'historique d'une exécution du fil `threadId`, avec le message du résumé dans sa version gardée :
 * remplacé, ou remis en tête s'il manque. Avec `ownerId`, seulement si le fil est celui de cette
 * personne.
 */
export type GardeDuResume = (
  messages: Message[],
  threadId: string,
  ownerId?: string,
) => Promise<Message[]>;

let installee: GardeDuResume | undefined;

/**
 * Au démarrage du serveur (`index.ts`), comme `installerLecteurDeReprise` : chaque exécution d'un
 * collègue IA intégré (`copilot.ts`), la navigation du poste (`computer/routes.ts`) et l'action que le
 * navigateur soumet (`approvals/service.ts`) la lisent ici. Sans elle (un test, un script), rien n'est
 * remis.
 */
export function installerLeResumeGarde(garde: GardeDuResume | undefined) {
  installee = garde;
}

/** L'historique avec le résumé gardé, ou tel quel quand rien n'est installé. */
export async function avecLeResumeGarde(
  messages: Message[],
  threadId: string,
  ownerId?: string,
): Promise<Message[]> {
  const garde = installee;
  return garde ? garde(messages, threadId, ownerId) : messages;
}

/**
 * La conversation qu'un navigateur joint (une navigation, une action de l'ordinateur), avec le résumé
 * de son fil dans sa version gardée, si ce fil est celui de cette personne. Une conversation qui n'a
 * pas la forme attendue est rendue telle quelle : la règle la refuse plus loin.
 */
export async function conversationAvecLeResumeGarde(
  conversation: unknown,
  actorId: string,
): Promise<unknown> {
  if (!installee || !conversation || typeof conversation !== "object")
    return conversation;
  const { threadId, messages } = conversation as {
    threadId?: unknown;
    messages?: unknown;
  };
  if (typeof threadId !== "string" || !threadId || !Array.isArray(messages))
    return conversation;
  return {
    ...conversation,
    messages: await avecLeResumeGarde(messages as Message[], threadId, actorId),
  };
}
