import { createFileRoute } from "@tanstack/react-router";
import { BotProfilePage } from "@/components/bot-profile/profile-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  staticData: {
    titre: { ecran: () => t("Collègue IA", "Bot"), collegue: "agentId" },
  },
  component: BotProfileRoute,
});

function BotProfileRoute() {
  const { agentId } = Route.useParams();
  return <BotProfilePage agentId={agentId} />;
}
