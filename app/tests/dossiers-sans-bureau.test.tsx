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
import { ComputersPage } from "@/components/manage/computers-page";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  hostAccessKeys,
  hostAccessQueryOptions,
  NO_DESKTOP,
} from "@/lib/computers/host-access";
import { type ComputerFleet, computerKeys } from "@/lib/computers/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#181) : le serveur ne monte plus `/api/host-access`, qui répond 404. L'écran
 * Administration > Ordinateurs lit ce 404 comme « pas de bureau » : la section « Dossiers de cet
 * ordinateur » reste masquée, sans alerte, et la page ne relance plus la route toutes les 2 s.
 */

beforeAll(() => GlobalRegistrator.register());
const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Un serveur sans `/api/host-access` : 404, comme Hono sur une route non montée. */
function sansHostAccess() {
  const demandes: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    demandes.push(String(url));
    return new Response("404 Not Found", { status: 404 });
  }) as unknown as typeof fetch;
  return demandes;
}

test("un 404 de /api/host-access se lit « pas de bureau »", async () => {
  sansHostAccess();
  const options = hostAccessQueryOptions();
  const queryFn = options.queryFn;
  if (!queryFn) throw new Error("la lecture n'a pas de queryFn");
  await expect(queryFn({} as never)).resolves.toEqual(NO_DESKTOP);
  expect(NO_DESKTOP.desktop).toBe(false);
});

test("une autre erreur reste une erreur", async () => {
  globalThis.fetch = (async () =>
    new Response("{}", { status: 500 })) as unknown as typeof fetch;
  const queryFn = hostAccessQueryOptions().queryFn;
  if (!queryFn) throw new Error("la lecture n'a pas de queryFn");
  await expect(queryFn({} as never)).rejects.toThrow();
});

test("sans bureau, plus de relance ; avec un bureau, toutes les 2 s", () => {
  const relance = hostAccessQueryOptions().refetchInterval;
  if (typeof relance !== "function")
    throw new Error("la relance devrait dépendre de la réponse");
  const avec = (data: unknown) =>
    relance({ state: { data } } as never) as number | false;
  expect(avec(NO_DESKTOP)).toBe(false);
  expect(
    avec({ connected: true, desktop: true, grants: [], pending: [] }),
  ).toBe(2_000);
  expect(avec(undefined)).toBe(2_000);
});

const fleet: ComputerFleet = { isolation: "per-person", computers: [] };

test("Administration > Ordinateurs, devant un 404 : ni section des dossiers, ni alerte, une seule demande", async () => {
  const demandes = sansHostAccess();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(computerKeys.fleet(), fleet);
  client.setQueryData(agentKeys.list(true), [] as AgentProfile[]);
  client.setQueryData(agentKeys.list(false), [] as AgentProfile[]);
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
  // La lecture du statut a eu lieu, et a rendu « pas de bureau ».
  const statut = () => client.getQueryData<unknown>(hostAccessKeys.status());
  for (let i = 0; i < 50 && !statut(); i++) await Bun.sleep(10);
  expect(statut()).toEqual(NO_DESKTOP);
  await settleReactWork();

  const texte = view.container.textContent ?? "";
  expect(texte).not.toContain("Folders on this computer");
  expect(texte).not.toContain("Folder access could not be loaded.");
  expect(view.queryByRole("alert")).toBe(null);
  expect(
    demandes.filter((url) => url.startsWith("/api/host-access")),
  ).toHaveLength(1);
});
