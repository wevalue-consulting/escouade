import { createFileRoute } from "@tanstack/react-router";
import { CredentialsPage } from "@/components/manage/credentials-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/credentials")({
  staticData: { titre: { ecran: () => t("Identifiants", "Credentials") } },
  component: CredentialsPage,
});
