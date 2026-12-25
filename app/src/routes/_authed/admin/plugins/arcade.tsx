import { createFileRoute } from "@tanstack/react-router";
import { BrokerDirectoryPage } from "@/components/manage/broker-directory-page";
import { t } from "@/lib/i18n";

/** Arcade's directory, behind the guard that it answers only on an Arcade deployment. */
export const Route = createFileRoute("/_authed/admin/plugins/arcade")({
  staticData: { titre: { ecran: () => t("Applications", "Plugins") } },
  component: () => <BrokerDirectoryPage provider="arcade" />,
});
