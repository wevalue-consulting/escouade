// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2021) : UNE TÂCHE PROGRAMMÉE ARRÊTÉE SUR UN COMPTE À CONNECTER ATTEND LA PERSONNE.
 *
 * L'appel était refusé, le collègue IA le disait, et le passage se lisait « Exécutée » sans avoir rien
 * fait. Le tour s'arrête maintenant sur ce refus, comme sur une validation. Une veille
 * (`connexion-reprise.ts`) regarde si la personne a connecté le compte, puis le tour reprend.
 *
 * Seulement pour un passage de tâche programmée. Dans une conversation, la carte « Connecter » reste, et
 * la personne est là pour continuer. Un relais, un sous-agent ou un objectif gardent le refus.
 */
import {
  type ConnectPrompt,
  readConnectPrompt,
} from "@openbot/shared/connect-prompt";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import { sourceThreadId } from "../agents/source-thread";
import { currentApprovalContext } from "../approvals/types";
import type { AuditInitiator } from "../audit";
import type { Database } from "../db/client";
import { routines, workItems } from "../db/schema";

export const APP_WATCH_KIND = "app-connection.watch";
export const APP_RESUME_KIND = "app-connection.resume";

/** Le refus d'un appel que la personne peut lever elle-même, en connectant son compte. */
function compteAConnecter(error: unknown): ConnectPrompt | null {
  const refus = readConnectPrompt(error instanceof Error ? error.message : "");
  // Un compte partagé se connecte par un administrateur : la personne n'y peut rien.
  return refus && refus.reason !== "shared" && refus.reason !== "access"
    ? refus
    : null;
}

export const enAttenteDuCompte = ({ title, reason }: ConnectPrompt) =>
  reason === "reconnect"
    ? `J'ai besoin de votre compte ${title}, dont l'accès a pris fin. Reconnectez-le dans Connexions, et je reprendrai mon travail.`
    : `J'ai besoin de votre compte ${title}, qui n'est pas connecté. Connectez-le dans Connexions, et je reprendrai mon travail.`;

/**
 * La suspension du tour pour ce refus, sa veille déjà écrite. Rien quand le refus n'est pas celui d'un
 * compte à connecter, ou que le tour n'est pas un passage de tâche programmée de cette personne.
 *
 * `depuis` est l'heure où l'appel est parti : seule une connexion faite après relance le tour. Un compte
 * qui se lit connecté et que l'application refuse toujours ne le relance donc jamais en boucle.
 *
 * `origine` est le fil où les outils ont été préparés (`sourceThreadId`). Celui d'un sous-agent n'est pas
 * le sien : son attente ne serait celle d'aucun passage.
 */
export type AttendreLaConnexion = (
  error: unknown,
  depuis: Date,
  origine?: string,
) => Promise<HeadlessToolSuspension | null>;

export function createAttendreLaConnexion(
  database: Database,
  tour: {
    ownerUserId: string;
    botId: string;
    initiator: AuditInitiator | undefined;
  },
): AttendreLaConnexion {
  const { ownerUserId, botId, initiator } = tour;
  return async (error, depuis, origine) => {
    const contexte = currentApprovalContext();
    if (initiator?.kind !== "routine" || !contexte) return null;
    const fil = sourceThreadId() ?? origine;
    if (fil && fil !== contexte.threadId) return null;
    const refus = compteAConnecter(error);
    if (!refus) return null;
    // Une relance ou un point de suivi porte aussi ce genre, sans passage à reprendre.
    const [tache] = await database
      .select({ id: routines.id })
      .from(routines)
      .where(
        and(
          eq(routines.id, initiator.id),
          eq(routines.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!tache) return null;
    const { serverId, title } = refus;
    const appConnectionWaitId = crypto.randomUUID();
    await database.insert(workItems).values({
      kind: APP_WATCH_KIND,
      key: appConnectionWaitId,
      payload: {
        ownerUserId,
        botId,
        serverId,
        title,
        depuis: depuis.toISOString(),
      },
    });
    return new HeadlessToolSuspension(enAttenteDuCompte(refus), {
      kind: "app_connection",
      botId,
      serverId,
      appConnectionWaitId,
      continuation: contexte,
    });
  };
}
