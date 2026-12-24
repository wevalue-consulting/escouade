import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { BotLookProvider } from "../components/agents/bot-look";
import {
  PENDING_SHELL_MIN_MS,
  PENDING_SHELL_MS,
  PendingShell,
} from "../components/layout/pending-shell";
import { currentUserQueryOptions, needsOnboarding } from "../lib/auth/queries";
import {
  keepReturnPage,
  tabUsedBy,
  takeReturnPage,
} from "../lib/auth/return-page";
import { CopilotProvider } from "../lib/copilot/provider";
import { AppHotkeys } from "../lib/hotkeys/app-hotkeys";
import { SkinAccountSync } from "../skins/account-sync";
import { useActiveSkin } from "../skins/registry";

export const Route = createFileRoute("/_authed")({
  beforeLoad: async ({ context, location, preload }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (!user) {
      // Escouade (#2029) : la page demandée revient après la connexion.
      if (!preload) keepReturnPage(location.href);
      throw redirect({ to: "/sign" });
    }
    if (!preload) tabUsedBy(user.id);
    /*
     * Somebody who has not finished onboarding goes there and nowhere else. Here rather than in
     * `_app`, so admin and settings are behind the same gate; checked against the destination so
     * the onboarding route itself stays reachable.
     */
    if (needsOnboarding(user) && location.pathname !== "/onboarding") {
      throw redirect({ to: "/onboarding" });
    }
    /*
     * Escouade (#2029) : la connexion revient toujours à l'accueil. La page que la personne avait
     * demandée, ou lisait quand sa session a pris fin, se rouvre d'ici, après la première connexion
     * comprise. Un préchargement ne la consomme pas.
     */
    if (preload || location.pathname === "/onboarding") return;
    const page = takeReturnPage(user.id, location.pathname);
    if (page) throw redirect({ href: page, replace: true });
  },
  /*
   * Escouade (#527) : tant que la garde attend `/api/me`, la coquille de l'application, et non un
   * écran vide. Ici et non dans `router.tsx` : seule cette garde attend le serveur au chargement.
   * Les navigations suivantes lisent l'utilisateur en cache et ne l'affichent pas.
   */
  pendingComponent: PendingShell,
  pendingMs: PENDING_SHELL_MS,
  pendingMinMs: PENDING_SHELL_MIN_MS,
  // Mounted INSIDE the authed boundary, not at the root: the runtime endpoint requires a session, so
  // a provider above the sign-in gate would open a run for a visitor who has not signed in yet.
  component: () => (
    <CopilotProvider>
      <AppHotkeys />
      {/* The skin saved on the account, drawn over the browser's cached one once it loads. */}
      <SkinAccountSync />
      <SkinBotLook>
        <Outlet />
      </SkinBotLook>
    </CopilotProvider>
  ),
});

/** Bots are drawn the way the active skin asks for, on every authed page. */
function SkinBotLook({ children }: { children: ReactNode }) {
  return (
    <BotLookProvider value={useActiveSkin().botLook ?? "face"}>
      {children}
    </BotLookProvider>
  );
}
