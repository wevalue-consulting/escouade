import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

export const packageKeys = { active: ["tenant-package", "active"] as const };

export function activePackageQueryOptions() {
  return queryOptions({
    queryKey: packageKeys.active,
    queryFn: async () => {
      const response = await client("/api/admin/package", {
        fallback: t(
          "Impossible de charger le paquet actif",
          "Could not load the active package",
        ),
      });
      return response.json();
    },
  });
}
