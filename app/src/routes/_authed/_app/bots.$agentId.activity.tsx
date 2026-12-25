import { createFileRoute } from "@tanstack/react-router";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/activity")({
  staticData: {
    titre: { ecran: () => t("Activité", "Activity"), collegue: "agentId" },
  },
  component: ActivityPage,
});

/**
 * The tasks, routines and goals this Bot is doing, has lined up and has finished, on a page of its
 * own, and a row to every action it took. On the Bot's own page the three lists ran on for screens
 * and pushed its settings out of reach; there, one row counts them and opens this.
 */
function ActivityPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Consultez les tâches, tâches programmées et objectifs que ce collègue IA exécute, a planifiés et a terminés.",
        "Review the tasks, routines and goals this Bot is running, has scheduled and has finished.",
      )}
      title={t("Activité", "Activity")}
    >
      {(agent) => (
        <BotActivitySections agentId={agent.id} agentName={agent.name} />
      )}
    </BotSubpage>
  );
}
