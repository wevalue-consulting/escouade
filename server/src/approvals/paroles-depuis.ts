// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { ThreadPlatform } from "@openbot/toolkit/run-turn";
import type { PostgresAgentRunner } from "../runtime/postgres-agent-runner";

/**
 * Escouade (#1848) : combien de fois la personne a écrit dans un fil depuis cet appel.
 *
 * Une action refusée n'est plus retentée tant que la personne n'a pas reparlé, et ce compte partait de
 * l'ouverture de la carte. Refusée après un autre message, elle pouvait donc être redemandée aussitôt :
 * ce message, écrit avant le refus, passait pour une nouvelle demande.
 */
export type ParolesDepuis = (
  ownerUserId: string,
  appel: { threadId: string; toolCallId: string },
) => Promise<number>;

type Ligne = {
  id?: unknown;
  role?: unknown;
  toolCalls?: readonly { id?: unknown }[];
};

export function createParolesDepuis(
  fils: Pick<ThreadPlatform, "getThreadMessages">,
  runner: Pick<PostgresAgentRunner, "peekThread">,
): ParolesDepuis {
  return async (userId, { threadId, toolCallId }) => {
    // Relu d'abord : le fil revient en mémoire s'il en était sorti, et son titulaire est vérifié.
    const { messages } = await fils.getThreadMessages({ threadId, userId });
    // Puis le tour en cours : ce que la personne vient d'écrire n'est encore que là.
    const lignes = [
      ...messages,
      ...(runner.peekThread(threadId)?.messages ?? []),
    ] as readonly Ligne[];
    const place = lignes.findLastIndex(({ toolCalls }) =>
      toolCalls?.some(({ id }) => id === toolCallId),
    );
    if (place === -1) return 0;
    return new Set(
      lignes
        .slice(place + 1)
        .flatMap(({ id, role }) => (role === "user" ? [id] : [])),
    ).size;
  };
}
