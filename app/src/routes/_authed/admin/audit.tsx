import {
  createFileRoute,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { z } from "zod";
import { RecordingSection } from "@/components/admin/controls/recording-section";
import { RegistreSection } from "@/components/admin/controls/registre-section";
import { AuditPage } from "@/components/manage/audit-page";
import { t } from "@/lib/i18n";

/**
 * Read surface for policy, computer, component, MCP, and credential audit events. `bot` narrows it
 * to one Bot, which is how a Bot's own Activity page links here.
 */
export const Route = createFileRoute("/_authed/admin/audit")({
  staticData: { titre: { ecran: () => t("Registre", "Audit") } },
  // `chaine` : tout ce qu'une demande a déclenché (#83), comme « Suivre cette demande » le pose.
  validateSearch: z.object({
    bot: z.string().optional(),
    chaine: z.string().optional(),
  }),
  component: AdminAuditPage,
});

/**
 * The log, then what else is recorded and where it is exported.
 *
 * Search is read without `strict`, so the page also renders where it is mounted on a route of
 * another name, as the audit tests do. The route's own `validateSearch` has already checked it.
 */
function AdminAuditPage() {
  const { bot, chaine } = useSearch({ strict: false }) as {
    bot?: string;
    chaine?: string;
  };
  const navigate = useNavigate();
  return (
    <AuditPage
      ask
      bot={bot}
      chaine={chaine}
      onClearBot={() => navigate({ to: "/admin/audit" })}
      onClearChaine={() =>
        navigate({ to: "/admin/audit", search: bot ? { bot } : {} })
      }
    >
      <RegistreSection />
      <RecordingSection />
    </AuditPage>
  );
}
