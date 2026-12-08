// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#505, spec 15 §1) : le sujet en cours d'une personne avec un collègue IA.
 *
 * Un sujet est une conversation de la personne avec ce collègue IA seul : un canal dont il est
 * l'unique collègue IA. Le sujet en cours est celui où la personne lui a écrit en dernier, hors
 * tâches confiées. C'est là que mène son adresse (`/bots/$agentId/conversation`), et là qu'arrive une
 * relance sans conversation (`ChannelStore.direct`).
 *
 * UN POINTEUR TENU PAR LE SERVEUR, pas l'heure du dernier message. Tout message écrit par le serveur
 * (tâche programmée, relance, relais, reprise après une validation) avance cette heure, et elle vient
 * du navigateur. Le pointeur (`agent_preferences.current_channel_id`, avec `current_channel_at` à
 * l'horloge du serveur) ne bouge que par {@link markCurrentSubject}, que seules les routes d'un geste
 * de la personne appellent : un message envoyé (écrit, ou dit pendant un appel vocal), un message mis
 * en attente, un sujet créé pour y écrire. La conversation qu'un formulaire de tâche programmée crée
 * n'en est pas un.
 *
 * UNE SEULE RÈGLE LE LIT, {@link currentSubjects}. La route de l'adresse et `direct()` passent par
 * {@link currentSubject}, qui la lit pour un collègue IA, et la barre de gauche par elle, pour tous
 * (#506) : elles ne peuvent pas désigner deux sujets différents.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  agentPreferences,
  botTasks,
  channelAgents,
  channelMemberships,
  channels,
} from "../db/schema";

/** Une connexion ou une transaction : `direct()` lit le sujet en cours sous son verrou. */
type Connection = Pick<Database, "select" | "selectDistinctOn" | "insert">;

/**
 * Un sujet : une conversation qui n'a que ce collègue IA, et qui n'est pas celle d'une tâche confiée.
 *
 * Le compte fait « seul » : un groupe a ce collègue IA aussi, avec d'autres. Une tâche confiée est
 * créée avec sa ligne `bot_tasks` dans la même transaction, donc une conversation sans elle n'est
 * jamais celle d'une tâche prise à moitié.
 */
const IS_SUBJECT = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1
  and not exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`;

/** La récence d'une conversation, comme la barre de gauche la lit (`ROSTER_ORDER`, sans l'épingle). */
const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;

/**
 * Le sujet en cours de cette personne avec ce collègue IA, ou null quand elle n'en a aucun.
 *
 * Le sujet que désigne le pointeur, s'il est encore un sujet de la personne : ni supprimé, ni
 * devenu autre chose. Sinon, le repli : sa conversation la plus récente avec ce collègue IA seul,
 * hors tâches confiées et hors conversations supprimées. Une conversation épinglée ne passe pas
 * avant une plus récente. Rien n'est écrit : sans pointeur, rien n'est repris en base.
 *
 * Ne lit pas le profil du collègue IA : pour un collègue IA supprimé, ou que la personne ne peut
 * plus utiliser, c'est encore son dernier sujet, qui s'ouvre en lecture.
 */
export async function currentSubject(
  connection: Connection,
  userId: string,
  agentId: string,
): Promise<string | null> {
  return (
    (await currentSubjects(connection, userId, agentId)).get(agentId) ?? null
  );
}

/**
 * Escouade (#506, spec 15 §3) : le sujet en cours de cette personne avec chacun de ses collègues IA,
 * en une lecture, pour la barre de gauche ; avec `agentId`, avec celui-là seulement. La même règle
 * que {@link currentSubject}, qui la lit d'ici : la barre, l'adresse et `direct()` ne peuvent pas
 * désigner deux sujets différents. Un collègue IA sans sujet n'est pas dans la table.
 */
export async function currentSubjects(
  connection: Connection,
  userId: string,
  agentId?: string,
): Promise<Map<string, string>> {
  const pointer = sql`(select ${agentPreferences.currentChannelId} from ${agentPreferences} where ${agentPreferences.userId} = ${userId} and ${agentPreferences.agentId} = ${channelAgents.agentId})`;
  const found = await connection
    .selectDistinctOn([channelAgents.agentId], {
      agentId: channelAgents.agentId,
      id: channels.id,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, userId),
      ),
    )
    .innerJoin(
      channelAgents,
      and(
        eq(channelAgents.channelId, channels.id),
        agentId === undefined ? undefined : eq(channelAgents.agentId, agentId),
      ),
    )
    .where(and(isNull(channels.deletedAt), IS_SUBJECT))
    // Par collègue IA, le pointeur d'abord, s'il désigne l'une de ces lignes ; sinon la plus récente.
    .orderBy(
      channelAgents.agentId,
      sql`(${channels.id} = ${pointer}) is true desc`,
      sql`${RECENCY} desc`,
      desc(channels.id),
    );
  return new Map(found.map((row) => [row.agentId, row.id]));
}

/**
 * La personne vient d'écrire dans cette conversation, ou de la créer : si c'est l'un de ses sujets,
 * il devient son sujet en cours avec ce collègue IA, à l'heure du serveur.
 *
 * Rien pour un groupe, une tâche confiée, une conversation supprimée ou dont elle n'est pas membre :
 * le pointeur ne se pose que sur un sujet. Rend vrai quand il est posé.
 *
 * Seul un message plus récent le déplace : deux envois presque simultanés dans deux sujets laissent
 * le pointeur sur le dernier, quel que soit l'ordre où leurs transactions se terminent.
 *
 * À n'appeler que pour un geste de la personne. Un tour du serveur (tâche programmée, relais,
 * relance, reprise après une validation, message d'une messagerie) ne l'appelle pas.
 */
export async function markCurrentSubject(
  connection: Connection,
  userId: string,
  channelId: string,
): Promise<boolean> {
  const [subject] = await connection
    .select({ agentId: channelAgents.agentId })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, userId),
      ),
    )
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .where(
      and(eq(channels.id, channelId), isNull(channels.deletedAt), IS_SUBJECT),
    )
    .limit(1);
  if (!subject) return false;
  await connection
    .insert(agentPreferences)
    .values({
      userId,
      agentId: subject.agentId,
      currentChannelId: channelId,
      currentChannelAt: sql`clock_timestamp()`,
    })
    .onConflictDoUpdate({
      target: [agentPreferences.userId, agentPreferences.agentId],
      set: {
        currentChannelId: sql`excluded.current_channel_id`,
        currentChannelAt: sql`excluded.current_channel_at`,
      },
      setWhere: sql`${agentPreferences.currentChannelAt} is null or ${agentPreferences.currentChannelAt} <= excluded.current_channel_at`,
    });
  return true;
}
