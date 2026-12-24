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
 * Le tour d'un onglet reste « au travail » pour le serveur tant que l'onglet le redit : il le redit
 * toutes les {@link TAB_TURN_HEARTBEAT_MS}, et le serveur l'oublie {@link TAB_TURN_WINDOW_MS} après
 * le dernier signe. Un onglet rechargé ou fermé en plein tour ne dit jamais « a fini » ; son tour
 * cesse alors de tenir la file au bout de la fenêtre, et non au bout de l'échéance d'un tour du
 * serveur. La fenêtre couvre trois battements manqués et le battement d'un onglet en arrière-plan,
 * que le navigateur peut ne laisser partir qu'une fois par minute.
 */
export const TAB_TURN_HEARTBEAT_MS = 30_000;
export const TAB_TURN_WINDOW_MS = 2 * 60_000;

/**
 * L'état d'un message de la file.
 *
 * - `pending` : en attente. Seul état où **Retirer** le retire.
 * - `read` : lu, remis au collègue IA entre deux pas (#428, `toolkit/src/copilotkit/remise.ts`).
 *   Il est dans la conversation, à sa place ; l'application pose 👀 dessus. Ni Retirer, ni une prise.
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
  /** À rendre uniquement sur envoi explicite des messages affichés après une réponse interrompue. */
  confirmation?: string;
  messages: QueuedMessageWire[];
  /**
   * Le serveur sait qu'un tour tourne dans ce fil : un tour qu'il fait tourner, ou celui d'un onglet
   * qui le lui redit, entre deux exécutions comprises. L'application y met un message en attente
   * plutôt que de l'envoyer, et relit la file tant que c'est vrai : un tour dont l'onglet a disparu
   * cesse de l'être sans évènement.
   */
  working: boolean;
  /**
   * Escouade (#2151) : la base n'a pas pu enregistrer le dernier tour. Le serveur réessaie, et un
   * redémarrage avant qu'il y arrive le perdrait. Absent quand tout est enregistré.
   */
  nonEnregistre?: true;
};

/** Ce que rend la prise des messages en attente : le message du tour qui les porte, et eux. */
export type ClaimWire = {
  /** L'identifiant du message de la personne qui les porte dans l'historique. */
  messageId: string;
  messages: QueuedMessageWire[];
};

/** Les mêmes mots dans l'onglet et lors de la vérification d'une réponse en file. */
export function textesReunis(
  ordered: readonly Pick<QueuedMessageWire, "text">[],
): string {
  return ordered
    .map((message) => message.text)
    .filter((line) => line.trim().length > 0)
    .join("\n");
}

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
    text: textesReunis(ordered),
    commandIds: [...new Set(ordered.flatMap((message) => message.commandIds))],
    attachments: ordered.flatMap((message) => message.attachments),
  };
}
