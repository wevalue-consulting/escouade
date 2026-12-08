// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { BrandName } from "@/components/edition/brand-name";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { SidebarFooter } from "@/components/ui/sidebar";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";

/**
 * Ancienne note de conception du bandeau du site. Depuis #537, le nom du produit et son logo
 * apparaissent dans le lien d'accueil de la barre latérale.
 *
 * Avec le thème DSFR (tâche 3), c'est l'en-tête `fr-header` qui prendra sa place.
 */
export function SidebarBrand() {
  return (
    <span
      className="escouade-band-name inline-flex min-w-0 items-center gap-2 font-semibold"
      data-slot="sidebar-brand"
    >
      <EscouadeLogo size={24} className="size-6 shrink-0" />
      <span className="truncate">
        <BrandName>{appConfig.brand.productName}</BrandName>
      </span>
    </span>
  );
}

/** Dans les réglages et l'administration, le menu de compte de l'application est absent. */
export function SidebarPerson() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const who = user?.name || user?.email;
  return who ? (
    <SidebarFooter className="truncate px-4 py-3 text-sm text-sidebar-foreground">
      {who}
    </SidebarFooter>
  ) : null;
}
