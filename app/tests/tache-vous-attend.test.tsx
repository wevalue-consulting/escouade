// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { RoutinesList } from "@/components/routines/routines-list";
import type { RoutinesPage } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** Escouade (#2021) : une exécution qui attend la personne se lisait « Terminée ». */

beforeAll(() => GlobalRegistrator.register());
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const PAGE: RoutinesPage = {
  routines: [
    {
      id: "tache",
      agentId: "general-assistant",
      schedule: "Every day at 02:00",
      timezone: "Europe/Paris",
      instruction: "Prépare le compte rendu.",
      title: "Compte rendu de nuit",
      channel: {
        id: "conversation",
        name: "Assistant général",
        title: "Comptes rendus",
        gone: false,
      },
      enabled: true,
      nextRunAt: "2026-11-08T01:00:00.000Z",
      lastRun: { status: "waiting", at: "2026-11-07T01:00:00.000Z" },
    },
  ],
  sweep: { lastSweptAt: "2026-11-07T07:30:00.000Z", working: true },
};

test("la page dit que l'exécution attend la personne, pas qu'elle est finie", async () => {
  global.fetch = (async (input: RequestInfo | URL) =>
    String(input).startsWith("/api/routines")
      ? Response.json(PAGE)
      : Response.json({})) as unknown as typeof fetch;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <RoutinesList /> }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByText("Compte rendu de nuit");
  expect(view.getByText("Waiting for you")).toBeTruthy();
  expect(view.queryByText(/Finished|Ran /)).toBeNull();
});
