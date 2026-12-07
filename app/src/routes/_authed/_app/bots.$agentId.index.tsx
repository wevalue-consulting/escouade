import { createFileRoute } from "@tanstack/react-router";
import { BotProfilePage } from "@/components/bot-profile/profile-page";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  component: BotProfileRoute,
});

function BotProfileRoute() {
  const { agentId } = Route.useParams();
  return <BotProfilePage agentId={agentId} />;
}
