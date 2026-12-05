/** Internal starter Bots share one account-level tour. */
export const BUILT_IN_STARTERS: readonly string[] = [
  "picked-harness",
  "personal-assistant",
];

/**
 * Whether a first conversation alone with this Bot becomes the person's starter conversation.
 *
 * Escouade (#84, spec 03 §3) : `depart` est ce que le serveur nomme pour cette personne
 * (`GET /api/accueil`) : les collègues qui portent une proposition de première tâche retenue, ou,
 * sans proposition retenue, le collègue qu'ouvre le bouton de « Vos collègues IA ». Les deux
 * collègues intégrés n'y gardent leur place que sans paquet (le serveur les y ajoute alors). Sans
 * `depart` (aucun accueil branché), les deux collègues intégrés seulement, comme avant Escouade.
 */
export function isStarterTourAgent(
  agentId: string,
  depart?: readonly string[],
): boolean {
  if (agentId === "") return false;
  return (depart ?? BUILT_IN_STARTERS).includes(agentId);
}
