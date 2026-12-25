import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ConsommationSection } from "@/components/admin/controls/consommation-section";
import { LieuDesModelesSection } from "@/components/admin/controls/lieu-des-modeles-section";
import {
  ModelAllowlistSection,
  ModelChoiceSection,
  ModelUsageSection,
  ProviderSection,
} from "@/components/admin/controls/model-sections";
import { PageShell } from "@/components/layout/page-shell";
import { t } from "@/lib/i18n";
import { availableModelsQueryOptions } from "@/lib/models/queries";

export const Route = createFileRoute("/_authed/admin/providers")({
  staticData: { titre: { ecran: () => t("Fournisseurs", "Providers") } },
  component: ProvidersPage,
});

/**
 * Admin, Providers: what serves the models built-in Bots run on, which models people may pick, and
 * what Bots ran on. Named for the provider rather than the model so a second provider has a place
 * to go.
 *
 * One person on their own machine is offered every model the credential lists, so there is nothing
 * to allow and no allowlist is shown. A team picks among the models an admin allows here.
 */
export function ProvidersPage() {
  const available = useQuery(availableModelsQueryOptions());
  const team = available.data?.exposure === "allowed";
  return (
    <PageShell
      description={
        team
          ? t(
              "Voyez quel fournisseur sert les modèles de vos collègues IA et où il les sert, et choisissez les modèles que les agents peuvent utiliser. Chaque modification apparaît dans le registre.",
              "See which provider serves your Bots' models and where it serves them, and choose which models people may pick. All changes appear in Audit.",
            )
          : t(
              "Voyez quel fournisseur sert les modèles de vos collègues IA, où il les sert, et sur quoi ils ont fonctionné.",
              "See which provider serves your Bots' models, where it serves them, and what they ran on.",
            )
      }
      title={t("Fournisseurs", "Providers")}
    >
      <ProviderSection />
      <LieuDesModelesSection />
      <ModelChoiceSection />
      {team ? <ModelAllowlistSection /> : null}
      <ModelUsageSection team={team} />
      <ConsommationSection />
    </PageShell>
  );
}
