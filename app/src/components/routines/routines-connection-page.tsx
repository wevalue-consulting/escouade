import { IconChevronRight, IconClock } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { plural, t } from "@/lib/i18n";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { NewRoutineButton } from "./new-routine-button";

/** "No routines yet", "1 routine, on", "3 routines, 2 on". */
function routinesSummary(
  routines: { enabled: boolean }[] | undefined,
): string | null {
  if (!routines) return null;
  if (routines.length === 0)
    return t("Aucune tâche programmée pour l'instant.", "No routines yet.");
  const on = routines.filter((routine) => routine.enabled).length;
  const count = t(
    `${routines.length} ${plural(routines.length, "tâche programmée", "tâches programmées")}`,
    `${routines.length} routine${routines.length === 1 ? "" : "s"}`,
  );
  if (routines.length === 1)
    return on === 1
      ? t(`${count}, active.`, `${count}, on.`)
      : t(`${count}, désactivée.`, `${count}, off.`);
  return t(
    `${count}, ${on} ${plural(on, "active", "actives")}.`,
    `${count}, ${on} on.`,
  );
}

/**
 * Connections > Routines: what Routines is, and the way to the Routines page.
 *
 * Routines is listed among the apps because it is one to a Bot: the tools a Bot calls to set up,
 * change and stop a routine. There is nothing to connect or switch, since every Bot has it in every
 * edition, so a person who opens it wants their routines, and this page sends them there.
 */
export function RoutinesConnectionPage() {
  const routines = useQuery(routinesQueryOptions());
  const summary = routinesSummary(routines.data?.routines);
  return (
    <PageShell
      action={<NewRoutineButton />}
      backButton={{
        label: t("Connexions", "Connections"),
        linkProps: { to: "/connections" },
      }}
      description={t(
        "Les tâches programmées sont le travail que vos collègues IA font selon un calendrier. Chaque collègue IA peut en programmer une pour vous.",
        "Routines are work your Bots do on a schedule. Every Bot can set one up for you.",
      )}
      title={t("Tâches programmées", "Routines")}
    >
      {/* One destination, so no heading: it would only repeat the row's own title. */}
      <PageSection>
        <PageRows className="mt-0">
          <Item render={<Link to="/routines" />} size="sm">
            <ItemMedia variant="icon">
              <IconClock />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {t("Vos tâches programmées", "Your routines")}
              </ItemTitle>
              <ItemDescription>
                {routines.error
                  ? t(
                      "Ouvrez les tâches programmées pour les voir.",
                      "Open Routines to see them.",
                    )
                  : (summary ??
                    t(
                      "Ouvrez les tâches programmées pour les voir.",
                      "Open Routines to see them.",
                    ))}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
