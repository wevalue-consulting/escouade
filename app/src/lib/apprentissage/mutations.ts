// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { pluginKeys } from "@/lib/plugins/queries";
import {
  type AlertePartage,
  apprentissageKeys,
  type DemandePartage,
  type ReglageApprentissage,
} from "./queries";

const FALLBACK = t(
  "L'apprentissage automatique n'a pas pu enregistrer ce changement. Réessayez.",
  "Automatic learning couldn't save this change. Try again.",
);

/** Le texte d'une compétence tel qu'on l'envoie : titre, résumé, consignes. */
export type TexteCompetence = {
  titre: string;
  resume: string;
  consignes: string;
};

/**
 * Accepter crée une compétence, valider en change la propriétaire et les collègues IA : les listes de
 * compétences sont relues avec celles de l'apprentissage.
 */
function invalider(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: apprentissageKeys.all }),
    queryClient.invalidateQueries({ queryKey: pluginKeys.all }),
  ]);
}

export function definirReglageApprentissageMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (actif: boolean): Promise<ReglageApprentissage["reglage"]> =>
      client("/api/apprentissage/reglage", "reglage", {
        method: "PUT",
        body: { actif },
        fallback: FALLBACK,
      }),
    onSuccess: () => invalider(queryClient),
  });
}

export function accepterPropositionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      id: string;
      corrections: Partial<TexteCompetence>;
    }): Promise<string> =>
      client(
        `/api/apprentissage/propositions/${encodeURIComponent(variables.id)}/accepter`,
        "slug",
        { method: "POST", body: variables.corrections, fallback: FALLBACK },
      ),
    onSuccess: () => invalider(queryClient),
  });
}

export function refuserPropositionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) => {
      await client(
        `/api/apprentissage/propositions/${encodeURIComponent(id)}/refuser`,
        { method: "POST", body: {}, fallback: FALLBACK },
      );
    },
    onSuccess: () => invalider(queryClient),
  });
}

export function demanderPartageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      input: TexteCompetence & { slug: string; confirmation: true },
    ): Promise<DemandePartage> =>
      client("/api/apprentissage/partages", "demande", {
        method: "POST",
        body: input,
        fallback: FALLBACK,
      }),
    onSuccess: () => invalider(queryClient),
  });
}

export function retirerDemandePartageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) => {
      await client(`/api/apprentissage/partages/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: FALLBACK,
      });
    },
    onSuccess: () => invalider(queryClient),
  });
}

export function validerPartageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      id: string;
      input: Partial<TexteCompetence> & {
        collegues: string[];
        /**
         * Escouade (#630) : le service de la compétence, ou null pour « commune ». Exigé sur une
         * instance à services ; absent ailleurs.
         */
        service?: string | null;
      };
    }): Promise<DemandePartage> =>
      client(
        `/api/apprentissage/admin/partages/${encodeURIComponent(variables.id)}/valider`,
        "demande",
        { method: "POST", body: variables.input, fallback: FALLBACK },
      ),
    onSuccess: () => invalider(queryClient),
  });
}

export function refuserPartageMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      id: string;
      motif: string;
    }): Promise<DemandePartage> =>
      client(
        `/api/apprentissage/admin/partages/${encodeURIComponent(variables.id)}/refuser`,
        "demande",
        {
          method: "POST",
          body: { motif: variables.motif },
          fallback: FALLBACK,
        },
      ),
    onSuccess: () => invalider(queryClient),
  });
}

/**
 * La relecture d'un texte avant une demande de partage : un verdict sur ce texte, à ce moment, sans
 * rien écrire. Une fonction et pas une mutation, parce qu'il n'y a rien à relire ensuite. Une relecture
 * qui échoue ne bloque pas la demande : le serveur relit de toute façon et fige les alertes avec elle.
 */
export async function relireAvantPartage(
  texte: TexteCompetence,
  /** La commande de la compétence, relue avec le texte : elle se lit avec la demande. */
  commande?: string,
): Promise<AlertePartage[] | null> {
  try {
    return await client<AlertePartage[]>(
      "/api/apprentissage/partages/relecture",
      "alertes",
      { method: "POST", body: { ...texte, commande }, fallback: FALLBACK },
    );
  } catch {
    return null;
  }
}
