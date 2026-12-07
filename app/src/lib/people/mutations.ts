import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { type Person, peopleKeys } from "./queries";

const FALLBACK = t(
  "Impossible de modifier cette personne",
  "Could not update that person",
);

function invalidatePeople(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: peopleKeys.all });
}

export function setPersonRoleMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      userId: string;
      role: "admin" | "user";
    }): Promise<Person> =>
      client(`/api/admin/people/${variables.userId}/role`, "person", {
        method: "POST",
        body: { role: variables.role },
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidatePeople(queryClient),
  });
}

/**
 * Ce que la route d'accès répond : la personne, et, depuis #522, `notRecorded` quand le registre
 * n'a pas pu inscrire une partie du retrait, qui est allé au bout quand même.
 */
export type PersonAccessChange = { person: Person; notRecorded?: number };

/**
 * Remove somebody's access, or give it back.
 *
 * One mutation rather than two, because the row is a single decision with two directions and the
 * screen renders the same control either way.
 *
 * Escouade (#522) : la réponse entière, et non plus la seule personne, pour que la page dise à part
 * ce que le registre n'a pas pu inscrire.
 */
export function setPersonAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      userId: string;
      revoked: boolean;
    }): Promise<PersonAccessChange> => {
      const response = await client(
        `/api/admin/people/${variables.userId}/access`,
        {
          method: "POST",
          body: { revoked: variables.revoked },
          fallback: FALLBACK,
        },
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new Error(FALLBACK);
      }
      return body as PersonAccessChange;
    },
    onSuccess: () => invalidatePeople(queryClient),
  });
}

export function setPersonServicesMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      userId,
      services,
    }: {
      userId: string;
      services: string[];
    }) =>
      client(`/api/admin/people/${encodeURIComponent(userId)}/services`, {
        method: "POST",
        body: { services },
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidatePeople(queryClient),
  });
}
