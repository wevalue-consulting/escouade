// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { channels } from "../db/schema";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import { EST_PARTAGEE } from "./apercu";

/*
 * Escouade (#1861) : UNE TÂCHE PROGRAMMÉE ET UN OBJECTIF NE PUBLIENT JAMAIS DANS UN GROUPE.
 *
 * Leur tour va dans le fil personnel de la personne, que l'écran d'un groupe ne montre pas : personne
 * ne lirait la réponse. Ils publient donc dans sa conversation directe avec le collègue IA.
 *
 * La règle se juge deux fois : quand on choisit la conversation, et à chaque passage, car une
 * conversation directe devient un groupe quand une personne y arrive. Le premier passage qui trouve un
 * groupe déplace la tâche ou l'objectif, et le dit une fois, dans le fil où la réponse arrive.
 */

/** Pour le modèle, qui peut proposer autre chose. La page a sa phrase (`group.direct_only`). */
export const refusDuGroupe = (quoi: "routine" | "goal") =>
  `A ${quoi} never posts into a group conversation. Leave channelId out and it posts into the person's direct conversation with you, and tell them so.`;

/** Ajouté à la réponse de l'outil quand la demande vient d'un groupe. */
export const ditesLeALaPersonne = (quoi: "routine" | "goal") =>
  `This was asked in a group, and a ${quoi} never posts into a group: it posts into the person's direct conversation with you. Tell them so.`;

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

const AVIS = {
  routine:
    "Cette tâche programmée visait une conversation de groupe. Elle publie désormais ici : une tâche programmée ne publie jamais dans un groupe.",
  goal: "Cet objectif visait une conversation de groupe. Ses réponses arrivent désormais ici : un objectif ne publie jamais dans un groupe.",
};

/**
 * Écrit l'avis dans le fil. À appeler avant le tour, puis après (`dernier`) : le fil d'une
 * conversation neuve n'existe qu'une fois le tour commencé. L'identifiant de l'avis ne l'y laisse
 * entrer qu'une fois. Si le fil n'existe toujours pas (le tour a été refusé avant de commencer),
 * l'avis va dans la liste des conversations, par `sinon`. Un échec se lit au journal et n'arrête pas
 * le passage.
 */
export function avisHorsDuGroupe(
  quoi: "routine" | "goal",
  ou: { id: string; ownerUserId: string; agentId: string; threadId: string },
  ecrire: ((line: DeadlineLine) => Promise<void>) | undefined,
  sinon: (text: string) => Promise<void>,
): (dernier?: boolean) => Promise<void> {
  return async (dernier = false) => {
    try {
      try {
        if (!ecrire) throw new ThreadNotFoundError(ou.threadId);
        await ecrire({
          ownerUserId: ou.ownerUserId,
          agentId: ou.agentId,
          threadId: ou.threadId,
          id: `${quoi}:${ou.id}:hors-du-groupe`,
          text: AVIS[quoi],
        });
      } catch (error) {
        if (!(error instanceof ThreadNotFoundError)) throw error;
        if (!dernier) return;
        await sinon(AVIS[quoi]);
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          type: `${quoi}-group-notice-unrecorded`,
          id: ou.id,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
}
