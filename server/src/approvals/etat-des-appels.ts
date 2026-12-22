// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  APPROVED_IN_PROGRESS,
  CARD_UNAVAILABLE,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  WAITING_FOR_DECISION,
} from "@openbot/shared/approval-outcomes";
import { GRIST_ADD, GRIST_UPDATE } from "@openbot/shared/grist-update";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import { approvalRequests } from "../db/schema/approvals";
import {
  channelMemberships,
  channels,
  channelThreads,
} from "../db/schema/core";
import { groupBotThreads } from "../db/schema/group";
import { PRIVATE_SHARE_CALL_SUFFIX } from "../proactive/private-share";
import {
  estEcritureGrist,
  RECU_GRIST_MASQUE,
} from "../runtime/historique-grist";
import { resultRank } from "../runtime/postgres-agent-runner";
import { type ApprovalRecord, parseApprovalResult } from "./types";
import type { GristOrganizationsOf } from "./grist-update";
import { cartesInaccessibles, reprisesDues } from "./un-seul-tour";

/*
 * Escouade (#1845) : CE QUE SONT DEVENUES LES ACTIONS À VALIDER, DIT À TOUT TOUR QUI COMMENCE.
 *
 * Quand plusieurs cartes viennent d'un même message, la conversation ne reprend qu'une fois toutes
 * répondues (./un-seul-tour.ts). D'ici là, le résultat d'une action déjà faite n'est écrit nulle part
 * dans le fil. Si la personne écrit sans attendre, le navigateur répond « Maybe run » à chaque appel
 * sans réponse (`repairUnansweredToolCalls`), et un tour du serveur aussi (`sanitizeSeededHistory`) :
 * le collègue IA pouvait refaire une action faite, ou redemander une action qui attend.
 *
 * Les demandes, elles, sont en base. À l'entrée du tour, chaque appel qui en a une et qui n'a pas de
 * vrai résultat reçoit ce que dit sa demande. Un vrai résultat n'est jamais remplacé (`resultRank`).
 */

/** Un message, au format AG-UI ou à celui d'un fil relu (`toThreadMessage`). */
type Ligne = {
  id: string;
  role: string;
  toolCallId?: string;
  toolCalls?: readonly { id: string }[];
};

export type EtatDesAppels = <M extends { id: string; role: string }>(
  qui: { ownerUserId: string; threadId: string },
  messages: readonly M[],
  /** L'appel qu'une reprise vient répondre : sa réponse n'est pas à redire ici. */
  sauf?: string,
) => Promise<M[]>;

type Reponse = { content: string; error?: string };
type Demande = Pick<ApprovalRecord, "id" | "status" | "decision" | "result"> & {
  toolCallId: string;
  threadId: string | null;
  outil: string | null;
  partage: boolean;
};

/** Les appels sans vrai résultat, chacun avec la place de sa réponse provisoire s'il en a une. */
function appelsSansResultat(messages: readonly Ligne[]) {
  const appels = new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? (message.toolCalls ?? []).map(({ id }) => id)
        : [],
    ),
  );
  for (const message of messages)
    if (
      message.role === "tool" &&
      message.toolCallId !== undefined &&
      resultRank(message) === 2
    )
      appels.delete(message.toolCallId);
  return appels;
}

function reponseDe(
  demande: Demande,
  dues: ReadonlySet<string>,
  perdues: ReadonlySet<string>,
): Reponse {
  if (demande.status === "pending")
    return {
      content: perdues.has(demande.id)
        ? CARD_UNAVAILABLE
        : WAITING_FOR_DECISION,
    };
  if (demande.result) return parseApprovalResult(demande.result);
  if (demande.status === "denied")
    return { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON };
  if (demande.decision === "handled") return { content: HANDLED_BY_PERSON };
  if (dues.has(demande.id)) return { content: APPROVED_IN_PROGRESS };
  return { content: OUTCOME_UNKNOWN, error: OUTCOME_UNKNOWN };
}

