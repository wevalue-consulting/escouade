// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#83) : la chaîne qu'une relance depuis le navigateur reprend.
 *
 * Le navigateur nomme, dans ses `forwardedProps` (`REPRISE_PROP`), la demande de validation à
 * laquelle sa relance fait suite : une demande (`approval_requests`) ou la carte qu'il a répondue
 * (`person.decision`, voir `decision-waits.ts`). La chaîne est lue là où le serveur l'a gardée, et
 * seulement si la demande est à la même personne et dans la même conversation. Sinon la relance
 * ouvre une chaîne : jamais celle d'une autre personne, ni d'une autre conversation.
 */
import { and, eq } from "drizzle-orm";
import { estUneChaine, type LecteurDeReprise } from "../agents/chaine";
import type { Database } from "../db/client";
import { approvalRequests } from "../db/schema/approvals";
import { workItems } from "../db/schema/work";
import { DECISION_KIND } from "./decision-waits";

/** Au-delà, ce n'est pas un identifiant que ce serveur a donné. */
const LONGUEUR_MAX = 200;

export function lireChaineDeReprise(database: Database): LecteurDeReprise {
  return async ({ personneId, threadId, reprise }) => {
    if (!reprise || reprise.length > LONGUEUR_MAX) return undefined;
    const [demande] = await database
      .select({ action: approvalRequests.action })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.id, reprise),
          eq(approvalRequests.ownerUserId, personneId),
        ),
      )
      .limit(1);
    if (demande)
      return demande.action.threadId === threadId &&
        estUneChaine(demande.action.chaine)
        ? demande.action.chaine
        : undefined;
    // La carte répondue : gardée sous la conversation et l'appel (`keyOf` de decision-waits.ts).
    const [carte] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, DECISION_KIND),
          eq(workItems.key, `${threadId}:${reprise}`),
        ),
      )
      .limit(1);
    const payload = carte?.payload as Record<string, unknown> | undefined;
    if (
      !payload ||
      payload.actorId !== personneId ||
      payload.threadId !== threadId ||
      !estUneChaine(payload.chaine)
    )
      return undefined;
    return payload.chaine;
  };
}
