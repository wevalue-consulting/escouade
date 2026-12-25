// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createFileRoute } from "@tanstack/react-router";
import { CataloguePage } from "@/components/admin/catalogue/catalogue-page";
import { t } from "@/lib/i18n";

// Escouade (#97) : le catalogue de collègues IA (spec 02 §2).
export const Route = createFileRoute("/_authed/admin/catalogue")({
  staticData: { titre: { ecran: () => t("Catalogue", "Catalogue") } },
  component: CataloguePage,
});
