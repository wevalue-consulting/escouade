// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { authKeys } from "@/lib/auth/queries";
import {
  type ActivityItem,
  type BotActivity,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : la page Activité d'un collègue IA qui n'a encore rien fait empilait trois cartes
 * pareilles (« Rien n'est en cours… », « Rien n'est programmé. », « Aucune tâche… »). Quand tout est
 * vide, elle en montre une seule, qui dit ce qui apparaîtra et comment : lui écrire. Dès qu'une liste
 * a quelque chose, les sections reviennent, chacune avec sa phrase.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "subventions";

const ROUTINE: ActivityItem = {
  id: "routine:monday",
  kind: "routine",
  title: "Point du lundi",
  detail: "Chaque lundi à 8 h",
  status: "scheduled",
  at: "2026-12-07T08:00:00Z",
} as ActivityItem;

async function page(activity: BotActivity, agentName?: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(botLifecycleKeys.activity(BOT), activity);
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person",
    email: "person@example.test",
    role: "user",
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotActivitySections agentId={BOT} agentName={agentName} />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText(/No activity yet|In progress/);
  return view;
}

const EMPTY: BotActivity = {
  inProgress: [],
  scheduled: [],
  onDemand: [],
  completed: [],
} as BotActivity;

test("with nothing at all, one empty state says what will show here and how", async () => {
  const view = await page(EMPTY, "Subventions");

  expect(view.getByText("No activity yet")).toBeTruthy();
  expect(
    view.getByText(
      "This Bot's handoffs, routines, goals, follow-ups and approvals show up here. Message it to give it a first piece of work.",
    ),
  ).toBeTruthy();
  // Not three empty sections.
  expect(view.queryByRole("heading", { name: "In progress" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Scheduled" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Completed" })).toBeNull();
  expect(view.queryByText("Nothing is scheduled.")).toBeNull();
  expect(view.container.querySelectorAll('[data-slot="empty"]').length).toBe(1);
});

test("its button opens a conversation with this Bot", async () => {
  const view = await page(EMPTY, "Subventions");

  const link = view.getByRole("link", { name: "Message Subventions" });
  // Escouade (#505) : son adresse, qui ouvre le sujet en cours, ou un nouveau sans sujet.
  expect(link.getAttribute("href")).toBe(`/bots/${BOT}/conversation`);
});

test("without its name, the button still says what it does", async () => {
  const view = await page({ ...EMPTY, onDemand: undefined } as BotActivity);

  expect(view.getByRole("link", { name: "Message it" })).toBeTruthy();
});

test("as soon as one list has something, the sections come back, each with its own sentence", async () => {
  const view = await page({ ...EMPTY, scheduled: [ROUTINE] }, "Subventions");

  expect(view.queryByText("No activity yet")).toBeNull();
  expect(view.getByRole("heading", { name: "In progress" })).toBeTruthy();
  expect(view.getByRole("heading", { name: "Scheduled" })).toBeTruthy();
  expect(view.getByText("Point du lundi")).toBeTruthy();
  expect(view.getByText("Nothing is running or waiting on you.")).toBeTruthy();
});
