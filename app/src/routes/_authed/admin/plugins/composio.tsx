import { createFileRoute } from "@tanstack/react-router";
import { BrokerDirectoryPage } from "@/components/manage/broker-directory-page";
import { t } from "@/lib/i18n";

/** Composio's directory, behind the guard that it answers only on a Composio deployment. */
export const Route = createFileRoute("/_authed/admin/plugins/composio")({
  staticData: { titre: { ecran: () => t("Applications", "Plugins") } },
  component: () => <BrokerDirectoryPage provider="composio" />,
});
