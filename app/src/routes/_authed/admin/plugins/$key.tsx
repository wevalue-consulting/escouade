import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "@/components/manage/plugin-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/plugins/$key")({
  staticData: { titre: { ecran: () => t("Application", "Plugin") } },
  component: RouteComponent,
});

function RouteComponent() {
  const { key } = Route.useParams();
  return <PluginPage administration pluginKey={key} />;
}
