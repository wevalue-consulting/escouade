// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentApiPath, agentKeys } from "@/lib/agents/queries";
import { catalogueKeys } from "@/lib/catalogue/queries";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/** Ce que l'installation a écrit. */
export type InstallationFaite = {
  installId: string;
  entryId: string;
  version: number;
  collegues: { agentId: string; key: string; name: string; regles: string[] }[];
};

/** La confirmation : la version de la fiche montrée et chaque droit montré. */
export type ConfirmationDInstallation = {
  ficheId: string;
  version: number;
  droits: string[];
};

const FALLBACK = t(
  "Le collègue IA n'a pas été supprimé. Réessayez.",
  "The Bot wasn't deleted. Try again.",
);

/** Les collègues installés changent la liste des collègues IA autant que l'écran Catalogue. */
function invalidate(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: catalogueKeys.all }),
    queryClient.invalidateQueries({ queryKey: agentKeys.all }),
  ]);
}

export function installerFicheMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      ficheId,
      version,
      droits,
    }: ConfirmationDInstallation): Promise<InstallationFaite> =>
      client(
        `/api/admin/catalogue/${encodeURIComponent(ficheId)}/install`,
        "installation",
        {
          method: "POST",
          body: { version, droits },
          fallback: t(
            "La fiche n'a pas été installée. Rechargez la page et réessayez.",
            "The entry wasn't installed. Reload the page and try again.",
          ),
        },
      ),
    onSuccess: () => invalidate(queryClient),
  });
}

/**
 * Supprime un collègue installé depuis le catalogue : la suppression douce de tout collègue IA, que le
 * serveur fait suivre du retrait de son origine et de la révocation de ses règles.
 */
export function supprimerCollegueInstalleMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (agentId: string) => {
      await client(agentApiPath(agentId), {
        method: "DELETE",
        fallback: FALLBACK,
      });
    },
    onSuccess: () => invalidate(queryClient),
  });
}
