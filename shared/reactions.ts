// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#429, spec 14 §4) : les réactions d'un collègue IA sur les messages de la personne.
 *
 * UNE LISTE FIXE (question 4 de la spec). Des émojis libres auraient un sens flou, un lecteur d'écran
 * les lirait mal, et un modèle pourrait en abuser. Ce module ne tient que ce que le serveur, la boîte
 * à outils et l'application doivent lire de la même façon : le nom de l'outil, les clés de la liste,
 * leur émoji, et la forme d'une réaction sur le fil. Les mots que lit la personne sont ceux de
 * l'application (`app/src/components/channels/message-reactions.tsx`), dans sa langue.
 *
 * - 👀 « Lu » est posé par Escouade seule, quand le collègue IA a reçu le message entre deux pas
 *   (#428). Il vient de l'état de la file (`queued_messages`), pas de cette liste : le modèle ne peut
 *   pas le poser.
 * - 👍 « D'accord », ✅ « Fait », 🙏 « Merci », ⏳ « Je m'en occupe » : ce que le collègue IA peut
 *   poser, par l'outil {@link REACT_TO_MESSAGE_TOOL} (`toolkit/src/copilotkit/reactions.ts`).
 *
 * La table est `message_reactions` (`server/src/db/schema/reactions.ts`), la route
 * `server/src/channels/reactions.ts`.
 */

/** L'outil du collègue IA intégré qui pose une réaction. */
export const REACT_TO_MESSAGE_TOOL = "react_to_message";

/**
 * Les réactions qu'un collègue IA peut poser, par leur clé : celle que le modèle envoie à l'outil, que
 * la base garde et que l'application lit. Dans l'ordre où l'outil les présente.
 */
export const REACTIONS_DU_COLLEGUE = ["ok", "done", "thanks", "on_it"] as const;
export type ReactionDuCollegue = (typeof REACTIONS_DU_COLLEGUE)[number];

/** L'émoji de chaque réaction, tel que l'application le dessine. */
export const EMOJI_DE_REACTION: Readonly<Record<ReactionDuCollegue, string>> = {
  ok: "👍",
  done: "✅",
  thanks: "🙏",
  on_it: "⏳",
};

/** 👀, que pose Escouade quand le collègue IA a reçu le message entre deux pas (#428). */
export const EMOJI_LU = "👀";

/** Vrai pour une clé de la liste du collègue IA, et rien d'autre : ni 👀, ni un émoji libre. */
export function estUneReactionDuCollegue(
  value: unknown,
): value is ReactionDuCollegue {
  return (
    typeof value === "string" &&
    (REACTIONS_DU_COLLEGUE as readonly string[]).includes(value)
  );
}

/**
 * La longueur la plus grande d'un identifiant de message qui reçoit une réaction, en caractères
 * (aussi contrainte de la base). Les identifiants de la conversation sont bien plus courts : un
 * identifiant tiré au hasard, ou celui d'une ligne de la file.
 */
export const MAX_REACTION_MESSAGE_ID = 256;

/** Une réaction, sur le fil : le message de la personne, qui l'a posée, laquelle, et quand. */
export type MessageReactionWire = {
  /** L'identifiant du message de la personne dans la conversation. */
  messageId: string;
  /** Le collègue IA qui l'a posée. */
  agentId: string;
  reaction: ReactionDuCollegue;
  /** ISO-8601 : quand elle a été posée, ou remplacée. */
  createdAt: string;
};
