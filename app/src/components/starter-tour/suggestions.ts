/*
 * Escouade (#84, spec 03 §3) : les propositions du projet d'origine (Hacker News, Google Maps, Gmail,
 * un budget de voyage) sont retirées. Les propositions viennent du paquet de l'instance, retenues par
 * le serveur pour chaque personne (`server/src/accueil/propositions.ts`, `GET /api/accueil`).
 */

export type StarterTourState = {
  starterTourChannelId?: string;
};

/** Before a conversation exists, offer the unclaimed tour. Afterwards, only its saved conversation. */
export function showStarterTour(
  state: StarterTourState,
  channelId?: string,
): boolean {
  return channelId
    ? state.starterTourChannelId === channelId
    : state.starterTourChannelId === undefined;
}
