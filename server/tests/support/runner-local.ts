// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le runtime d'Escouade dans un test sans base : le runner de production (`PostgresAgentRunner`),
 * dont les écritures et les relectures échouent sans bruit. Les conversations vivent dans le store en mémoire du
 * runtime, comme en production entre deux écritures ; les verrous et l'arrêt d'un run sont les
 * vrais.
 *
 * Le runner s'accroche au store global du runtime : appeler `dispose()` en fin de fichier (`afterAll`),
 * sinon les fichiers suivants du même processus écrivent aussi par lui.
 */

import type { Database } from "../../src/db/client";
import { PostgresAgentRunner } from "../../src/runtime/postgres-agent-runner";

export function runnerSansBase(): PostgresAgentRunner {
  return new PostgresAgentRunner({
    database: {} as Database,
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
