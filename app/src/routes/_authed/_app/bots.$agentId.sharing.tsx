import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SharingSections } from "@/components/bot-profile/sharing";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/sharing")({
  staticData: {
    titre: { ecran: () => t("Partage", "Sharing"), collegue: "agentId" },
  },
  component: SharingPage,
});

function SharingPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Choisissez qui peut utiliser ce collègue IA. Les conversations de chaque personne avec lui restent privées.",
        "Choose who can use this Bot. Each person’s conversations with it are private.",
      )}
      title={t("Partage", "Sharing")}
    >
      {(agent) => <SharingSections agent={agent} />}
    </BotSubpage>
  );
}
