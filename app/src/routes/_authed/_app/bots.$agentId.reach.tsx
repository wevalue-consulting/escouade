import { createFileRoute, redirect } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { ReachingYou } from "@/components/delivery/reaching-you";
import { botReachable, deliveryQueryOptions } from "@/lib/delivery";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/reach")({
  staticData: {
    titre: {
      ecran: () => t("Vous joindre", "Reaching you"),
      collegue: "agentId",
    },
  },
  /*
   * Escouade (#182, spec 09) : sans Slack, Teams ni SMS configurés, la page n'a rien à proposer et
   * la fiche du collègue IA ne la montre pas. Une adresse tapée ou un ancien lien ramène à la fiche.
   * Si le serveur n'a pas pu dire ses canaux, la page s'ouvre et affiche l'erreur.
   */
  beforeLoad: async ({ context, params }) => {
    const reach = await context.queryClient
      .ensureQueryData(deliveryQueryOptions())
      .catch(() => undefined);
    if (reach && !botReachable(reach.available)) {
      throw redirect({
        to: "/bots/$agentId",
        params: { agentId: params.agentId },
        replace: true,
      });
    }
  },
  component: ReachPage,
});

function ReachPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Poursuivez une conversation avec ce collègue IA dans Slack, Microsoft Teams ou par SMS.",
        "Continue a conversation with this Bot in Slack, Microsoft Teams, or by text message.",
      )}
      title={t("Vous joindre", "Reaching you")}
    >
      {(agent) => <ReachingYou agentId={agent.id} />}
    </BotSubpage>
  );
}