export function createEtatDesAppels(
  database: Database,
  organisationsDe?: GristOrganizationsOf,
): EtatDesAppels {
  /** Les cartes Grist de cette liste auxquelles la personne ne peut plus répondre. */
  const inaccessibles = async (ownerUserId: string, demandes: Demande[]) => {
    const ids = demandes
      .filter(
        ({ status, outil }) => status === "pending" && estEcritureGrist(outil),
      )
      .map(({ id }) => id);
    if (!ids.length) return new Set<string>();
    return cartesInaccessibles(
      ownerUserId,
      await database
        .select({
          id: approvalRequests.id,
          status: approvalRequests.status,
          action: approvalRequests.action,
        })
        .from(approvalRequests)
        .where(inArray(approvalRequests.id, ids)),
      organisationsDe,
    );
  };
  return async (qui, messages, sauf) => {
    const lignes = messages as readonly (Ligne & (typeof messages)[number])[];
    const sansResultat = [...appelsSansResultat(lignes)].filter(
      (id) => id !== sauf,
    );
    if (!sansResultat.length) return [...messages];
    const demandes: Demande[] = await database
      .select({
        id: approvalRequests.id,
        toolCallId: approvalRequests.toolCallId,
        status: approvalRequests.status,
        decision: approvalRequests.decision,
        result: approvalRequests.result,
        threadId: sql<
          string | null
        >`${approvalRequests.action}->'continuation'->>'threadId'`,
        outil: sql<
          string | null
        >`${approvalRequests.action}->'continuation'->>'toolName'`,
        partage: sql<boolean>`${approvalRequests.action} ? 'actionRetenue'`,
      })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, qui.ownerUserId),
          inArray(
            approvalRequests.toolCallId,
            // Le partage privé d'un relais a sa propre demande, sous l'appel du relais (#409).
            sansResultat.flatMap((id) => [
              id,
              `${id}${PRIVATE_SHARE_CALL_SUFFIX}`,
            ]),
          ),
        ),
      );
    const duFil = demandes.filter(({ threadId }) => threadId === qui.threadId);
    if (!duFil.length) return [...messages];
    const dues = await reprisesDues(
      database,
      duFil.map(({ id }) => id),
    );
    const perdues = await inaccessibles(qui.ownerUserId, duFil);
    const reponses = new Map<string, Reponse>();
    for (const id of sansResultat) {
      const siennes = duFil.filter(
        ({ toolCallId, partage }) => toolCallId === id && !partage,
      );
      const [demande] = siennes;
      // Un fournisseur qui réemploie ses identifiants : rien ne dit de quel appel il s'agit.
      if (!demande || siennes.length > 1) continue;
      const partage = duFil.find(
        (autre) =>
          autre.partage &&
          autre.toolCallId === `${id}${PRIVATE_SHARE_CALL_SUFFIX}`,
      );
      // Le relais autorisé s'est arrêté pour demander le partage : c'est lui qui dit la suite.
      const quoi = demande.result?.error && partage ? partage : demande;
      const reponse = reponseDe(quoi, dues, perdues);
      reponses.set(
        id,
        // Le reçu d'une écriture Grist reste sur sa carte (#1175), comme dans tout le fil.
        quoi.result && estEcritureGrist(demande.outil)
          ? { content: RECU_GRIST_MASQUE }
          : reponse,
      );
    }
    if (!reponses.size) return [...messages];

    const dit = new Set<string>();
    const suite: (typeof messages)[number][] = [];
    for (let index = 0; index < lignes.length; index += 1) {
      const message = lignes[index];
      if (!message) continue;
      suite.push(message);
      if (message.role !== "assistant" || !message.toolCalls?.length) continue;
      // Les réponses qui suivent déjà l'appel, puis celles qui manquent, avant toute parole suivante.
      while (lignes[index + 1]?.role === "tool") {
        index += 1;
        const reponse = lignes[index];
        if (!reponse) break;
        const connue =
          reponse.toolCallId === undefined
            ? undefined
            : reponses.get(reponse.toolCallId);
        if (
          !connue ||
          !message.toolCalls.some((a) => a.id === reponse.toolCallId)
        ) {
          suite.push(reponse);
          continue;
        }
        if (dit.has(reponse.toolCallId as string)) continue;
        dit.add(reponse.toolCallId as string);
        const { error: _avant, ...garde } = reponse as typeof reponse & {
          error?: string;
        };
        suite.push({ ...garde, ...connue } as (typeof messages)[number]);
      }
      for (const { id } of message.toolCalls) {
        const connue = reponses.get(id);
        if (!connue || dit.has(id)) continue;
        dit.add(id);
        suite.push({
          id: `approval-state:${id}`,
          role: "tool",
          toolCallId: id,
          ...connue,
        } as unknown as (typeof messages)[number]);
      }
    }
    return suite;
  };
}

export type ResultatsDuFil = (
  qui: { ownerUserId: string; threadId: string },
  toolCallIds: readonly string[],
) => Promise<Record<string, string>>;

/**
 * Ce que l'écran lit d'une action faite, tant qu'une autre carte retient la reprise qui l'écrira dans
 * le fil (`GET /api/approvals/results`). C'est la réponse que le fil recevra pour cet appel, mot pour
 * mot et avec les mêmes masques, et rien d'autre : ni l'action, ni ses arguments, ni la demande.
 *
 * Seulement pour la personne qui a répondu, et tant que la conversation lui est ouverte : elle en est
 * membre aujourd'hui, et la conversation n'est pas supprimée. Sinon, rien, comme pour un appel sans
 * demande.
 *
 * Escouade (#1848) : une lecture Grist faite ne rend rien non plus. Sa demande ne garde pas
 * l'organisation lue : rien ne dit ici si la personne y a encore accès. L'étape dit que l'action est
 * autorisée et que son résultat s'affichera, et la reprise l'écrit dans le fil.
 */
