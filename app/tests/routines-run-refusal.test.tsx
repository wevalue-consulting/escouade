// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { RESUME_CUT_OFF_REASON } from "@openbot/shared/approval-outcomes";
import {
  providerRefusalWords,
  type RefusalAudience,
  UNNAMED_PROVIDER,
} from "@openbot/shared/provider-refusal";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { RoutinesList } from "@/components/routines/routines-list";
import { setLocale } from "@/lib/i18n";
import type { RoutineRunRecord, RoutinesPage } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#344, point 2) : dans Tâches programmées, la raison d'une exécution en échec se lit dans
 * la langue de l'interface quand c'est le refus du fournisseur du modèle.
 *
 * Le serveur écrit la phrase anglaise (`server/src/agents/provider-refusal.ts`), et la tâche
 * programmée la garde comme raison de l'échec (`routines/runner.ts`). Après #322, la même phrase
 * sous la conversation se lisait en français, mais la ligne de l'historique gardait l'anglais :
 * « Your model provider is having problems right now. Wait a few minutes, then try again. »
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PAGE: RoutinesPage = {
  routines: [
    {
      id: "routine-veille",
      agentId: "general-assistant",
      schedule: "Every day at 09:00",
      scheduleFr: "Tous les jours à 09:00",
      timezone: "Europe/Paris",
      instruction: "Résumer la veille du jour.",
      title: "Veille du matin",
      channel: {
        id: "conversation-veille",
        name: "Assistant général",
        title: "Veille du matin",
        gone: false,
      },
      enabled: true,
      nextRunAt: "2026-12-07T08:00:00.000Z",
      lastRun: { status: "failed", at: "2026-12-06T08:00:00.000Z" },
    },
  ],
  sweep: { lastSweptAt: "2026-12-06T08:05:00.000Z", working: true },
};

const unnamed: RefusalAudience = {
  provider: UNNAMED_PROVIDER,
  signIn: false,
  personal: false,
};
const openai: RefusalAudience = { ...unnamed, provider: "OpenAI" };
const SAID = "You exceeded your current quota.";
/** Ce qu'une tâche programmée garde quand le fournisseur refuse : la phrase anglaise du serveur. */
const down = providerRefusalWords("provider_down", unnamed, "");
const billing = providerRefusalWords("billing", openai, SAID);
const OWN = "The routine's turn failed.";

const run = (id: string, error: string): RoutineRunRecord => ({
  id,
  status: "failed",
  startedAt: "2026-12-06T08:00:00.000Z",
  finishedAt: "2026-12-06T08:00:30.000Z",
  error,
  source: "schedule",
});

/** La liste, puis l'historique de la tâche ouvert, avec ses quatre exécutions en échec. */
async function history(historyLabel: RegExp) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/routines/routine-veille/runs"))
      return Response.json({
        runs: [
          run("down", down),
          run("billing", billing),
          run("own", OWN),
          run("coupee", RESUME_CUT_OFF_REASON),
        ],
      });
    if (path.startsWith("/api/routines")) return Response.json(PAGE);
    return Response.json({});
  }) as unknown as typeof fetch;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <RoutinesList /> }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: historyLabel }));
  await view.findByText(OWN);
  return view;
}

test("en français, le refus du fournisseur donné comme raison d'un échec se lit en français", async () => {
  setLocale("fr");
  const view = await history(/Historique des exécutions/);

  expect(
    view.getByText(providerRefusalWords("provider_down", unnamed, "", "fr")),
  ).toBeTruthy();
  // Ce que le fournisseur a répondu reste dans sa langue, cité dans la phrase française.
  const credit = view.getByText(
    providerRefusalWords("billing", openai, SAID, "fr"),
  );
  expect(credit.textContent).toContain(`« ${SAID} »`);
  expect(view.queryByText(down)).toBeNull();
  expect(view.queryByText(billing)).toBeNull();
  // Escouade (#1994) : une action autorisée que l'arrêt du serveur a coupée.
  expect(
    view.getByText(/Elle est peut-être déjà faite : vérifiez/),
  ).toBeTruthy();
  // Une autre raison passe telle quelle : mieux vaut l'anglais exact qu'une traduction inventée.
  expect(view.getByText(OWN)).toBeTruthy();
});

test("en anglais, la raison reste la phrase du serveur", async () => {
  setLocale("en");
  const view = await history(/Run history/);

  expect(view.getByText(down)).toBeTruthy();
  expect(view.getByText(billing)).toBeTruthy();
  expect(view.getByText(OWN)).toBeTruthy();
});
