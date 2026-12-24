import { createFileRoute } from "@tanstack/react-router";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/approvals")({
  staticData: {
    titre: {
      ecran: () => t("Règles de validation", "Approval rules"),
      collegue: "agentId",
    },
  },
  component: ApprovalRulesPage,
});

function ApprovalRulesPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={t(
        "Choisissez les actions que ce collègue IA peut faire sans votre validation.",
        "Choose which actions this Bot can take without your approval.",
      )}
      title={t("Règles de validation", "Approval rules")}
    >
      {(agent) => <BotApprovalRules agentId={agent.id} />}
    </BotSubpage>
  );
}
