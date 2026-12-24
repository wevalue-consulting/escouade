// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { accueilKey } from "@/lib/accueil/queries";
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
    queryClient.invalidateQueries({ queryKey: accueilKey }),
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

/** Escouade (#98) : ce que l'administrateur confirme pour une mise à jour. */
export type ConfirmationDeMiseAJour = {
  installId: string;
  version: number;
  empreinte: string;
  /** Les parties en conflit qu'il prend de la fiche, et les collègues qu'il ajoute (#900). */
  choix: string[];
  /** Chaque droit nouveau ou plus large qu'il accorde. */
  droits: string[];
};

/** Ce que la mise à jour a écrit. */
export type MiseAJourFaite = {
  installId: string;
  entryId: string;
  depuis: number;
  vers: number;
  collegues: { agentId: string; key: string; name: string }[];
  /** Les collègues ajoutés à l'équipe (#900). */
  ajoutes: { agentId: string; key: string; name: string }[];
  appliquees: string[];
  gardees: string[];
};

/**
 * Escouade (#98, spec 02 §4) : applique la mise à jour. Le serveur recalcule le différentiel dans sa
 * transaction et refuse s'il a changé, ou si un droit montré n'est pas confirmé : rien n'est écrit.
 */
export function mettreAJourMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      installId,
      ...confirmation
    }: ConfirmationDeMiseAJour): Promise<MiseAJourFaite> =>
      client(
        `/api/admin/catalogue/installations/${encodeURIComponent(installId)}/mise-a-jour`,
        "miseAJour",
        {
          method: "POST",
          body: confirmation,
          fallback: t(
            "La mise à jour n'a pas été appliquée. Rechargez la page et réessayez.",
            "The update wasn't applied. Reload the page and try again.",
          ),
        },
      ),
    /*
     * Pas le différentiel lui-même : relu tant que sa page est ouverte, il dirait aussitôt qu'il n'y a
     * plus de mise à jour. La page le retire du cache en partant (`mise-a-jour-page.tsx`).
     */
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: catalogueKeys.ecran() }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
        queryClient.invalidateQueries({ queryKey: accueilKey }),
      ]),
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
