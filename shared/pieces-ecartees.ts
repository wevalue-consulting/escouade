// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { type PersonMessageParams, personMessageText } from "./person-messages";

/**
 * Escouade (#1838) : les pièces jointes d'un sujet que le tour n'envoie pas au modèle.
 *
 * Un tour envoie 32 Mo de pièces jointes au plus (`MAX_INLINED_BYTES_PER_RUN`), les plus récentes
 * d'abord. Au-delà, les plus anciennes devenaient une note que seul le modèle lisait : la personne
 * n'en savait rien. Le serveur le dit maintenant au navigateur par un évènement AG-UI `CUSTOM` de ce
 * nom, juste après le début du tour ; rien n'est envoyé quand toutes les pièces partent.
 *
 * C'EST L'ÉTAT DU DERNIER TOUR, PAS UN MESSAGE DU FIL : la conversation l'affiche une fois, au-dessus
 * de la zone de saisie, au lieu de le répéter sous chaque réponse, et rien n'entre dans l'historique
 * que le modèle relit.
 */
export const PIECES_ECARTEES = "escouade.pieces_ecartees";

/** Les noms que l'avis cite au plus ; les autres pièces y sont comptées. */
export const NOMS_CITES = 3;

/** Des pièces écartées de même nom. Une capture d'écran collée s'appelle toujours `image.png`. */
export type PieceEcartee = {
  /** Le nom donné par la personne, tel que le message le porte ; absent, la pièce n'en a pas. */
  nom?: string;
  nombre: number;
  /** Une pièce du même nom, jointe depuis, part avec ce tour : celle-ci est un envoi précédent. */
  precedent?: true;
};

export type PiecesEcartees = {
  /** Les dernières du sujet parmi celles écartées, dans l'ordre du sujet, {@link NOMS_CITES} au plus. */
  pieces: PieceEcartee[];
  /** Toutes les pièces écartées, celles que `pieces` ne cite pas comprises. */
  total: number;
  limitBytes: number;
};

const entierPositif = (valeur: unknown): valeur is number =>
  typeof valeur === "number" && Number.isSafeInteger(valeur) && valeur > 0;

function lirePiece(valeur: unknown): PieceEcartee | null {
  if (typeof valeur !== "object" || valeur === null) return null;
  const { nom, nombre, precedent } = valeur as Record<string, unknown>;
  if (!entierPositif(nombre)) return null;
  return {
    ...(typeof nom === "string" && nom.trim() !== "" ? { nom } : {}),
    nombre,
    ...(precedent === true ? { precedent } : {}),
  };
}

/** Ce que porte un évènement `CUSTOM`, ou null si ce n'est pas celui-ci ou s'il est illisible. */
export function lirePiecesEcartees(evenement: unknown): PiecesEcartees | null {
  if (typeof evenement !== "object" || evenement === null) return null;
  const { name, value } = evenement as { name?: unknown; value?: unknown };
  if (name !== PIECES_ECARTEES || typeof value !== "object" || value === null)
    return null;
  const { pieces, total, limitBytes } = value as Record<string, unknown>;
  if (
    !Array.isArray(pieces) ||
    !entierPositif(total) ||
    !entierPositif(limitBytes)
  )
    return null;
  const lues = pieces.slice(0, NOMS_CITES).map(lirePiece);
  if (lues.length === 0 || lues.includes(null)) return null;
  return { pieces: lues as PieceEcartee[], total, limitBytes };
}

/** Le code du refus d'un message trop lourd. Relancé tel quel, le message serait refusé de nouveau. */
export const MESSAGE_TROP_LOURD = "attachment.message_too_heavy";

/**
 * Escouade (#1838) : les pièces du message auquel le tour répond dépassent à elles seules ce qu'un
 * tour envoie. Le tour est refusé, jamais coupé. Le code et ses valeurs suivent l'erreur jusqu'au
 * RUN_ERROR (`toolkit/src/copilotkit/pieces-ecartees.ts`), pour que l'interface le dise dans sa
 * langue, en direct comme au rejeu du fil ; `message` est la phrase française, pour une surface qui ne
 * lit pas le code.
 */
export class PiecesTropLourdes extends Error {
  readonly code = MESSAGE_TROP_LOURD;
  readonly params: PersonMessageParams<typeof MESSAGE_TROP_LOURD>;

  constructor(params: PersonMessageParams<typeof MESSAGE_TROP_LOURD>) {
    super(personMessageText(MESSAGE_TROP_LOURD, params, "fr"));
    this.name = "PiecesTropLourdes";
    this.params = params;
  }
}
