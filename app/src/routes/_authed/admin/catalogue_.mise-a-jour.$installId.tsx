// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createFileRoute } from "@tanstack/react-router";
import { MiseAJourPage } from "@/components/admin/catalogue/mise-a-jour-page";
import { t } from "@/lib/i18n";

// Escouade (#98) : la mise à jour de collègues installés depuis le catalogue, et ses conflits (spec 02 §4).
export const Route = createFileRoute(
  "/_authed/admin/catalogue_/mise-a-jour/$installId",
)({
  staticData: { titre: { ecran: () => t("Mise à jour", "Update") } },
  component: RouteComponent,
});

function RouteComponent() {
  const { installId } = Route.useParams();
  return <MiseAJourPage installId={installId} />;
}
