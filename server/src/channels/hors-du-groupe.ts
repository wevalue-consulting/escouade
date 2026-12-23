// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  routineRuns,
  routines,
} from "../db/schema";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import { EST_PARTAGEE } from "./apercu";
import type { ChannelStore } from "./routes";
import { MAX_TITLE_GRAPHEMES, plainLine } from "./text";

/*
 * Escouade (#1861) : UNE TÂCHE PROGRAMMÉE ET UN OBJECTIF NE PUBLIENT JAMAIS DANS UN GROUPE.
 *
 * Leur tour va dans le fil personnel de la personne, que l'écran d'un groupe ne montre pas : personne
 * ne lirait la réponse. Ils publient donc dans une conversation à elle seule avec le collègue IA.
 *
 * La règle se juge quand on choisit la conversation, et à chaque passage, pour ce qui visait déjà un
 * groupe. Le premier passage qui en trouve un déplace la tâche ou l'objectif.
 *
 * TOUJOURS UNE CONVERSATION NEUVE, jamais une conversation qui existe déjà. Ce que la personne a permis
 * et ce qui a été lu sont rangés par fil : un fil neuf n'en porte rien, et ce qui redemandait redemande
 * encore, sans liste à tenir ici.
 */

export type Travail = "routine" | "goal";
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Pour le modèle, qui peut proposer autre chose. La page a sa phrase (`group.direct_only`). */
export const REFUS_DU_GROUPE =
  "A routine or a goal never posts into a group conversation. Pass the id of a conversation this person has with you alone, or leave channelId out: asked for in a group, it posts into a new conversation between the person and you.";

/** Le même refus quand on change une tâche : omettre `channelId` ne la déplace pas. */
export const REFUS_AU_CHANGEMENT =
  "A routine never posts into a group conversation. Pass the id of a conversation this person has with you alone, or leave channelId out to keep the one it posts into now.";

/** Ajouté à la réponse de l'outil quand le serveur a ouvert une conversation pour ce travail. */
export const ditesLeALaPersonne = (quoi: Travail) =>
  `A ${quoi} never posts into a group: this one posts into a new conversation between the person and you, which carries its name. What they allowed only for another conversation does not count there. Tell them so.`;

/** La conversation est-elle un groupe, maintenant ? Une conversation disparue n'en est pas un. */
export async function estPartagee(
  connection: Pick<Database, "select">,
  channelId: string,
): Promise<boolean> {
  const [row] = await connection
    .select({ partagee: EST_PARTAGEE })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  return row?.partagee ?? false;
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
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, ownerUserId),
      ),
    )
    .innerJoin(
      channelAgents,
      and(
        eq(channelAgents.channelId, channels.id),
        eq(channelAgents.agentId, agentId),
      ),
    )
    .where(and(isNull(channels.deletedAt), sql`${EST_PARTAGEE}`))
    .limit(1);
  return Boolean(row);
}

/**
 * Ouvre la conversation d'un travail, en deux temps : la personne est lue d'abord, puis la conversation
 * est créée dans la transaction de l'appelant, avec ce qui la désigne ou pas du tout. Lire la personne
 * dans la transaction prendrait une seconde connexion au même bassin.
 */
export type OuvrirHorsDuGroupe = (
  ownerUserId: string,
  agentId: string,
) => Promise<
  (
    transaction: Transaction,
    travail: {
      /** Le nom de la tâche ou de l'objectif, que porte la conversation. */
      nom?: string | null;
      /** Le travail qui quitte un groupe. Absent quand il ne fait que commencer. */
      deplace?: { quoi: Travail; id: string };
    },
  ) => Promise<{ id: string; threadId: string }>
>;

/** L'identifiant de la conversation retient qu'elle a été ouverte pour ce travail-là, qui quittait un groupe. */
const prefixe = (quoi: Travail, id: string) => `channel_${quoi}_${id}_`;
export const aQuitteUnGroupe = (quoi: Travail, id: string, channelId: string) =>
  channelId.startsWith(prefixe(quoi, id));

