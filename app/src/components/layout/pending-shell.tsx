// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useRouterState } from "@tanstack/react-router";
import { SidebarBrand } from "@/components/layout/escouade-band";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Sidebar, SidebarInset } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { SCREEN_ID } from "@/lib/screen-focus";
import { cn } from "@/lib/utils";
import { useActiveSkin } from "@/skins/registry";

/**
 * Escouade (#527) : la coquille de l'application, pendant que la garde de `_authed` attend
 * `/api/me`.
 *
 * Avant elle, l'écran restait vide tant que le serveur n'avait pas répondu : ni barre latérale, ni
 * rien qui dise que l'application arrivait. La coquille a le dessin de l'application, avec la barre
 * latérale et la page en squelettes, aux couleurs du thème, en clair comme en sombre.
 *
 * PAS SUR UNE API RAPIDE. Le routeur ne la montre qu'après {@link PENDING_SHELL_MS}, et la garde au
 * moins {@link PENDING_SHELL_MIN_MS} une fois montrée : une réponse rapide ne fait rien clignoter, et
 * une réponse qui arrive juste après ne la fait pas paraître et disparaître d'un coup.
 *
 * LA PAGE NE BOUGE PAS QUAND LE CONTENU ARRIVE. La coquille est le cadre même de l'application :
 * `SidebarShell`, avec la marque, la largeur de barre latérale que la personne a gardée pour cet
 * écran et son état replié, puis `Sidebar` et `SidebarInset`. Seul le contenu change. La barre
 * latérale d'un écran étroit est un tiroir fermé, comme dans l'application.
 *
 * UNE SEULE ANNONCE, sans région live : une barre de progression sans valeur, nommée, que trouve un
 * lecteur d'écran ; les squelettes lui sont cachés. Pas d'`aria-busy` autour d'elle : certains
 * lecteurs d'écran sautent ce qui est occupé, elle avec. Les squelettes ne scintillent que si la
 * personne n'a pas demandé moins de mouvement (`motion-safe`).
 */

/** Le délai avant la coquille : une garde plus rapide n'affiche rien. */
export const PENDING_SHELL_MS = 300;
/** Une fois montrée, la coquille reste au moins ce temps, pour ne pas clignoter. */
export const PENDING_SHELL_MIN_MS = 400;

/**
 * Le cadre où l'adresse ouvre, avec la largeur de barre latérale que lui donne sa route : `_app.tsx`
 * (340 px), `admin/route.tsx` et `settings/route.tsx` (300 px). La personne peut l'avoir changée :
 * `SidebarShell` relit la sienne sous le même nom. Rien pour l'accueil et Découvrir, qui n'ont pas
 * de barre latérale.
 *
 * Exporté pour ses tests.
 */
export function pendingFrame(
  pathname: string,
): { name: string; width: string } | null {
  const under = (root: string) =>
    pathname === root || pathname.startsWith(`${root}/`);
  if (under("/onboarding") || under("/decouvrir")) return null;
  if (under("/admin")) return { name: "admin", width: "300px" };
  if (under("/settings")) return { name: "settings", width: "300px" };
  return { name: "app", width: "340px" };
}

/** Une barre de squelette aux couleurs du thème, immobile sous `prefers-reduced-motion`. */
function Bar({ className }: { className?: string }) {
  return (
    <Skeleton
      className={cn(
        "animate-none bg-foreground/10 motion-safe:animate-pulse",
        className,
      )}
      data-pending-bar=""
    />
  );
}

