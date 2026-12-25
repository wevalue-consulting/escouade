import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SetupSections } from "@/components/bot-profile/setup";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/setup")({
  staticData: {
    titre: { ecran: () => t("Configuration", "Setup"), collegue: "agentId" },
  },
  component: SetupPage,
});

function SetupPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Modifiez le profil, la visibilité et les paramètres d'exécution de ce collègue IA.",
        "Edit this Bot’s profile, visibility, and runtime settings.",
      )}
      title={t("Configuration", "Setup")}
    >
      {(agent) => <SetupSections agent={agent} />}
    </BotSubpage>
  );
}
