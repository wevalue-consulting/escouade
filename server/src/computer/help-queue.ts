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
 *
 * Escouade (#1871) : une tâche confiée et une conversation à deux n'ont pas de telle ligne. Leur attente
 * est le tour arrêté lui-même, tel que la conversation le garde (`local_thread_runs`), et disparaît avec
 * elle. La ligne de file le nomme alors (`runId`).
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { FOLLOW_UP_INITIATOR_PREFIX } from "../agents/follow-up-initiator";
import { currentApprovalContext } from "../approvals/types";
import type { AuditInitiator } from "../audit";
import type { Database } from "../db/client";
import { channelThreads, routineRuns, workItems } from "../db/schema";
import { groupBotThreads, groupMessages } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import { localThreadRuns } from "../db/schema/threads";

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
 * Un passage, un objectif, une ligne de groupe ou un tour de la conversation attend la demande de cette
 * ligne de file. Le tour reste dans la conversation après coup : la ligne, une fois finie, n'attend plus.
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
  ) or (
    ${workItems.finishedAt} is null and exists (
      select 1 from ${localThreadRuns}
      where ${localThreadRuns.threadId} = ${workItems.payload} ->> 'threadId'
        and ${localThreadRuns.runId} = ${workItems.payload} ->> 'runId'
    )
  )
)`;

/**
 * Escouade (#1871) : la conversation est seule à attendre ce tour. Lancé par la personne (une tâche
 * confiée, un message, la suite d'une validation) ou par un rappel, il n'a pas de ligne à lui. Une tâche
 * programmée et un objectif ont la leur, parfois écrite un instant plus tard. Le fil d'un groupe ou d'un
 * sous-agent n'est pas une conversation à deux.
 */
async function tenuParLaConversation(
  database: Database,
  ownerUserId: string,
  threadId: string,
  initiator: AuditInitiator | undefined,
): Promise<boolean> {
  if (
    initiator?.kind !== "person" &&
    !(
      initiator?.kind === "routine" &&
      initiator.id.startsWith(FOLLOW_UP_INITIATOR_PREFIX)
    )
  )
    return false;
  const [directe] = await database
    .select({ threadId: channelThreads.threadId })
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.userId, ownerUserId),
        eq(channelThreads.threadId, threadId),
        notExists(
          database
            .select({ threadId: groupBotThreads.threadId })
            .from(groupBotThreads)
            .where(eq(groupBotThreads.threadId, threadId)),
        ),
      ),
    )
    .limit(1);
  return directe !== undefined;
}

export const createVeiller =
  (database: Database): Veiller =>
  async (demande) => {
    const id = crypto.randomUUID();
    const { threadId, toolCallId, runId, initiator } =
      currentApprovalContext() ?? {};
    const seule =
      threadId !== undefined &&
      (await tenuParLaConversation(
        database,
        demande.ownerUserId,
        threadId,
        initiator,
      ));
    await database.insert(workItems).values({
      kind: HELP_WATCH_KIND,
      key: id,
      payload: {
        ...demande,
        depuis: Date.now(),
        ...(threadId ? { threadId } : {}),
        ...(toolCallId ? { toolCallId } : {}),
        ...(seule ? { runId } : {}),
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
