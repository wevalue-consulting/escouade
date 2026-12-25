import { createFileRoute } from "@tanstack/react-router";
import { TeamApprovalSettings } from "@/components/approvals/team-settings";
import { PageShell } from "@/components/layout/page-shell";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/approvals")({
  staticData: { titre: { ecran: () => t("Validations", "Approvals") } },
  component: AdminApprovalsPage,
});

function AdminApprovalsPage() {
  return (
    <PageShell
      description={t(
        "Définissez les règles de validation des collègues IA des membres et examinez les demandes d'utilisation des comptes partagés.",
        "Set approval rules for members’ Bots and review requests to use shared accounts.",
      )}
      title={t("Validations", "Approvals")}
    >
      <TeamApprovalSettings />
    </PageShell>
  );
}
