// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as DecouvrirRoute } from "@/routes/_authed/decouvrir";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";

/**
 * Escouade (#1814) : les vraies routes de l'accueil et de **Découvrir**, avec l'historique du
 * navigateur, pour `accueil-etape-nom-navigateur.test.tsx`. L'enveloppe de l'application est remplacée
 * par des `Outlet` ; le serveur est joué par le test.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
});
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const ailleurs = (path: string, titre: string) =>
  createRoute({
    path,
    getParentRoute: () => authedRoute,
    component: () => <h1>{titre}</h1>,
  });
const brancher = (route: unknown, path: string) =>
  (route as { update: (options: unknown) => AnyRoute }).update({
    id: path,
    path,
    getParentRoute: () => authedRoute,
  });

const router = createRouter({
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      ailleurs("/", "Page d'accueil"),
      ailleurs("/bots/$agentId/conversation", "Conversation ouverte"),
      brancher(OnboardingRoute, "/onboarding"),
      brancher(DecouvrirRoute, "/decouvrir"),
    ]),
  ]),
  context: { queryClient },
});

const racine = document.getElementById("root");
if (!racine) throw new Error("La page n'a pas de racine");
createRoot(racine).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  </StrictMode>,
);
