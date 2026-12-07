// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { PageIntrouvable } from "@/components/layout/page-introuvable";
import { setLocale } from "@/lib/i18n";
import { Route as RootRoute } from "@/routes/__root";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : une adresse que l'application ne connaît pas renvoyait à l'accueil sans le dire
 * (`<Navigate to="/">` dans `__root.tsx`). Elle affiche maintenant « Page introuvable », au dessin de
 * l'application, avec un lien vers l'accueil, et l'adresse reste celle que la personne a ouverte.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The app's root, as `__root.tsx` configures its unknown addresses, over a home and one page. */
function open(path: string) {
  const root = createRootRoute({
    component: () => <Outlet />,
    notFoundComponent: RootRoute.options.notFoundComponent,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>home</p>,
  });
  const bots = createRoute({
    getParentRoute: () => root,
    path: "/bots",
    component: () => <p>bots</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, bots]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(<RouterProvider router={router} />);
  return { router, view };
}

test("the root route draws Page not found for an address it doesn't know", () => {
  expect(RootRoute.options.notFoundComponent).toBe(PageIntrouvable);
});

test("an unknown address says the page can't be found, and stays the address that was opened", async () => {
  const { router, view } = open("/nimporte-quoi");

  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Page not found",
  });
  expect(heading).toBeTruthy();
  expect(view.queryByText("home")).toBeNull();
  expect(router.state.location.pathname).toBe("/nimporte-quoi");
  expect(
    view.container.querySelector("main[data-page-introuvable]"),
  ).not.toBeNull();
});

test("its link goes home", async () => {
  const { router, view } = open("/bots/subventions/inconnu");

  const link = await view.findByRole("link", { name: "Back to home" });
  expect(link.getAttribute("href")).toBe("/");
  fireEvent.click(link);
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(await view.findByText("home")).toBeTruthy();
});

test("in French it reads Page introuvable, and names the product", async () => {
  setLocale("fr");
  const { view } = open("/inconnue");

  expect(
    await view.findByRole("heading", { level: 1, name: "Page introuvable" }),
  ).toBeTruthy();
  expect(view.getByRole("link", { name: "Retour à l'accueil" })).toBeTruthy();
  expect(view.container.textContent).toMatch(
    /Cette adresse ne mène à aucune page d(e |')\S+\./,
  );
});
