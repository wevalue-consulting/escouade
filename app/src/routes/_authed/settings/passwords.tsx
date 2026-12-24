import { createFileRoute } from "@tanstack/react-router";
import { PasswordsPage } from "@/components/passwords/passwords-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/passwords")({
  staticData: { titre: { ecran: () => t("Mots de passe", "Passwords") } },
  component: PasswordsPage,
});
