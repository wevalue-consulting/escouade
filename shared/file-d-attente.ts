// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#427, spec 14 §1) : la file des messages qu'une personne écrit à son collègue IA pendant
 * qu'il travaille, gardée sur le serveur.
 *
 * Ce module ne tient que ce que le serveur et l'application doivent lire de la même façon : les
 * limites (question 8 de la spec), les états d'un message, sa forme sur le fil, et la règle de
 * l'ordre. La table est `queued_messages` (`server/src/db/schema/file-d-attente.ts`), la route
 * `server/src/channels/file-d-attente.ts`.
 */

/**
 * Au plus dix messages en attente par fil (question 8). Chaque message remis est renvoyé au modèle
 * à chaque pas qui suit sa remise (#428) : la limite borne ce que le prompt peut grossir.
 */
export const MAX_QUEUED_PER_THREAD = 10;

/**
 * La longueur d'un message ordinaire, en caractères : celle d'un message de conversation de groupe
 * (`server/src/channels/group.ts`) et d'un message reçu par la messagerie
 * (`server/src/delivery/routes.ts`).
 */
export const MAX_QUEUED_TEXT = 16_000;

/**
 * L'état d'un message de la file.
 *
 * - `pending` : en attente. Seul état où **Retirer** le retire.
 * - `read` : lu, remis au collègue IA entre deux pas (#428). Aucun code ne le pose encore.
 * - `sent` : pris pour le tour qui suit la fin du tour en cours, par l'onglet ou par le serveur.
 *
 * Retirer efface la ligne : il n'y a pas d'état « retiré » gardé. La ligne d'un message envoyé
 * s'efface aussi quand son texte est dans l'historique.
 */
export const QUEUED_STATES = ["pending", "read", "sent"] as const;
export type QueuedState = (typeof QUEUED_STATES)[number];

/** Une pièce jointe d'un message en attente, telle que l'application la dessine et l'envoie. */
export type QueuedAttachmentWire = {
  id: string;
  name: string;
  /** Le type que le serveur a lu dans les octets, jamais celui que le navigateur a annoncé. */
  mimeType: string;
  sizeBytes: number;
};

/** Un message de la file, sur le fil. */
export type QueuedMessageWire = {
  id: string;
  text: string;
  /** Les compétences choisies avec `/`, par leur commande. */
  commandIds: string[];
  attachments: QueuedAttachmentWire[];
  state: QueuedState;
  /** ISO-8601. */
  createdAt: string;
};

/** Ce que rend la lecture de la file d'une conversation. */
export type QueueWire = {
  messages: QueuedMessageWire[];
  /**
   * Le serveur sait qu'un tour tourne dans ce fil : un tour qu'il fait tourner, ou celui d'un onglet
   * qui le lui a dit, entre deux exécutions comprises. L'application y met un message en attente
   * plutôt que de l'envoyer.
   */
  working: boolean;
};

/** Ce que rend la prise des messages en attente : le message du tour qui les porte, et eux. */
export type ClaimWire = {
  /** L'identifiant du message de la personne qui les porte dans l'historique. */
  messageId: string;
  messages: QueuedMessageWire[];
};

/**
 * Les messages d'une prise réunis en un seul tour, comme le faisait la file de l'onglet
 * (`joinQueued`) : leurs mots dans l'ordre, une ligne par message, sans ligne vide pour un message
 * sans mots ; leurs pièces jointes dans l'ordre ; chaque compétence une fois.
 */
export function messagesReunis(ordered: readonly QueuedMessageWire[]): {
  text: string;
  commandIds: string[];
  attachments: QueuedAttachmentWire[];
} {
  return {
    text: ordered
      .map((message) => message.text)
      .filter((line) => line.trim().length > 0)
      .join("\n"),
    commandIds: [...new Set(ordered.flatMap((message) => message.commandIds))],
    attachments: ordered.flatMap((message) => message.attachments),
  };
}
