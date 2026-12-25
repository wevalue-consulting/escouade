import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { CheckInsSection } from "@/components/settings/check-ins";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import { UpdateRoutingSection } from "@/components/settings/update-routing";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/notifications")({
  staticData: { titre: { ecran: () => t("Notifications", "Notifications") } },
  component: NotificationsPage,
});

/**
 * Whether your Bots check in for you, and where their updates reach you, for all of your Bots at once.
 * Each Bot's own page says how much.
 *
 * Escouade (#182, spec 09) : où recevoir les nouvelles n'a de choix qu'avec un canal qu'Escouade ne
 * retient pas (notifications sur téléphone, Slack, Teams, SMS). La description de la page ne le
 * promet donc plus ; la section « Où vont les nouvelles » apparaît seule quand un canal est configuré.
 */
function NotificationsPage() {
  return (
    <PageShell
      description={t(
        "Les points de suivi de tous vos collègues IA. Réglez la fréquence de chaque collègue IA sur sa page.",
        "Check-ins for all of your Bots. Set each Bot’s update frequency on its page.",
      )}
      title={t("Notifications", "Notifications")}
    >
      <CheckInsSection />
      <UpdateRoutingSection />
      <NativeDevices />
      <RecentDeliveries />
    </PageShell>
  );
}
