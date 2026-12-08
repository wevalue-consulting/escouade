// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { stepsNotRecorded } from "@/lib/audit/not-recorded-words";
import { type Locale, locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { settleReactWork } from "./settle-react-work";

/**
 * #522 : retirer une personne (Administration › Personnes › Retirer) retire aussi ses accès aux
 * connecteurs. Un registre qui échoue sur l'un d'eux n'arrête plus le retrait : le serveur répond
 * comme d'un retrait fait, avec `notRecorded`, le nombre de lignes que le registre n'a pas pu
 * inscrire. La page le dit à part, en alerte, au lieu de ne rien dire.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const MEMBER = {
  id: "membre-1",
  email: "alice@example.test",
  name: "Membre Un",
  image: null,
  role: "user",
  providers: [],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
};

/** Ce que la route d'accès répond au retrait. */
let accessAnswer: Record<string, unknown>;
const writes: string[] = [];
let directory:
  | { services: string[]; scim: boolean; empty: string[] }
  | undefined;
let writtenServices: unknown;
let before: Locale;
const originalFetch = global.fetch;

beforeEach(() => {
  before = locale();
  setLocale("fr");
  directory = undefined;
  writtenServices = undefined;
  writes.length = 0;
  queryClient.clear();
  accessAnswer = { person: { ...MEMBER, revoked: true } };
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        if (path.endsWith("/services"))
          writtenServices = JSON.parse(String(init.body)).services;
        writes.push(`${init.method} ${path}`);
        return Response.json(accessAnswer);
      }
      if (path === "/api/admin/people")
        return Response.json({
          people: [{ ...MEMBER, services: ["Finances"] }],
          nextCursor: null,
          directory,
        });
      if (path === "/api/me")
        return Response.json({
          user: { id: "admin-1", email: "admin@example.test", name: "Admin" },
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
  setLocale(before);
});

function draw() {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const page = (
    PeopleRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/admin/people",
    path: "/admin/people",
    getParentRoute: () => authed,
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([page as never])]),
    history: createMemoryHistory({ initialEntries: ["/admin/people"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

describe("#522 : retirer une personne dont le registre a manqué une partie du retrait", () => {
  test("la page le dit à part, en alerte, avec le nombre de lignes manquées", async () => {
    accessAnswer = { person: { ...MEMBER, revoked: true }, notRecorded: 2 };
    const { view, user } = draw();

    await user.click(await view.findByRole("button", { name: "Retirer" }));

    await waitFor(() =>
      expect(writes).toEqual([`POST /api/admin/people/${MEMBER.id}/access`]),
    );
    const said = await view.findByText(stepsNotRecorded(2));
    expect(said.getAttribute("role")).toBe("alert");
    expect(said.textContent).toContain("2 étapes");
  });

  test("un retrait entièrement inscrit n'en dit rien de plus", async () => {
    const { view, user } = draw();

    await user.click(await view.findByRole("button", { name: "Retirer" }));

    await waitFor(() =>
      expect(writes).toEqual([`POST /api/admin/people/${MEMBER.id}/access`]),
    );
    expect(view.queryByText(/Le registre n'a pas pu inscrire/)).toBeNull();
  });
});

test("les services déclarés se choisissent et les services vides restent visibles", async () => {
  directory = {
    services: ["Finances", "Archives"],
    empty: ["Archives"],
    scim: false,
  };
  const { view, user } = draw();
  expect(
    await view.findByRole("form", { name: "Services d'alice@example.test" }),
  ).toBeTruthy();
  const archives = await view.findByRole("checkbox", { name: "Archives" });
  expect(
    (view.getByRole("checkbox", { name: "Finances" }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(view.getByText(/Services sans membre connu/).textContent).toContain(
    "Archives",
  );
  await user.click(archives);
  await user.click(view.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() =>
    expect(writtenServices).toEqual(["Finances", "Archives"]),
  );
});

test("l'annuaire rend les services en lecture seule", async () => {
  directory = { services: ["Finances"], empty: [], scim: true };
  const { view } = draw();
  expect(await view.findByText("Géré par l'annuaire")).toBeTruthy();
  expect(view.getByText("Finances")).toBeTruthy();
  expect(view.queryByRole("checkbox")).toBeNull();
});
