import { createFileRoute } from "@tanstack/react-router";
import { NewCredentialPage } from "@/components/manage/new-credential-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/credentials_/new")({
  staticData: {
    titre: { ecran: () => t("Ajouter un identifiant", "Add credential") },
  },
  component: NewCredentialPage,
});
