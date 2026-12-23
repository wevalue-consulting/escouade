// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { APERCU_NON_PARTAGE } from "@openbot/shared/conversation-title";
import { sql } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import { channelAgents, channelMemberships, channels } from "../db/schema";
import type { ChannelStore } from "./routes";

/*
 * Escouade (#1859) : L'APERÇU D'UN GROUPE.
 *
 * Le dernier message d'une conversation est commun à tous ses membres : la barre, l'avis du
 * navigateur et le titre provisoire le lisent. Il suit donc la règle de partage des réponses. Son
 * texte n'y est écrit que si l'appelant dit que tout le groupe le lit déjà (`partage`) : publié par
 * une personne, partagé avec son accord, ou une phrase fixe. Sinon, l'aperçu est la phrase neutre.
 *
 * FERMÉ PAR DÉFAUT : un appelant qui ne dit rien donne la phrase neutre. Dans sa conversation
 * directe, la personne lit l'aperçu tel qu'il est. Un groupe, lui, reste un groupe : ce qui n'y est
 * pas partagé ne se relit pas, même quand il n'y reste qu'une personne.
 */

/** Une source déjà lue par tout le groupe. Les messages du groupe portent ce préfixe depuis toujours. */
const DU_GROUPE = "group:";
export const sourceDuGroupe = (id: string) =>
  id.startsWith(DU_GROUPE) ? id : `${DU_GROUPE}${id}`;

/** La source telle qu'elle est écrite : le préfixe du groupe ne vient que de `partage`, jamais de l'appelant. */
export const sourceEcrite = (source: { id: string; partage?: true }) =>
  source.partage
    ? sourceDuGroupe(source.id)
    : source.id.startsWith(DU_GROUPE)
      ? `non-partage:${source.id}`
      : source.id;

/** La conversation de la ligne lue a plus d'un membre. */
export const A_PLUSIEURS = sql<boolean>`((select count(*) from ${channelMemberships} where ${channelMemberships.channelId} = ${channels.id}) > 1)`;

/** La conversation a plusieurs collègues IA : c'est un groupe, où une personne peut en ajouter d'autres. */
export const EST_UN_GROUPE = sql<boolean>`((select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) > 1)`;

/** Un groupe : plusieurs collègues IA, ou plusieurs personnes. Le contraire d'une conversation directe. */
export const EST_PARTAGEE = sql<boolean>`(${A_PLUSIEURS} or ${EST_UN_GROUPE})`;

/**
 * L'aperçu tel qu'un membre le lit, relu par la même règle : un aperçu enregistré avant elle, ou
 * quand la personne était encore seule, ne se montre que s'il vient du groupe. Le nombre de
 * personnes ne suffit pas à le rendre lisible : dans un groupe, il a pu être écrit à plusieurs.
 */
export const apercuLu = sql<
  string | null
>`case when ${channels.lastMessage} is null or starts_with(coalesce(${channels.lastMessageSourceId}, ''), ${DU_GROUPE}::text) or not ${EST_PARTAGEE} then ${channels.lastMessage} else ${APERCU_NON_PARTAGE}::text end`;

/**
 * Le résumé du modèle, qui sert de titre. À plusieurs, il n'est pas montré : le titre est celui qu'une
 * personne a donné, sinon les premiers mots publiés.
 */
export const resumeLu = sql<
  string | null
>`case when ${A_PLUSIEURS} then null else ${channels.summary} end`;

/**
 * Ce qu'un groupe publie dans son fil : le message d'une personne, ou une réponse une fois passée par
 * l'accord de partage (`group.ts`, `shareGate`). Le groupe le lit déjà : l'aperçu le montre.
 */
export function activiteDuGroupe(
  channelStore: Pick<ChannelStore, "recordActivity">,
  actorFor: (userId: string) => Promise<AgentActor>,
) {
  return async (
    turn: { ownerUserId: string; channelId: string },
    agentId: string | null,
    text: string,
    sourceId: string,
  ): Promise<void> =>
    channelStore.recordActivity(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      { text, agentId, at: new Date() },
      { id: sourceId, partage: true },
    );
}
