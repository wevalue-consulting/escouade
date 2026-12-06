// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { DECISION_KIND } from "../../src/approvals/decision-waits";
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

/**
 * Escouade (#355) : les demandes de ces personnes retirées sans décision. Un retrait
 * (`withdrawPending`, `approvals/store.ts`) ferme la demande (`decidedAt`, `status` « denied ») sans
 * remplir `decision`, et met lui aussi une reprise en file, sous la même clé : {@link
 * demandesTranchees} ne la voit pas. Une demande ne reçoit `decidedAt` sans `decision` que par un
 * retrait.
 *
 * Les fichiers de Docs et de Fichiers n'en ont aucune, et leur `afterAll` le vérifie : leurs seules
 * demandes sont des créations et des dépôts, toujours soumis (`alwaysAsk`, politique `safety`), et
 * aucun retrait ne vise cette politique. Couper « Demander avant les modifications » ne retire que
 * les demandes de la politique `default`, une règle « autoriser » que celles de `default` ou d'une
 * règle personnelle (`approvals/service.ts`), et le retrait d'un sous-agent ne met rien en file
 * (`resume: false`). Un fichier qui en viendrait à retirer une demande verrait donc ce contrôle
 * rougir, et devrait relire et retirer aussi sa reprise.
 */
export async function demandesRetirees(
  database: Database,
  people: string[],
): Promise<string[]> {
  const rows = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        inArray(approvalRequests.ownerUserId, people),
        isNull(approvalRequests.decision),
        isNotNull(approvalRequests.decidedAt),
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

/**
 * Escouade (#375) : les éléments de la file qui attendent une personne, ou qui reprennent après
 * elle. La boucle de reprise prend les reprises (`approval.resume`) une à une, la plus ancienne
 * d'abord, quel que soit leur propriétaire : une reprise laissée par un fichier passe avant celles
 * du fichier suivant. Une question (`person.question`), sa réponse en file (`person.response`) et une
 * carte en attente (`person.decision`) restent, elles, comptées dans ce que la personne a à faire.
 */
export const FILE_DES_PERSONNES = [
  "approval.resume",
  "person.response",
  "person.question",
  DECISION_KIND,
] as const;

/**
 * Escouade (#375) : ce qu'un fichier laisse dans la file pour ses personnes, fini ou non, en
 * « type clé ». Une reprise porte la personne dans `payload.ownerUserId`, une question ou une carte
 * dans `payload.actorId` ; une reprise se retrouve aussi par sa clé, l'identifiant de sa demande.
 * À appeler à la fin de l'`afterAll`, après le nettoyage et avant la fermeture du pool, avec les
 * demandes relues avant la suppression des personnes : la liste attendue est vide.
 */
export async function laisseEnFile(
  database: Database,
  people: string[],
  demandes: string[] = [],
): Promise<string[]> {
  const theirs: SQL[] = [];
  if (people.length > 0)
    theirs.push(
      inArray(sql<string>`${workItems.payload} ->> 'ownerUserId'`, people),
      inArray(sql<string>`${workItems.payload} ->> 'actorId'`, people),
    );
  if (demandes.length > 0)
    theirs.push(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(workItems.key, demandes),
      ) as SQL,
    );
  if (theirs.length === 0) return [];
  const rows = await database
    .select({ kind: workItems.kind, key: workItems.key })
    .from(workItems)
    .where(
      and(inArray(workItems.kind, [...FILE_DES_PERSONNES]), or(...theirs)),
    );
  return rows.map((row) => `${row.kind} ${row.key}`).sort();
}
