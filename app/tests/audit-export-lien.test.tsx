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
import { agentKeys } from "@/lib/agents/queries";
import {
  type RegistreProtection,
  registreProtectionQueryOptions,
} from "@/lib/audit/queries";
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import { seedAuditPage } from "./seed-audit-page";

/**
 * Escouade (#549) : l'export du registre est un lien de téléchargement, suivi par le navigateur, qui
 * écrit le fichier au fil de l'eau ; il n'a plus de plafond, donc plus d'avis « les N plus récents ».
 * Et la page dit si le registre tient contre le compte de base de données de l'application.
 */

beforeAll(() => GlobalRegistrator.register());

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

afterAll(() => GlobalRegistrator.unregister());

async function page(protection?: RegistreProtection) {
  const fetched: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    const body = String(input).includes("/registre/protection")
      ? {
          protege: false,
          compte: "openbot",
          proprietaire: "openbot",
          failles: ["superutilisateur"],
          purgeParLeProprietaire: false,
        }
      : {};
    return new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  seedAuditPage(queryClient, "", { events: [] });
  queryClient.setQueryData(agentKeys.list(false), []);
  if (protection)
    queryClient.setQueryData(
      registreProtectionQueryOptions().queryKey,
      protection,
    );
  const router = createRouter({
    routeTree: createRootRoute({ component: AuditRoute.options.component }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, fetched };
}

test("the export is a download link for the whole filtered period, fetched by the browser itself", async () => {
  const { view, fetched } = await page();
  const link = (await view.findByText("Export CSV")).closest("a");
  expect(link?.getAttribute("href")).toBe("/api/admin/audit-events?format=csv");
  expect(link?.hasAttribute("download")).toBe(true);
  // Nothing is held in the page: no request for the file, and no note about a cap.
  expect(fetched.filter((url) => url.includes("format=csv"))).toEqual([]);
  expect(view.queryByText(/newest .* events/)).toBeNull();
});

test("a protected trail says so, with the account and the retention floor", async () => {
  const { view } = await page({
    protege: true,
    compte: "escouade_app",
    proprietaire: "escouade_registre",
    failles: [],
    purgeParLeProprietaire: true,
    conservation: { jours: 365 },
  });
  expect(
    await view.findByText("Protected against the application's account"),
  ).toBeTruthy();
  const description = view.getByText(/escouade_app account adds and reads/);
  expect(description.textContent).toContain("at least 365 days");
  expect(view.getByText(/SHA-256/).textContent).toContain("sha256sum");
});

test("a trail that is not protected says what the account can still do, and where to read how", async () => {
  const { view } = await page({
    protege: false,
    compte: "openbot",
    proprietaire: "openbot",
    failles: ["superutilisateur", "proprietaire"],
    purgeParLeProprietaire: false,
  });
  expect(await view.findByText("Not protected")).toBeTruthy();
  const description = view.getByText(/openbot account can change or delete/);
  expect(description.textContent).toContain("it is a superuser");
  expect(description.textContent).toContain("it owns the audit table");
  expect(description.textContent).toContain("Protect the trail");
});
