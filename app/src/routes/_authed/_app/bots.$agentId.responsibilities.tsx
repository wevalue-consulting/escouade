import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotResponsibilities } from "@/components/responsibilities/responsibilities";
import { t } from "@/lib/i18n";

export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/responsibilities",
)({
  staticData: {
    titre: { ecran: () => t("Objectifs", "Goals"), collegue: "agentId" },
  },
  component: ResponsibilitiesPage,
});

function ResponsibilitiesPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Consultez les objectifs en cours de ce collègue IA, ce qui a déclenché chaque exécution et ses résultats.",
        "Review this Bot’s ongoing goals, what triggered each run, and its results.",
      )}
      title={t("Objectifs", "Goals")}
    >
      {(agent) => <BotResponsibilities agentId={agent.id} />}
    </BotSubpage>
  );
}
