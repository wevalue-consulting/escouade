import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesSection } from "@/components/admin/controls/capabilities-section";
import { PageShell } from "@/components/layout/page-shell";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/permissions")({
  staticData: { titre: { ecran: () => t("Permissions", "Permissions") } },
  component: PermissionsPage,
});

/** Admin, Permissions: what people may do with Bots, for everybody and per role or group. */
export function PermissionsPage() {
  return (
    <PageShell
      description={t(
        "Chaque interrupteur s'applique à tout le monde. Un rôle peut le remplacer, et un groupe de l'annuaire peut recevoir une permission que l'organisation a désactivée. Chaque modification apparaît dans le registre.",
        "Each switch applies to everybody. A role can override it, and a directory group can get a permission the organization has off. All changes appear in Audit.",
      )}
      title={t("Permissions", "Permissions")}
    >
      <CapabilitiesSection />
    </PageShell>
  );
}
