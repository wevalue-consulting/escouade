// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#83) : l'identifiant de chaîne, qui relie dans le registre tout ce qu'une demande de
 * l'agent a déclenché (consultations, relais, actions, validations).
 *
 * Il voyage dans les `forwardedProps` d'une exécution, sous {@link CHAINE_PROP}. Seul le serveur
 * l'y écrit : la porte d'admission retire celui qu'un navigateur enverrait avant de poser le sien
 * (`server/src/admin/gate.ts`), et un tour sans navigateur le reçoit de sa porte d'admission
 * (`server/src/agents/turn-admission.ts`).
 *
 * Le navigateur peut seulement dire, sous {@link REPRISE_PROP}, quelle demande de validation sa
 * relance reprend. Le serveur lit alors la chaîne gardée avec cette demande, après avoir vérifié
 * qu'elle est à la même personne et dans la même conversation.
 */

/** La clé des `forwardedProps` où le serveur pose la chaîne d'une exécution. */
export const CHAINE_PROP = "escouadeChaine";

/**
 * La clé des `forwardedProps` où le navigateur nomme la demande de validation qu'il reprend : l'id
 * d'une demande (`approval_requests.id`) ou l'id de l'appel d'une carte qu'il a répondue.
 */
export const REPRISE_PROP = "escouadeReprise";

/**
 * Escouade (#154, #202) : la clé des `forwardedProps` où l'outil `run_subagent` pose, au lancement,
 * le lien du run d'un sous-agent ou d'une consultation vers son fil parent : `{ parent, appel }`.
 * Seul le serveur l'écrit : la porte retire celle qu'un navigateur enverrait, comme la chaîne
 * (`sansChaine`, `server/src/agents/chaine.ts`). La purge des sous-fils la lit
 * (`server/src/channels/subthreads.ts`), par un index (`server/src/db/schema/threads.ts`).
 */
export const SOUS_FIL_PROP = "escouadeSousFil";

/** Une chaîne bien formée : un UUID, rien d'autre. */
const FORME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function estUneChaine(valeur: unknown): valeur is string {
  return typeof valeur === "string" && FORME.test(valeur);
}

/** La chaîne que portent ces `forwardedProps`, si elle est bien formée. */
export function chaineDesProps(props: unknown): string | undefined {
  if (!props || typeof props !== "object" || Array.isArray(props))
    return undefined;
  const valeur = (props as Record<string, unknown>)[CHAINE_PROP];
  return estUneChaine(valeur) ? valeur : undefined;
}

/** Ces `forwardedProps` avec cette chaîne, et sans demande de reprise. */
export function propsAvecChaine(
  props: unknown,
  chaine: string,
): Record<string, unknown> {
  const {
    [CHAINE_PROP]: _ancienne,
    [REPRISE_PROP]: _reprise,
    ...reste
  } = props && typeof props === "object" && !Array.isArray(props)
    ? (props as Record<string, unknown>)
    : {};
  return { ...reste, [CHAINE_PROP]: chaine };
}

/**
 * Escouade (#155) : les en-têtes par lesquels le navigateur nomme le run en cours quand il envoie
 * une action d'ordinateur tout droit au poste (`/api/computers/:botId/*`). Le serveur lit alors la
 * chaîne qu'il a gardée pour ce run, cette personne et cette conversation. Le navigateur ne donne
 * jamais la chaîne elle-même. Valeurs encodées par `encodeURIComponent`.
 */
export const RUN_HEADER = "x-escouade-run";
export const CONVERSATION_HEADER = "x-escouade-conversation";
