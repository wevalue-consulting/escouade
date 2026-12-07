import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * Une ligne de `GET /api/admin/credentials`.
 *
 * Escouade (#522) : `kind` a tous les genres que le serveur renvoie (`credential_kind`), et non plus
 * les deux que le formulaire enregistre. `providerName` et `ownerName` nomment ce que `provider` et
 * `keyId` désignent, quand ils le peuvent : le titre du connecteur, la personne par son nom ou son
 * adresse. Rien d'autre que ce que l'administrateur voit déjà sur Connecteurs et Personnes.
 */
export type CredentialStatus = {
  id: string;
  kind:
    | "model"
    | "connector"
    | "agent"
    | "mcp"
    | "mcp_oauth_client"
    | "mcp_user_token";
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  revokedAt: string | null;
  providerName?: string;
  ownerName?: string;
};

export const credentialKeys = {
  all: ["credentials"] as const,
  list: () => [...credentialKeys.all, "list"] as const,
};

export function credentialListQueryOptions() {
  return queryOptions({
    queryKey: credentialKeys.list(),
    queryFn: async (): Promise<CredentialStatus[]> => {
      return client("/api/admin/credentials", "credentials", {
        fallback: t(
          "Impossible de charger les identifiants",
          "Could not load credentials",
        ),
      });
    },
  });
}
