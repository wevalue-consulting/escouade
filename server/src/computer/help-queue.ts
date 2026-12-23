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
import { currentApprovalContext } from "../approvals/types";
import type { Database } from "../db/client";
import { workItems } from "../db/schema";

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

export const createVeiller =
  (database: Database): Veiller =>
  async (demande) => {
    const id = crypto.randomUUID();
    const threadId = currentApprovalContext()?.threadId;
    await database.insert(workItems).values({
      kind: HELP_WATCH_KIND,
      key: id,
      payload: {
        ...demande,
        depuis: Date.now(),
        ...(threadId ? { threadId } : {}),
      },
    });
    return id;
  };
