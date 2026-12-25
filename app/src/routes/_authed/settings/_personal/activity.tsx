import {
  createFileRoute,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { z } from "zod";
import { AuditPage } from "@/components/manage/audit-page";
import { t } from "@/lib/i18n";

/** `bot` narrows the trail to one Bot, which is how a Bot's own Activity page links here. */
export const Route = createFileRoute("/_authed/settings/_personal/activity")({
  staticData: { titre: { ecran: () => t("Activité", "Activity") } },
  validateSearch: z.object({ bot: z.string().optional() }),
  component: ActivityPage,
});

/**
 * Read without `strict`, so the page also renders where it is mounted on a route of another name,
 * as the audit tests do. The route's own `validateSearch` has already checked it.
 */
function ActivityPage() {
  const { bot } = useSearch({ strict: false }) as { bot?: string };
  const navigate = useNavigate();
  return (
    <AuditPage
      bot={bot}
      description={t(
        "Voyez ce qu'ont fait vos collègues IA, et lesquelles de leurs actions ont été autorisées, bloquées ou n'ont pas eu lieu.",
        "See what your Bots did, and which of their actions were allowed, blocked or didn't happen.",
      )}
      onClearBot={() => navigate({ to: "/settings/activity" })}
    />
  );
}