export function createResultatsDuFil(
  database: Database,
  etat: EtatDesAppels,
): ResultatsDuFil {
  return async (qui, toolCallIds) => {
    const [ouverte] = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, qui.ownerUserId),
        ),
      )
      .where(
        and(
          isNull(channels.deletedAt),
          or(
            exists(
              database
                .select({ un: sql`1` })
                .from(channelThreads)
                .where(
                  and(
                    eq(channelThreads.channelId, channels.id),
                    eq(channelThreads.userId, qui.ownerUserId),
                    eq(channelThreads.threadId, qui.threadId),
                  ),
                ),
            ),
            exists(
              database
                .select({ un: sql`1` })
                .from(groupBotThreads)
                .where(
                  and(
                    eq(groupBotThreads.channelId, channels.id),
                    eq(groupBotThreads.ownerUserId, qui.ownerUserId),
                    eq(groupBotThreads.threadId, qui.threadId),
                  ),
                ),
            ),
          ),
        ),
      )
      .limit(1);
    if (!ouverte) return {};
    const lectures = await database
      .select({ id: approvalRequests.toolCallId })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, qui.ownerUserId),
          inArray(approvalRequests.toolCallId, [...toolCallIds]),
          isNotNull(approvalRequests.result),
          sql`${approvalRequests.action}->>'toolRef' like 'grist/%'`,
          sql`${approvalRequests.action}->>'toolRef' not in (${GRIST_ADD}, ${GRIST_UPDATE})`,
        ),
      );
    const tues = new Set(lectures.map(({ id }) => id));
    const lisibles = [...new Set(toolCallIds)].filter((id) => !tues.has(id));
    const lus: { role: string; toolCallId?: string; content?: string }[] =
      await etat(
        qui,
        lisibles.map((id) => ({
          id: `appel:${id}`,
          role: "assistant",
          toolCalls: [{ id }],
        })),
      );
    return Object.fromEntries(
      lus.flatMap(({ role, toolCallId, content }) =>
        role === "tool" && toolCallId && content !== undefined
          ? [[toolCallId, content]]
          : [],
      ),
    );
  };
}

/**
 * Les conversations telles qu'un tour du serveur les lit : chaque appel validé dit son état, dans le
 * fil relu comme dans l'instantané d'où repart une reprise.
 */
export function filsAvecEtat<
  P extends {
    getThreadMessages(params: { threadId: string; userId: string }): Promise<{
      messages: { id: string; role: string }[];
    }>;
  },
>(fils: P, etat: EtatDesAppels): P {
  return {
    ...fils,
    getThreadMessages: async (params: { threadId: string; userId: string }) => {
      const lu = await fils.getThreadMessages(params);
      return {
        ...lu,
        messages: await etat(
          { ownerUserId: params.userId, threadId: params.threadId },
          lu.messages,
        ),
      };
    },
    etatDesAppels: <M extends { id: string; role: string }>(params: {
      threadId: string;
      userId: string;
      messages: readonly M[];
      sauf: string;
    }) =>
      etat(
        { ownerUserId: params.userId, threadId: params.threadId },
        params.messages,
        params.sauf,
      ),
  };
}

/**
 * La demande de tour d'un navigateur, avec l'état de ses actions à valider : ce que le modèle lit et
 * ce que le fil garde sont alors la même chose. Rien si le corps n'est pas une demande de tour, que
 * le runtime refuse lui-même. Une base illisible fait échouer le tour : lancé sans savoir, il
 * pourrait refaire une action.
 */
export async function demandeAvecEtat(
  request: Request,
  qui: (request: Request) => Promise<{ id: string }>,
  etat: EtatDesAppels,
): Promise<Request | undefined> {
  let corps: unknown;
  try {
    corps = await request.clone().json();
  } catch {
    return;
  }
  if (typeof corps !== "object" || corps === null) return;
  const { threadId, messages } = corps as {
    threadId?: unknown;
    messages?: unknown;
  };
  if (typeof threadId !== "string" || !Array.isArray(messages)) return;
  if (!messages.some((message) => Array.isArray(message?.toolCalls))) return;
  const { id } = await qui(request);
  const suite = await etat({ ownerUserId: id, threadId }, messages);
  return new Request(request, {
    body: JSON.stringify({ ...corps, messages: suite }),
  });
}
