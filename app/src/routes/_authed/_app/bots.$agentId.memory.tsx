import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { MemorySources } from "@/components/memory/sources";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { deploymentOffersMemory } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/memory")({
  staticData: {
    titre: { ecran: () => t("Mémoire", "Memory"), collegue: "agentId" },
  },
  /*
   * The personal edition has no memory (see `offersMemory`). This Bot's check-ins, the other half of
   * this page, are on What it can do there, so an old link to this page opens that.
   */
  beforeLoad: async ({ context, params }) => {
    if (!(await deploymentOffersMemory(context.queryClient))) {
      throw redirect({
        to: "/bots/$agentId/access",
        params: { agentId: params.agentId },
        replace: true,
      });
    }
  },
  component: MemoryPage,
});

function MemoryPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Choisissez les applications dont ce collègue IA apprend et gérez ses points de suivi.",
        "Choose which apps this Bot learns from and manage its check-ins.",
      )}
      title={t("Mémoire", "Memory")}
    >
      {(agent) => (
        <>
          <p className="mt-6 text-muted-foreground text-sm">
            {t(
              "Ce que vos collègues IA retiennent de vous se trouve dans",
              "What your Bots remember about you is in",
            )}{" "}
            <Link
              className="underline underline-offset-4"
              to="/capabilities/memory"
            >
              {t("Capacités", "Capabilities")}
            </Link>
            .
          </p>
          <MemorySources agentId={agent.id} />
          <ProactiveResearchSettings agentId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}
