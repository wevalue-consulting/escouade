import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client, failureOf, tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";

export type HostFolderGrant = {
  id: string;
  botId: string;
  actorId: string;
  displayName: string;
  revoked?: boolean;
  ownerName?: string;
  ownerEmail?: string;
};

export type HostAccessPendingOperation = {
  operationId: string;
  kind?:
    | "choose_folder"
    | "list_files"
    | "read_file"
    | "write_file"
    | "run_command"
    | "cancel"
    | "stop";
  botId: string;
  actorId?: string;
  displayName?: string;
  writable?: boolean;
  ownerName?: string;
  ownerEmail?: string;
  status?: "pending" | "approved" | "refused";
};

export type HostAccessStatus = {
  connected: boolean;
  /**
   * Whether this OpenBot runs in OpenBot Desktop, the only thing that can open folders on this
   * computer. Absent from a server that predates it, which is read as yes.
   */
  desktop?: boolean;
  grants: HostFolderGrant[];
  pending: HostAccessPendingOperation[];
};

export const hostAccessKeys = {
  all: ["host-access"] as const,
  status: () => ["host-access", "status"] as const,
};

function invalidateHostAccess(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: hostAccessKeys.all });
}

/**
 * Escouade (#181) : le serveur ne monte plus `/api/host-access` (le courtier du bureau n'est plus
 * construit), et la route répond 404. Ce 404 est une réponse, pas une panne : il se lit « pas de
 * bureau », comme `desktop: false`, et l'écran masque la section au lieu d'afficher une erreur.
 */
export const NO_DESKTOP: HostAccessStatus = {
  connected: false,
  desktop: false,
  grants: [],
  pending: [],
};

const FALLBACK = t(
  "Impossible de charger l'accès aux dossiers.",
  "Folder access could not be loaded.",
);

export function hostAccessQueryOptions() {
  return queryOptions({
    queryKey: hostAccessKeys.status(),
    // Sans bureau, aucun hôte ne répondra jamais : plus de relance.
    refetchInterval: (query) =>
      query.state.data?.desktop === false ? false : 2_000,
    queryFn: async (): Promise<HostAccessStatus> => {
      const response = await tryClient("/api/host-access");
      if (response.status === 404) return NO_DESKTOP;
      if (!response.ok) throw await failureOf(response, FALLBACK);
      return response.json();
    },
  });
}

export function requestHostFolderGrantMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: { botId: string }): Promise<unknown> =>
      client("/api/host-access/grants", {
        method: "POST",
        body: { botId: variables.botId },
        fallback: t(
          "L'application de bureau n'a pas pu ouvrir le sélecteur de dossier.",
          "The desktop app could not open the folder chooser.",
        ),
      }).then((response) => response.json()),
    onSuccess: () => invalidateHostAccess(queryClient),
    onError: () => invalidateHostAccess(queryClient),
  });
}

export function revokeHostFolderGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { grantId: string }) => {
      await client(
        `/api/host-access/grants/${encodeURIComponent(variables.grantId)}`,
        {
          method: "DELETE",
          fallback: t(
            "Impossible de retirer l'accès à ce dossier.",
            "Access to that folder could not be revoked.",
          ),
        },
      );
    },
    onSuccess: () => invalidateHostAccess(queryClient),
  });
}

export function stopHostAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async () => {
      await client("/api/host-access/stop", {
        method: "POST",
        fallback: t(
          "Impossible d'arrêter l'accès aux dossiers.",
          "Folder access could not be stopped.",
        ),
      });
    },
    onSuccess: () => invalidateHostAccess(queryClient),
  });
}
