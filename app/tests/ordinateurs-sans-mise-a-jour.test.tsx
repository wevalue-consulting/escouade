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
import { cleanup, render, within } from "@testing-library/react";
import { ComputersPage } from "@/components/manage/computers-page";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";
import { type ComputerFleet, computerKeys } from "@/lib/computers/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#321) : la mise à jour d'un ordinateur est retirée. Seul le fournisseur `Sandbox`
 * savait dire qu'un ordinateur tournait sur une image plus ancienne, et il est parti avec #303 :
 * le bouton « Mettre à jour l'ordinateur » ne pouvait plus s'afficher, et sa route répondait 503.
 *
 * L'écran d'Administration > Ordinateurs garde ses deux autres actions, Arrêter et Réinitialiser,
 * et ne propose plus de mise à jour, même devant un serveur plus ancien qui annoncerait encore
 * `updateAvailable`.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * Un ordinateur en marche, tel qu'un serveur d'avant #321 pouvait encore le lister : avec
 * `updateAvailable`, que le type de l'app ne connaît plus.
 */
const fromAnOlderServer = {
  computer: "person:ada",
  kind: "person" as const,
  personId: "ada",
  person: { name: "Ada", email: "ada@example.test" },
  running: true,
  startedAt: "2026-12-06T08:00:00.000Z",
  egress: null,
  updateAvailable: true,
};
const fleet: ComputerFleet = {
  isolation: "per-person",
  computers: [fromAnOlderServer],
};

async function renderTeamPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(computerKeys.fleet(), fleet);
  client.setQueryData(agentKeys.list(true), []);
  client.setQueryData(agentKeys.list(false), [] as AgentProfile[]);
  client.setQueryData(hostAccessKeys.status(), {
    connected: false,
    grants: [],
    pending: [],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <ComputersPage /> }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("heading", { name: "Computers" });
  return view;
}

test("l'écran des ordinateurs garde Arrêter et Réinitialiser, et ne propose plus de mise à jour", async () => {
  const view = await renderTeamPage();
  const row = view
    .getByTitle("person:ada")
    .closest("[data-slot=item]") as HTMLElement;

  expect(
    within(row).getByRole("button", { name: "Stop browser" }),
  ).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Reset" })).toBeTruthy();
  expect(within(row).queryByRole("button", { name: "Update computer" })).toBe(
    null,
  );

  const text = view.container.textContent ?? "";
  expect(text).not.toContain("Update available");
  expect(text).not.toContain("Update computer");
  expect(text).toContain("Both show in");

  // La réinitialisation, l'autre action confirmée de l'écran, ouvre toujours son dialogue.
  within(row).getByRole("button", { name: "Reset" }).click();
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Reset Ada's computer?");
});
