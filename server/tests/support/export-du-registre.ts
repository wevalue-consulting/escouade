// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type AuditEventQuery,
  type AuditExportSummary,
  type AuditReader,
  auditExportStream,
} from "../../src/audit";

/**
 * Escouade (#549) : le fichier qu'un export du registre donne, par le flux que lit la route
 * (`auditExportStream`), et le nombre de lignes qu'il a inscrit à sa fin. Pour les suites qui
 * vérifient ce qu'un export contient (le filtre d'un collègue IA, les secrets masqués).
 */
export async function exporterLeRegistre(
  reader: AuditReader,
  query: AuditEventQuery,
): Promise<{ csv: string; rows: number }> {
  const fin: { resume?: AuditExportSummary } = {};
  const csv = await new Response(
    auditExportStream(reader, query, {
      onEnd: async (resume) => {
        fin.resume = resume;
      },
    }),
  ).text();
  if (!fin.resume?.complete) throw new Error("L'export ne s'est pas terminé.");
  return { csv, rows: fin.resume.rows };
}
