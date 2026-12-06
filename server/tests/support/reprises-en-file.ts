// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Database } from "../../src/db/client";
import { approvalRequests, workItems } from "../../src/db/schema";

/**
 * Escouade (#327) : les reprises (`approval.resume`) qu'un fichier de tests a mises en file.
 *
 * Chaque décision d'une personne sur une demande de validation (`service.decide`) met en file une
 * reprise, dont la clé est l'identifiant de la demande (`approvals/store.ts`). Un fichier qui reprend
 * l'action lui-même (`service.resume`) doit retirer ces éléments : sinon la file garde des reprises
 * qui ne mènent plus à rien, et une autre suite les prend avant les siennes
 * (`tasks-connected-apps.integration.test.ts`, revue de la PR 318).
 *
 * Elles se retrouvent ici par les demandes que les personnes du fichier ont tranchées, pas par le
 * contenu de l'élément : la vérification ne dépend pas du filtre qui les retire. À lire avant de
 * supprimer les personnes, dont les demandes partent avec elles.
 */
export async function demandesTranchees(
  database: Database,
  people: string[],
): Promise<string[]> {
  const rows = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        inArray(approvalRequests.ownerUserId, people),
        isNotNull(approvalRequests.decision),
      ),
    );
  return rows.map((row) => row.id).sort();
}

/** Les reprises encore en file pour ces demandes, par leur clé. */
export async function reprisesEnFile(
  database: Database,
  demandes: string[],
): Promise<string[]> {
  if (demandes.length === 0) return [];
  const rows = await database
    .select({ key: workItems.key })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(workItems.key, demandes),
      ),
    );
  return rows.map((row) => row.key).sort();
}
