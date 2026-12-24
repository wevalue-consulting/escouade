import { createFileRoute } from "@tanstack/react-router";
import { ComputersPage } from "@/components/manage/computers-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/_personal/computer")({
  staticData: { titre: { ecran: () => t("Ordinateur", "Computer") } },
  component: ComputersPage,
});
