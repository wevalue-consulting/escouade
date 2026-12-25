// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2238) : le jour des messages d'une conversation reprise un autre jour.
 *
 * POURQUOI. L'historique part au modèle sans ses dates, et les consignes donnent celle du jour pour tout
 * ce qui est relatif (`todayGuidance`). « Demain », écrit la veille, était donc compté depuis
 * aujourd'hui. Mesuré le 25/12/2026 sur un petit modèle : 37 échéances fausses sur 38 sans ce jour,
 * aucune sur 40 avec (chiffres sur l'issue).
 *
 * Chaque message de la personne qui n'est pas d'aujourd'hui le dit, devant son texte, dans ce que lit
 * le modèle seulement : rien n'est écrit dans la conversation. Le jour est celui du premier tour qui
 * porte ce message (`local_thread_runs`), dans le fuseau de la personne. Un message sans tour connu ne
 * reçoit rien.
 */
import type { Message } from "@ag-ui/client";
import { dayIn } from "@openbot/shared/bot-prompt";
import { eq, min, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { localThreadRuns } from "../db/schema";

/** Le moment où chaque message a été envoyé, par identifiant. */
export type MomentsDesMessages = ReadonlyMap<string, Date>;

/**
 * Les moments des messages d'un fil, ou rien quand il a commencé aujourd'hui (`memeJour`) : la seule
 * lecture est alors celle de son premier tour, par l'index, sans ouvrir ses évènements.
 */
export async function momentsDesMessages(
  database: Database,
  threadId: string,
  memeJour: (moment: Date) => boolean,
): Promise<MomentsDesMessages> {
  const duFil = eq(localThreadRuns.threadId, threadId);
  const [premier] = await database
    .select({ moment: min(localThreadRuns.createdAt) })
    .from(localThreadRuns)
    .where(duFil);
  if (!premier?.moment || memeJour(premier.moment)) return new Map();
  const tours = await database
    .select({
      moment: localThreadRuns.createdAt,
      ids: sql<unknown>`jsonb_path_query_array(${localThreadRuns.events}, '$[*] ? (@.type == "RUN_STARTED").input.messages[*].id')`,
    })
    .from(localThreadRuns)
    .where(duFil)
    .orderBy(localThreadRuns.createdAt);
  const moments = new Map<string, Date>();
  for (const { moment, ids } of tours)
    for (const id of Array.isArray(ids) ? ids : [])
      if (typeof id === "string" && !moments.has(id)) moments.set(id, moment);
  return moments;
}

const jourDe = (moment: Date, timeZone?: string) =>
  dayIn(moment, timeZone ?? "UTC") ?? dayIn(moment, "UTC");

/** `true` quand ce moment tombe aujourd'hui, dans le fuseau de la personne, sinon en UTC. */
export const estAujourdhui =
  (maintenant: Date, timeZone?: string) => (moment: Date) =>
    jourDe(moment, timeZone)?.date === jourDe(maintenant, timeZone)?.date;

/** Les messages de la personne, précédés de leur jour quand ce n'est pas aujourd'hui. */
export function avecLeurJour(
  messages: Message[],
  moments: MomentsDesMessages,
  maintenant: Date,
  timeZone?: string,
): Message[] {
  if (moments.size === 0) return messages;
  const aujourdhui = estAujourdhui(maintenant, timeZone);
  let dernier: string | undefined;
  return messages.map((message) => {
    const moment = message.role === "user" && moments.get(message.id);
    if (!moment || aujourdhui(moment)) return message;
    const jour = jourDe(moment, timeZone);
    if (!jour) return message;
    // La règle entière une fois par jour : une longue conversation ne la répète pas à chaque message.
    const note =
      jour.date === dernier
        ? `[sent on ${jour.day} ${jour.date}, not today]`
        : `[sent on ${jour.day} ${jour.date}, not today: a word such as "tomorrow" in this message, in the answer to it or in the other messages of that day counts from that day]`;
    dernier = jour.date;
    return {
      ...message,
      content:
        typeof message.content === "string"
          ? `${note}\n\n${message.content}`
          : [{ type: "text", text: note }, ...(message.content ?? [])],
    } as Message;
  });
}
