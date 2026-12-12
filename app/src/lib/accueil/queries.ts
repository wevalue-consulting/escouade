// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { UserPreferences } from "@openbot/shared/user-preferences";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { sessionMutationOptions } from "@/lib/auth/session-mutation";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";

/**
 * Escouade (#84) : ce que le serveur calcule pour l'accueil de la personne (`GET /api/accueil`,
 * `server/src/accueil/propositions.ts`). Seul le serveur décide des droits et des tâches retenues.
 */
export type CollegueAccueil = {
  id: string;
  name: string;
  roleDescription: string;
  avatarSeed: string;
  catalogue?: true;
};

export type PropositionMontree = {
  agentId: string;
  title: string;
  message: string;
};

export type Accueil = {
  collegues: CollegueAccueil[];
  cible: string | null;
  propositions: PropositionMontree[];
  retenues: PropositionMontree[];
  generales: boolean;
  depart: string[];
};

/** Distinguer une installation homonyme sans renommer le collègue ni changer le destinataire. */
export function nomAccueil(collegue: CollegueAccueil, tous: CollegueAccueil[]) {
  if (!collegue.catalogue) return collegue.name;
  const homonymes = tous.filter((c) => c.name === collegue.name);
  if (homonymes.length === 1) return collegue.name;
  const installes = homonymes.filter((c) => c.catalogue);
  const rang =
    installes.length > 1
      ? ` ${installes.findIndex((c) => c.id === collegue.id) + 1}`
      : "";
  return `${collegue.name} (catalogue${rang})`;
}

export const accueilKey = ["accueil"] as const;

export function accueilQueryOptions() {
  return queryOptions({
    queryKey: accueilKey,
    queryFn: ({ signal }): Promise<Accueil> =>
      client("/api/accueil", "accueil", {
        signal,
        fallback: t(
          "Impossible de charger l'accueil",
          "Could not load the welcome",
        ),
      }),
  });
}

/**
 * La bulle de la première carte, vue (spec 03 §4) : `approvalCardExplained` passe à vrai, sur tous
 * les appareils de la personne. Posé dans le cache d'abord, pour que la bulle parte au geste, et
 * remis si l'enregistrement échoue.
 */
export function approvalCardExplainedMutationOptions(
  queryClient: QueryClient,
  userId: string | undefined,
) {
  const queryKey = userPreferencesQueryOptions(userId).queryKey;
  return sessionMutationOptions({
    mutationFn: (): Promise<UserPreferences> =>
      client("/api/settings/preferences", "preferences", {
        method: "PATCH",
        body: { approvalCardExplained: true },
        fallback: t(
          "Impossible d'enregistrer vos préférences",
          "Could not save your preferences",
        ),
      }),
    onMutate: () => {
      const previous = queryClient.getQueryData(queryKey);
      if (previous)
        queryClient.setQueryData(queryKey, {
          ...previous,
          approvalCardExplained: true,
        });
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: (preferences) => queryClient.setQueryData(queryKey, preferences),
  });
}
