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
import userEvent from "@testing-library/user-event";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** #1861 : « Publie dans » ne propose jamais un groupe, que le serveur refuse aussi. */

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

const conversation = (id: string, summary: string, agentIds: string[]) => ({
  id,
  name: "Budget",
  agentIds,
  active: true,
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: "2026-12-22T10:00:00Z",
  pinned: false,
  lastReadAt: null,
});

function draw() {
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith("/api/channels"))
      return Response.json({
        channels: [
          conversation("directe", "Clôture du mois", ["budget"]),
          conversation("groupe", "Point d'équipe", ["budget", "courrier"]),
        ],
        nextCursor: null,
      });
    if (path.startsWith("/api/agents"))
      return Response.json({
        agents: path.includes("hidden=true")
          ? []
          : [{ id: "budget", name: "Budget", avatarSeed: "budget" }],
      });
    return Response.json({});
  }) as unknown as typeof fetch;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <NewRoutinePage agentId="budget" />,
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("« Publie dans » propose la conversation directe, pas le groupe", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name: /Posts in/ }));
  await view.findByRole("option", { name: "Clôture du mois" });
  expect(
    view.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["A new conversation", "Clôture du mois"]);
});
