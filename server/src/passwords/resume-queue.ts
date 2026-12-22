// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1856) : la ligne de file d'un tour qui attendait une connexion à un site. La boucle qui
 * la prend est dans `resume-sweep.ts` ; `tasks/state.ts` la lit aussi, d'où ce fichier à part.
 */
import type { AuditTransaction } from "../audit";
import { workItems } from "../db/schema";
import type { SignInRequestRecord } from "./types";

export const SIGN_IN_RESUME_KIND = "sign-in.resume";

/** Une reprise ne se tente qu'une fois : le tour qu'elle relance a pu agir. */
export const SIGN_IN_RESUME_ATTEMPTS = 1;

/**
 * Met en file la reprise d'une demande close, sur la transaction qui la clôt. Une demande ouverte
 * par l'écran de conversation n'a pas de suite : c'est l'écran qui lit le résultat. La ligne ne porte
 * que la personne et la demande.
 */
export async function mettreEnFileLaReprise(
  request: SignInRequestRecord,
  transaction: AuditTransaction,
): Promise<void> {
  if (!request.continuation) return;
  await transaction
    .insert(workItems)
    .values({
      kind: SIGN_IN_RESUME_KIND,
      key: request.id,
      payload: { ownerUserId: request.ownerUserId, requestId: request.id },
    })
    .onConflictDoNothing();
}