/** Les lignes de la liste des conversations : un visage, l'auteur, l'aperçu. */
const ROSTER_ROWS = [
  { id: "roster-1", width: "w-2/3" },
  { id: "roster-2", width: "w-3/4" },
  { id: "roster-3", width: "w-1/2" },
  { id: "roster-4", width: "w-4/5" },
  { id: "roster-5", width: "w-3/5" },
  { id: "roster-6", width: "w-2/3" },
  { id: "roster-7", width: "w-3/4" },
] as const;
/** Les entrées de navigation : celles du bas de la barre de l'application, ou toute une barre. */
const NAV_ROWS = [
  { id: "nav-1", width: "w-28" },
  { id: "nav-2", width: "w-32" },
  { id: "nav-3", width: "w-24" },
  { id: "nav-4", width: "w-36" },
  { id: "nav-5", width: "w-28" },
  { id: "nav-6", width: "w-20" },
  { id: "nav-7", width: "w-32" },
  { id: "nav-8", width: "w-24" },
] as const;
/** Les lignes de la page, sur la colonne de lecture d'une conversation. */
const PAGE_LINES = [
  { id: "line-1", width: "w-full" },
  { id: "line-2", width: "w-11/12" },
  { id: "line-3", width: "w-full" },
  { id: "line-4", width: "w-10/12" },
  { id: "line-5", width: "w-11/12" },
  { id: "line-6", width: "w-2/3" },
] as const;

function NavBars({ rows }: { rows: readonly { id: string; width: string }[] }) {
  return (
    <div className="flex flex-col gap-1 p-2">
      {rows.map((row) => (
        <div className="flex h-9 items-center gap-3 px-2.5" key={row.id}>
          <Bar className="size-4 shrink-0" />
          <Bar className={cn("h-3.5", row.width)} />
        </div>
      ))}
    </div>
  );
}

function SidebarBars({ roster }: { roster: boolean }) {
  return (
    <div aria-hidden="true" className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center px-4">
        <SidebarBrand />
      </div>
      {roster ? (
        <>
          <div className="shrink-0 px-2 pb-2">
            <Bar className="h-9 w-full rounded-lg" />
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {ROSTER_ROWS.map((row) => (
              <div
                className="flex h-[54px] shrink-0 items-center gap-3 px-4"
                key={row.id}
              >
                <Bar className="size-8 shrink-0 rounded-full" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <Bar className="h-3 w-1/3" />
                  <Bar className={cn("h-3.5", row.width)} />
                </div>
              </div>
            ))}
          </div>
          <NavBars rows={NAV_ROWS.slice(0, 4)} />
        </>
      ) : (
        <NavBars rows={NAV_ROWS} />
      )}
    </div>
  );
}

function PageBars() {
  return (
    <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center border-border border-b px-4">
        <Bar className="h-4 w-40" />
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-10">
        <Bar className="mb-3 h-7 w-1/3" />
        {PAGE_LINES.map((line) => (
          <Bar className={cn("h-4", line.width)} key={line.id} />
        ))}
      </div>
    </div>
  );
}

/** Ce que dit la barre de progression, seule chose que lit un lecteur d'écran ici. */
function Loading() {
  return (
    <progress
      aria-label={t("Chargement de l'application…", "Loading the app…")}
      className="sr-only"
    />
  );
}

/** Le `pendingComponent` de `_authed`. */
export function PendingShell() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // Un habillage qui dessine son propre cadre n'a pas la barre latérale : la page seule, alors.
  const { Frame } = useActiveSkin();
  const frame = Frame ? null : pendingFrame(pathname);

  if (!frame) {
    return (
      <main
        id={SCREEN_ID}
        className="flex min-h-svh w-full flex-col bg-background"
        data-pending-shell=""
      >
        <Loading />
        <PageBars />
      </main>
    );
  }

  return (
    <SidebarShell
      className="h-svh overflow-hidden"
      name={frame.name}
      width={frame.width}
    >
      <Sidebar variant="inset">
        <SidebarBars roster={frame.name === "app"} />
      </Sidebar>
      {/* Its own `data-slot` stays: `theme.css` lays the page against the sidebar by it. */}
      <SidebarInset
        className="min-h-0 min-w-0 overflow-hidden"
        data-pending-shell=""
      >
        <Loading />
        <PageBars />
      </SidebarInset>
    </SidebarShell>
  );
}
