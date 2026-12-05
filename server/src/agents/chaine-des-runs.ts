// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#155) : la chaîne que la porte du navigateur a posée sur chaque run, gardée côté
 * serveur.
 *
 * Dans une conversation du navigateur, c'est l'app qui exécute les outils d'ordinateur du collègue
 * IA : les lectures vont tout droit à `/api/computers/:botId/*`, les écritures passent par
 * `/api/approvals/computer/:botId`. Ces routes ne voient pas les `forwardedProps` du run. Le
 * navigateur nomme le run (sa conversation et son id), et la route lit ici la chaîne que la porte
 * lui a donnée. Une chaîne écrite par le navigateur n'est toujours jamais lue.
 *
 * SANS MIGRATION : une ligne de `work_items` d'un `kind` qu'aucun travailleur ne réclame, comme
 * `person.decision`, de clé `${threadId}:${runId}`, avec la personne et la chaîne dans le `payload`.
 * Écrite déjà finie (`finishedAt`), donc jamais offerte ni comptée comme travail ouvert, et balayée
 * par `queue.purge` après {@link CHAINE_RUN_RETENTION_MS} : la porte en écrit une par run.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { workItems } from "../db/schema/work";
import { createWorkQueue } from "../work/queue";
import { type ChainesDesRuns, estUneChaine } from "./chaine";

export const CHAINE_RUN_KIND = "chaine.run";

/**
 * Combien de temps une chaîne de run reste lisible. Un run du navigateur dure quelques minutes ; sa
 * reprise après une validation lit la chaîne gardée avec la demande, pas celle-ci. Un jour laisse
 * une large marge à un run lent sans garder une ligne par run pour toujours.
 */
export const CHAINE_RUN_RETENTION_MS = 24 * 60 * 60_000;

/** Au-delà, ce n'est pas un identifiant de conversation ou de run que ce serveur a vu passer. */
const LONGUEUR_MAX = 200;

const cleDe = (threadId: string, runId: string) => `${threadId}:${runId}`;

const lisible = (...valeurs: string[]) =>
  valeurs.every((valeur) => valeur.length > 0 && valeur.length <= LONGUEUR_MAX);

export function createChainesDesRuns(database: Database): ChainesDesRuns & {
  /** Retirer les chaînes de run plus vieilles que la rétention. Le nombre de lignes retirées. */
  purger(olderThanMs?: number): Promise<number>;
} {
  const queue = createWorkQueue(database);
  return {
    async garder({ personneId, threadId, runId, chaine }) {
      if (!lisible(personneId, threadId, runId) || !estUneChaine(chaine))
        return;
      const payload = { actorId: personneId, threadId, runId, chaine };
      await database
        .insert(workItems)
        .values({
          kind: CHAINE_RUN_KIND,
          key: cleDe(threadId, runId),
          payload,
          finishedAt: new Date(),
        })
        // Le même run renvoyé par la même personne reprend la chaîne qu'il vient de recevoir. Celui
        // d'une autre personne ne remplace jamais la ligne.
        .onConflictDoUpdate({
          target: [workItems.kind, workItems.key],
          set: {
            payload,
            finishedAt: sql`now()`,
            updatedAt: sql`now()`,
          },
          setWhere: sql`${workItems.payload}->>'actorId' = ${personneId}`,
        });
    },

    async lire({ personneId, threadId, runId }) {
      if (!lisible(personneId, threadId, runId)) return undefined;
      const [ligne] = await database
        .select({ payload: workItems.payload })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, CHAINE_RUN_KIND),
            eq(workItems.key, cleDe(threadId, runId)),
          ),
        )
        .limit(1);
      const payload = ligne?.payload as Record<string, unknown> | undefined;
      if (
        !payload ||
        payload.actorId !== personneId ||
        payload.threadId !== threadId ||
        payload.runId !== runId ||
        !estUneChaine(payload.chaine)
      )
        return undefined;
      return payload.chaine;
    },

    purger(olderThanMs = CHAINE_RUN_RETENTION_MS) {
      return queue.purge({ kind: CHAINE_RUN_KIND, olderThanMs });
    },
  };
}
