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
 * Après chaque outil qu'il exécute, le navigateur relance un run avec la réponse de l'outil. Ce run
 * continue la demande : la porte reprend la chaîne du dernier run gardé ici pour la même personne,
 * la même conversation et le même collègue IA ({@link createChainesDesRuns} `derniere`).
 *
 * SANS MIGRATION : une ligne de `work_items` d'un `kind` qu'aucun travailleur ne réclame, comme
 * `person.decision`, de clé `${threadId}:${runId}`, avec la personne, le collègue IA et la chaîne
 * dans le `payload`. Écrite déjà finie (`finishedAt`), donc jamais offerte ni comptée comme travail
 * ouvert, et balayée par `queue.purge` après {@link CHAINE_RUN_RETENTION_MS}. La porte n'en écrit
 * qu'une pour un run que le runtime a admis.
 */
import { and, desc, eq, sql } from "drizzle-orm";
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

/** Au-delà, ce n'est pas un identifiant que ce serveur a vu passer. */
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
    async garder({ personneId, threadId, runId, agentId, chaine }) {
      if (
        !lisible(personneId, threadId, runId, agentId) ||
        !estUneChaine(chaine)
      )
        return;
      await database
        .insert(workItems)
        .values({
          kind: CHAINE_RUN_KIND,
          key: cleDe(threadId, runId),
          payload: { actorId: personneId, threadId, runId, agentId, chaine },
          finishedAt: new Date(),
        })
        /*
         * La première ligne d'un run reste : celle d'une autre personne ne la remplace jamais, et un
         * run renvoyé ne repousse pas sa purge. Un run renvoyé sans message de la personne en dernier
         * reprend la chaîne de cette ligne, comme toute relance. Renvoyé avec un message de la
         * personne en dernier, il reçoit une chaîne neuve, mais la ligne garde l'ancienne : les
         * actions que le navigateur nomme sous ce run restent sous l'ancienne. Le SDK tire un run
         * neuf à chaque fois ; seul un client forgé renvoie un run, et il ne brouille que sa propre
         * trace. Relire la ligne d'abord laisserait le navigateur viser une chaîne plus ancienne en
         * renommant un vieux run.
         */
        .onConflictDoNothing();
    },

    async lire({ personneId, threadId, runId, agentId }) {
      if (!lisible(personneId, threadId, runId, agentId)) return undefined;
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
        payload.agentId !== agentId ||
        !estUneChaine(payload.chaine)
      )
        return undefined;
      return payload.chaine;
    },

    async derniere({ personneId, threadId, agentId }) {
      if (!lisible(personneId, threadId, agentId)) return undefined;
      const [ligne] = await database
        .select({ payload: workItems.payload })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, CHAINE_RUN_KIND),
            sql`${workItems.payload}->>'threadId' = ${threadId}`,
            sql`${workItems.payload}->>'actorId' = ${personneId}`,
            sql`${workItems.payload}->>'agentId' = ${agentId}`,
          ),
        )
        .orderBy(desc(workItems.createdAt))
        .limit(1);
      const chaine = (ligne?.payload as Record<string, unknown> | undefined)
        ?.chaine;
      return estUneChaine(chaine) ? chaine : undefined;
    },

    purger(olderThanMs = CHAINE_RUN_RETENTION_MS) {
      return queue.purge({ kind: CHAINE_RUN_KIND, olderThanMs });
    },
  };
}
