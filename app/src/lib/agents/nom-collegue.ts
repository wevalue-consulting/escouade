// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { agentListQueryOptions } from "./queries";

/** #1055. Uniquement pour l'affichage. Le nom éditable et les destinataires restent inchangés. */
export function nomCollegue({
  name,
  rangCatalogue,
}: {
  name: string;
  rangCatalogue?: number;
}) {
  if (rangCatalogue === undefined) return name;
  return `${name} (catalogue${rangCatalogue === 0 ? "" : ` ${rangCatalogue}`})`;
}

/** La liste déjà chargée par les avatars et le fil, sans demander les profils un par un. */
export function useNomCollegue(id: string | undefined, name: string) {
  const { data, isError } = useQuery({
    ...agentListQueryOptions(),
    // Une fiche ouverte directement peut précéder le premier avatar.
    enabled: id !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    select: (profils) =>
      profils.find((p) => p.id === id && !p.hidden && p.name === name),
  });
  return data && !isError ? nomCollegue(data) : name;
}
