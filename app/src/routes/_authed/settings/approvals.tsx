import { createFileRoute } from "@tanstack/react-router";
import { ApprovalSettings } from "@/components/approvals/settings";
import { PageShell } from "@/components/layout/page-shell";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/approvals")({
  staticData: { titre: { ecran: () => t("Validations", "Approvals") } },
  component: ApprovalsSettingsPage,
});

function ApprovalsSettingsPage() {
  return (
    <PageShell
      description={t(
        "Choisissez quand vos collègues IA demandent avant de modifier quelque chose. Les règles définies ici s'appliquent à tous.",
        "Choose when your Bots ask before they change things. Rules here apply to all of them.",
      )}
      title={t("Validations", "Approvals")}
    >
      <ApprovalSettings />
      <TeamBotConsents />
    </PageShell>
  );
}
