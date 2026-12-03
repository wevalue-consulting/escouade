import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { LearningReview } from "@/components/settings/learning-review";
import { LearningSharing } from "@/components/settings/learning-sharing";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/learning")({
  component: LearningSettingsPage,
});

export function LearningSettingsPage() {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const personal = capabilities?.edition === "personal";
  return (
    <PageShell
      title={t("Apprentissage", "Learning")}
      description={
        personal
          ? t(
              "Vos enregistrements et vos conversations apprennent de nouvelles compétences à vos collègues IA. Relisez ici ce qu'ils ont appris.",
              "Your recordings and conversations teach your Bots new skills. Review what they learned here.",
            )
          : t(
              "Chaque enregistrement que vous faites va dans votre propre espace d'apprentissage, et les compétences apprises là servent à tous les collègues IA que vous utilisez. Choisissez quels autres collègues IA peuvent aussi s'en servir.",
              "Every recording you make goes into your own Learning space, and the Skills learned there reach every Bot you use. Choose who else's Bots may use them too.",
            )
      }
    >
      <LearningReview />
      <LearningSharing />
    </PageShell>
  );
}
