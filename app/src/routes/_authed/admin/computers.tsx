import { createFileRoute } from "@tanstack/react-router";
import {
  InactiveComputersSection,
  NetworkSection,
} from "@/components/admin/controls/computer-sections";
import { ComputersPage } from "@/components/manage/computers-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/admin/computers")({
  staticData: { titre: { ecran: () => t("Ordinateurs", "Computers") } },
  component: AdminComputersPage,
});

/** The computers, then when idle ones stop and where they may connect. */
function AdminComputersPage() {
  return (
    <ComputersPage>
      <InactiveComputersSection />
      <NetworkSection />
    </ComputersPage>
  );
}
