// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { laSuiteFor } from "../catalogue";
import { lireAccesDocs } from "../lasuite-docs";
import type { AccesDocs } from "../lasuite-docs-acces";
import type { StoreContext } from "./context";
import { effectiveUrl } from "./model";

/**
 * #1151. L'accès des destinataires d'un courriel aux documents Docs qu'il cite, lu avec la connexion
 * Docs de la personne, comme elle le lirait elle-même dans Docs : aucun collègue IA n'y est mêlé, et
 * rien n'est gardé, ni en base ni au registre. Lu à l'ouverture de sa carte, pas avant : les droits
 * changent pendant qu'elle attend.
 *
 * undefined quand l'instance n'a pas Docs, que la personne n'a plus accès à Escouade ou n'a pas
 * connecté son compte Docs, ou que le jeton ne s'ouvre pas : la carte dit alors l'accès inconnu.
 */
export function docsAcces(context: StoreContext) {
  return async function accesDocsDesDestinataires(input: {
    actorId: string;
    documentIds: readonly string[];
    adresses: readonly string[];
    signal?: AbortSignal;
  }): Promise<Map<string, AccesDocs> | undefined> {
    const { options, requireServer, connectionTokenFor } = context;
    if (
      !laSuiteFor() ||
      (options.actorAccess && !(await options.actorAccess(input.actorId)))
    )
      return;
    try {
      const { row, entry, access } = await requireServer("lasuite-docs");
      if (access.transport !== "lasuite-docs") return;
      const { token } = await connectionTokenFor(
        row,
        entry,
        input.actorId,
        access,
      );
      if (!token || input.signal?.aborted) return;
      return await lireAccesDocs(
        {
          url: effectiveUrl(row, entry),
          token,
          ...(input.signal ? { signal: input.signal } : {}),
        },
        input.documentIds,
        input.adresses,
      );
    } catch {
      // Pas de connexion Docs, ou un jeton refusé : l'accès reste inconnu.
      return;
    }
  };
}
