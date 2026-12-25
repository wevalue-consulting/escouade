// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createFileRoute } from "@tanstack/react-router";
import { FichePage } from "@/components/admin/catalogue/fiche-page";
import { t } from "@/lib/i18n";

// Escouade (#97) : une fiche du catalogue, ses droits et « Installer » (spec 02 §2).
export const Route = createFileRoute("/_authed/admin/catalogue_/$ficheId")({
  staticData: { titre: { ecran: () => t("Fiche", "Entry") } },
  component: RouteComponent,
});

function RouteComponent() {
  const { ficheId } = Route.useParams();
  return <FichePage ficheId={ficheId} />;
}
