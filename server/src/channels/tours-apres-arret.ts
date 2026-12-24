// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2113) : les tours que le serveur précédent a laissés inscrits en s'arrêtant.
 *
 * Un tour s'inscrit sur son fil avec une échéance (`channel_threads.working_turns`, voir
 * `recordTurnState`), et retire son inscription en finissant. Un serveur arrêté en plein tour la
 * laisse : la conversation restait « En cours », et le message suivant « En attente », jusqu'à
 * l'échéance, deux minutes pour une page et davantage pour un tour du serveur.
 */
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { channelThreads, queuedMessages } from "../db/schema";
import { travailleEnBase } from "./file-d-attente";

/**
 * Retire les inscriptions qui tiennent encore un fil, et rend le nombre de fils libérés.
 *
 * À n'appeler qu'au démarrage, le verrou d'instance tenu (`verrou-instance.ts`) et avant la première
 * requête : aucun autre serveur ne tourne alors sur cette base, et aucun tour n'a encore commencé
 * ici. Ailleurs, elle ferait partir un message au milieu d'un tour.
 *
 * **Sauf un fil où un message de la file est parti ou lu** sans que son tour ait fini. L'arrêt laisse un
 * doute sur lui : le balayage l'efface ou le rend à la file plus tard (`tidy`,
 * `file-d-attente-serveur.ts`). Libéré tout de suite, le fil laisserait passer devant lui un message
 * écrit après, et le ferait repartir plus tôt. Son inscription garde donc son échéance.
 *
 * L'heure de fin est celle du démarrage : le serveur laisse ainsi ses 30 secondes habituelles aux
 * pages ouvertes avant de prendre les messages en attente. Une page encore au milieu de son tour,
 * entre deux exécutions, a ce temps pour se réinscrire par son battement.
 */
export async function retirerLesToursArretes(
  database: Pick<Database, "update" | "select">,
): Promise<number> {
  const enSuspens = database
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(
      and(
        eq(queuedMessages.threadId, channelThreads.threadId),
        inArray(queuedMessages.state, ["sent", "read"]),
      ),
    );
  const fils = await database
    .update(channelThreads)
    .set({ workingTurns: {}, workingUntil: null, turnEndedAt: sql`now()` })
    .where(and(travailleEnBase, notExists(enSuspens)))
    .returning({ threadId: channelThreads.threadId });
  return fils.length;
}