export function createOuvertureHorsDuGroupe(
  channelStore: Pick<ChannelStore, "create">,
  actorFor: (ownerUserId: string) => Promise<AgentActor>,
): OuvrirHorsDuGroupe {
  return async (ownerUserId, agentId) => {
    const actor = await actorFor(ownerUserId);
    return async (transaction, { nom, deplace }) => {
      const { id, threadId } = await channelStore.create(
        actor,
        [agentId],
        transaction,
        undefined,
        deplace
          ? `${prefixe(deplace.quoi, deplace.id)}${crypto.randomUUID()}`
          : undefined,
      );
      const title = nom ? plainLine(nom, MAX_TITLE_GRAPHEMES) : "";
      if (title)
        await transaction
          .update(channels)
          .set({ title })
          .where(eq(channels.id, id));
      return { id, threadId };
    };
  };
}

const NEUVE =
  "Cette conversation est neuve : ce que vous avez permis seulement pour une autre conversation n'y vaut pas.";
const AVIS = {
  routine: `Cette tâche programmée visait une conversation de groupe. Elle publie désormais ici : une tâche programmée ne publie jamais dans un groupe. ${NEUVE}`,
  goal: `Cet objectif visait une conversation de groupe. Ses réponses arrivent désormais ici : un objectif ne publie jamais dans un groupe. ${NEUVE}`,
};

/**
 * Dit dans la conversation d'où vient ce travail. À appeler après chaque tour : le fil d'une
 * conversation neuve n'existe qu'une fois un tour commencé, et celui-ci a pu être refusé avant, ou le
 * serveur s'arrêter. L'identifiant de l'avis ne l'y laisse entrer qu'une fois. Un échec se lit au
 * journal et n'arrête rien.
 */
export async function direDOuIlVient(
  quoi: Travail,
  ou: {
    id: string;
    ownerUserId: string;
    agentId: string;
    channelId: string;
    threadId: string;
  },
  ecrire: ((line: DeadlineLine) => Promise<void>) | undefined,
): Promise<void> {
  if (!ecrire || !aQuitteUnGroupe(quoi, ou.id, ou.channelId)) return;
  try {
    await ecrire({
      ownerUserId: ou.ownerUserId,
      agentId: ou.agentId,
      threadId: ou.threadId,
      id: `${ou.channelId}:hors-du-groupe`,
      text: AVIS[quoi],
    });
  } catch (error) {
    if (error instanceof ThreadNotFoundError) return;
    console.error(
      JSON.stringify({
        type: `${quoi}-group-notice-unrecorded`,
        id: ou.id,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/**
 * Dans l'historique d'un passage resté dans le groupe. Une exécution y attend une réponse, ou y tourne :
 * une conversation neuve ne verrait pas sa demande, et la même action serait demandée deux fois.
 */
export const RESTE_DANS_LE_GROUPE = {
  routine:
    "Cette tâche vise encore un groupe, qui n'affiche pas sa réponse, car une exécution précédente n'est pas finie. Si elle vous attend, répondez à sa demande : la suivante publiera dans une conversation à vous.",
  goal: "Cet objectif vise encore un groupe, qui n'affiche pas sa réponse, car une exécution précédente n'est pas finie. Si elle vous attend, répondez à sa demande : la suivante publiera dans une conversation à vous.",
};

/** Dans l'historique d'un passage qui attendait dans le groupe, et y a fini. */
export const FINIE_DANS_LE_GROUPE =
  "Cette exécution a fini dans un groupe, qui n'affiche pas sa réponse. La suivante publiera dans une conversation à vous.";

/**
 * Ce que l'historique garde d'un passage de tâche repris, puis réussi : rien, ou
 * {@link FINIE_DANS_LE_GROUPE}. Une expression pour `set`, sur `routine_runs`.
 */
export const raisonDuPassageRepris = sql<
  string | null
>`case when exists (select 1 from ${routines} inner join ${channels} on ${channels.id} = ${routines.channelId} where ${routines.id} = ${routineRuns.routineId} and ${EST_PARTAGEE}) then ${FINIE_DANS_LE_GROUPE}::text end`;

export const PAS_DE_CONVERSATION = {
  routine:
    "Une tâche programmée ne publie jamais dans un groupe, et sa conversation n'a pas pu s'ouvrir.",
  goal: "Un objectif ne publie jamais dans un groupe, et sa conversation n'a pas pu s'ouvrir.",
};
