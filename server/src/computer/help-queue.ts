// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1868) : les lignes de file d'un tour sans écran arrêté sur son ordinateur : une demande
 * d'aide, une main déjà prise, ou un secret. Deux genres, car regarder n'est pas agir :
 * - la VEILLE (`help-watch.ts`) demande à l'ordinateur ce que devient la demande. Elle ne lance aucun
 *   tour, et se refait sans risque après un redémarrage ;
 * - la REPRISE (`help-resume.ts`) relance le tour, une seule fois.
 *
 * Elles ne portent que des identifiants : ni le motif, ni la page, ni le secret, ni la conversation.
 * La suite du tour est sur ce qui l'attend : le passage, l'objectif ou la ligne de groupe.
 */
import { and, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { currentApprovalContext } from "../approvals/types";
import type { Database } from "../db/client";
import { routineRuns, workItems } from "../db/schema";
import { groupMessages } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";

export const HELP_WATCH_KIND = "computer-help.watch";
export const HELP_RESUME_KIND = "computer-help.resume";

/** La demande que l'ordinateur garde, et de quelle sorte. */
export type DemandeOuverte = {
  ownerUserId: string;
  botId: string;
  /** L'identifiant de la demande chez l'ordinateur. */
  requestId: string;
  demande: "aide" | "secret";
};

/**
 * Met une demande en veille, et rend l'identifiant de cette attente. Un par tour arrêté, et non celui
 * de la demande : deux tours peuvent attendre la même main.
 */
export type Veiller = (demande: DemandeOuverte) => Promise<string>;

/**
 * Un passage, un objectif ou une ligne de groupe attend la demande de cette ligne de file. Le tour d'une
 * tâche confiée, lui, ne garde pas son attente : sa reprise ne trouvera rien à relancer.
 */
export const demandeAttendue = (): SQL<boolean> => sql<boolean>`(
  exists (
    select 1 from ${routineRuns}
    where ${routineRuns.status} = 'waiting'
      and ${routineRuns.waiting} ->> 'computerWaitId' = ${workItems.key}
  ) or exists (
    select 1 from ${responsibilityRuns}
    where ${responsibilityRuns.status} = 'waiting'
      and ${responsibilityRuns.waiting} ->> 'computerWaitId' = ${workItems.key}
  ) or exists (
    select 1 from ${groupMessages}
    where ${groupMessages.status} = 'waiting'
      and ${groupMessages.details} ->> 'computerWaitId' = ${workItems.key}
  )
)`;

export const createVeiller =
  (database: Database): Veiller =>
  async (demande) => {
    const id = crypto.randomUUID();
    const { threadId, toolCallId } = currentApprovalContext() ?? {};
    await database.insert(workItems).values({
      kind: HELP_WATCH_KIND,
      key: id,
      payload: {
        ...demande,
        depuis: Date.now(),
        ...(threadId ? { threadId } : {}),
        ...(toolCallId ? { toolCallId } : {}),
      },
    });
    return id;
  };

/** La raison d'une reprise que rien n'attendait : le serveur n'a rien relancé. */
export const RIEN_N_ATTEND =
  "Nothing waits for this help in the browser, so nothing was picked up.";

/**
 * Le serveur relancera lui-même le tour arrêté sur cet appel, ou l'a déjà fait, ou l'a clos. L'application
 * ne propose alors pas de le reprendre : elle lancerait un second tour pour la même main rendue.
 */
export const createRepriseParLeServeur =
  (database: Database) =>
  async (
    ownerUserId: string,
    { id, toolCallId }: { id: string; toolCallId: string },
  ): Promise<boolean> => {
    const [ligne] = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          inArray(workItems.kind, [HELP_WATCH_KIND, HELP_RESUME_KIND]),
          sql`${workItems.payload} ->> 'requestId' = ${id}`,
          sql`${workItems.payload} ->> 'toolCallId' = ${toolCallId}`,
          sql`${workItems.payload} ->> 'ownerUserId' = ${ownerUserId}`,
          or(
            demandeAttendue(),
            and(
              eq(workItems.kind, HELP_RESUME_KIND),
              isNotNull(workItems.finishedAt),
              sql`${workItems.lastError} is distinct from ${RIEN_N_ATTEND}`,
            ),
          ),
        ),
      )
      .limit(1);
    return ligne !== undefined;
  };
