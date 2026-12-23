// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, isNull, not, or, type SQL, sql } from "drizzle-orm";
import { sourceThreadId } from "../agents/source-thread";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
} from "../db/schema";
import { groupBotThreads } from "../db/schema/group";
import { A_PLUSIEURS, EST_PARTAGEE } from "./apercu";

/*
 * Escouade (#1861) : UNE TÂCHE PROGRAMMÉE ET UN OBJECTIF NE PUBLIENT JAMAIS DANS UN GROUPE.
 *
 * Leur tour va dans le fil personnel de la personne, que l'écran d'un groupe ne montre pas : personne ne
 * lisait la réponse. Le serveur refuse donc un groupe quand on choisit la conversation. Ce qui en visait
 * déjà un s'arrête à son passage suivant, sans tour, et la personne choisit elle-même où il publie : rien
 * n'est ouvert ni déplacé à sa place.
 *
 * Une exécution qui attend déjà une réponse finit dans son fil. Tant qu'elle attend, il ne quitte pas le
 * groupe : l'exécution suivante redemanderait ailleurs la même action. Mais rien ne dit ici si sa demande
 * existe encore, et la personne doit garder une issue. Pour une tâche, elle passe outre sur la page :
 * l'exécution reste ouverte, dans son fil. Pour un objectif, elle le termine et en crée un autre : ses
 * exécutions se reprennent dans son fil du moment, donc le changer sous l'une d'elles la perdrait.
 */

/** Pour le modèle, quand il n'y a rien à lui proposer. La page a sa phrase (`group.direct_only`). */
export const REFUS_DU_GROUPE =
  "A routine or a goal never posts into a group conversation, so nothing was done. Ask the person which of their own conversations with you, outside any group, it should post into.";

/** Le même refus, avec les conversations à proposer. */
export const refusEtChoix = (conversations: string) =>
  `A routine or a goal never posts into a group conversation, so nothing was done. It can post into ${conversations}. Ask the person which one, offering each by its title, and pass the id of the one they choose as channelId.`;

/** Le même refus, quand la personne n'a aucune conversation à elle avec ce collègue IA. */
export const REFUS_SANS_AUTRE_CONVERSATION =
  "A routine or a goal never posts into a group conversation, so nothing was done. The person has no conversation with you alone yet. Ask them to start one with you, and to ask again there.";

/** À la place des titres, quand une autre personne peut lire la réponse ({@link seuleALire}). */
export const SANS_TITRES =
  "Other people may read this conversation, so the person's own conversations are not listed here. Ask them to ask you again in their own conversation with you, or to start one.";

/** Le même refus d'un groupe, sans nommer aucune conversation. */
export const REFUS_A_PLUSIEURS = `A routine or a goal never posts into a group conversation, so nothing was done. ${SANS_TITRES}`;

/** Pour le modèle : aucun de ses outils ne change la conversation d'un objectif. */
export const OBJECTIF_DE_GROUPE =
  "This goal posts into a group conversation, so it doesn't run. Only the person can change that: they open it on the Bot's Goals page and choose where it posts.";

/**
 * L'historique d'un passage arrêté pour cette raison. C'est aussi ce qui distingue une pause posée par
 * cette règle d'une pause voulue par la personne : changer ces phrases demande de relire les anciennes.
 */
export const AVIS_DU_GROUPE = {
  routine: "Cette tâche visait un groupe. Choisissez où elle publie.",
  goal: "Cet objectif visait un groupe. Choisissez où il publie.",
};

const dontElleEstMembre = (ownerUserId: string) =>
  sql`exists (select 1 from ${channelMemberships} where ${channelMemberships.channelId} = ${channels.id} and ${channelMemberships.userId} = ${ownerUserId})`;

/**
 * La conversation est un groupe de cette personne, maintenant. Une conversation supprimée, ou qu'elle a
 * quittée, n'en est pas un : son passage est sauté pour cette autre raison.
 */
export async function estUnGroupe(
  connection: Pick<Database, "select">,
  ownerUserId: string,
  channelId: string,
): Promise<boolean> {
  const [row] = await connection
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        isNull(channels.deletedAt),
        dontElleEstMembre(ownerUserId),
        EST_PARTAGEE,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** La personne et ce collègue IA sont-ils ensemble dans un groupe ? */
export async function partagentUnGroupe(
  connection: Pick<Database, "select">,
  ownerUserId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = await connection
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        isNull(channels.deletedAt),
        dontElleEstMembre(ownerUserId),
        sql`exists (select 1 from ${channelAgents} where ${channelAgents.channelId} = ${channels.id} and ${channelAgents.agentId} = ${agentId})`,
        EST_PARTAGEE,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * La personne est-elle seule à lire la conversation d'où vient ce tour ? Les titres de ses autres
 * conversations ne se donnent au modèle qu'à cette condition : sa réponse pourrait les dire. L'accord donné
 * pour ses réponses ne vaut pas pour eux. Un relais garde le fil d'origine (`sourceThreadId`).
 *
 * Le doute vaut « à plusieurs » : le fil d'un collègue IA dans un groupe qu'elle a quitté, ou un fil inconnu
 * dès qu'elle partage une conversation avec quelqu'un.
 */
export async function seuleALire(
  connection: Pick<Database, "select">,
  ownerUserId: string,
  threadId: string | undefined,
): Promise<boolean> {
  const fil = sourceThreadId() ?? threadId ?? "";
  const aCeFil = sql<boolean>`(exists (select 1 from ${channelThreads} where ${channelThreads.channelId} = ${channels.id} and ${channelThreads.userId} = ${ownerUserId} and ${channelThreads.threadId} = ${fil}) or exists (select 1 from ${groupBotThreads} where ${groupBotThreads.channelId} = ${channels.id} and ${groupBotThreads.ownerUserId} = ${ownerUserId} and ${groupBotThreads.threadId} = ${fil}))`;
  const laSienne = and(
    isNull(channels.deletedAt),
    dontElleEstMembre(ownerUserId),
  );
  const existe = async (condition: SQL | undefined) =>
    (
      await connection
        .select({ id: channels.id })
        .from(channels)
        .where(condition)
        .limit(1)
    ).length > 0;
  if (await existe(and(aCeFil, laSienne, not(A_PLUSIEURS)))) return true;
  return !(await existe(or(aCeFil, and(laSienne, A_PLUSIEURS))));
}
