// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le runtime d'Escouade dans un test sans base : le runner de production (`PostgresAgentRunner`),
 * dont les relectures ne trouvent rien et dont les écritures échouent sans bruit. Les conversations
 * vivent dans le store en mémoire du runtime, comme en production entre deux écritures ; les verrous
 * et l'arrêt d'un run sont les vrais.
 *
 * Une relecture qui ne trouve rien, et non une relecture qui échoue : depuis #242, une relecture
 * qui échoue fait répondre 503 au run, et rien ne tournerait.
 *
 * Le runner s'accroche au store global du runtime : appeler `dispose()` en fin de fichier (`afterAll`),
 * sinon les fichiers suivants du même processus écrivent aussi par lui.
 */

import type { Database } from "../../src/db/client";
import { PostgresAgentRunner } from "../../src/runtime/postgres-agent-runner";

/** Une lecture Drizzle qui ne trouve rien, quelle que soit la requête. */
type NothingFound = Promise<unknown[]> & {
  from(): NothingFound;
  where(): NothingFound;
  orderBy(): NothingFound;
  limit(): NothingFound;
};

function nothingFound(): NothingFound {
  const query: NothingFound = Object.assign(Promise.resolve<unknown[]>([]), {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    limit: () => query,
  });
  return query;
}

export function runnerSansBase(): PostgresAgentRunner {
  return new PostgresAgentRunner({
    database: { select: () => nothingFound() } as unknown as Database,
    onWriteError: () => {},
    onReadError: () => {},
  });
}

/** Un événement AG-UI tel que le runtime l'envoie en SSE. */
export type SseEvent = Record<string, unknown> & {
  type?: string;
  runId?: string;
  message?: string;
};

/**
 * Les événements AG-UI d'une réponse SSE du runtime, lus jusqu'à la fin du flux (la fin du run).
 * Les lignes `data:` d'un même bloc sont jointes, comme le prévoit SSE.
 */
export async function sseEvents(response: Response): Promise<SseEvent[]> {
  const text = await response.text();
  const events: SseEvent[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data === "" || data === "[DONE]") continue;
    events.push(JSON.parse(data) as SseEvent);
  }
  return events;
}
