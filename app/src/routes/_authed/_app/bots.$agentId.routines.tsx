import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutinesList } from "@/components/routines/routines-list";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/routines")({
  staticData: {
    titre: {
      ecran: () => t("Tâches programmées", "Routines"),
      collegue: "agentId",
    },
  },
  component: RoutinesPage,
});

function RoutinesPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      action={<NewRoutineButton agentId={agentId} />}
      agentId={agentId}
      description={t(
        "Gérez les tâches programmées de ce collègue IA. Désactivez une tâche, lancez-la maintenant ou supprimez-la.",
        "Manage this Bot’s scheduled routines. Turn a routine off, run it now, or delete it.",
      )}
      title={t("Tâches programmées", "Routines")}
    >
      {(agent) => <RoutinesList agentId={agent.id} />}
    </BotSubpage>
  );
}
