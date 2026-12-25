// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";

/** Une carte se dessine aussi hors de l'application (galerie, essais), sans compte à lire. */
const SANS_COMPTE = new QueryClient();

/**
 * Escouade (#2191) : la personne a coupé « Raccourcis d'une seule touche » (RGAA 12.10). Une touche
 * seule n'agit alors que sur le composant qui a le focus.
 *
 * Ne demande rien au serveur : `AppHotkeys`, monté avec l'application, lit déjà ces préférences, et
 * celle-ci suit ce qu'il a lu. Tant que rien n'est lu, les raccourcis marchent, comme par défaut.
 */
export function useTouchesSeulesCoupees(): boolean {
  const client = useContext(QueryClientContext) ?? SANS_COMPTE;
  const { data: user } = useQuery(
    { ...currentUserQueryOptions(), enabled: false },
    client,
  );
  const { data: preferences } = useQuery(
    { ...userPreferencesQueryOptions(user?.id), enabled: false },
    client,
  );
  return preferences?.characterKeyShortcuts === "off";
}
