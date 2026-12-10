import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client, failureOf, tryClient } from "@/lib/client";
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
 * Escouade (#559) : un retrait en échec. L'accès est retiré, mais pas tout ce que la personne avait
 * connecté. L'erreur garde la phrase du serveur et, quand la réponse le compte, ce que le registre
 * n'a pas pu inscrire du retrait de ses applications, allé au bout : la page dit les deux.
 */
export class PersonAccessError extends Error {
  readonly notRecorded?: number;

  constructor(message: string, notRecorded?: number) {
    super(message);
    this.name = "PersonAccessError";
    if (notRecorded) this.notRecorded = notRecorded;
  }
}

/** Le nombre `notRecorded` d'un corps de réponse, s'il en porte un. */
function notRecordedIn(body: unknown): number | undefined {
  const value = (body as { notRecorded?: unknown } | null)?.notRecorded;
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * Escouade (#559) : ce que le registre n'a pas pu inscrire du dernier retrait, qu'il ait réussi
 * (`data`) ou échoué (`error`).
 */
export function notRecordedOf(change: {
  data?: PersonAccessChange;
  error: Error | null;
}): number | undefined {
  return (
    change.data?.notRecorded ??
    (change.error instanceof PersonAccessError
      ? change.error.notRecorded
      : undefined)
  );
}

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
      const response = await tryClient(
        `/api/admin/people/${variables.userId}/access`,
        {
          method: "POST",
          body: { revoked: variables.revoked },
        },
      );
      if (!response.ok) {
        // Escouade (#559) : la phrase du serveur, comme `client` la dit, et le nombre à côté.
        const said = (await response
          .clone()
          .json()
          .catch(() => null)) as unknown;
        const failure = await failureOf(response, FALLBACK);
        throw new PersonAccessError(failure.message, notRecordedIn(said));
      }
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
