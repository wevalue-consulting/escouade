// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render } from "@testing-library/react";
import {
  PENDING_SHELL_MIN_MS,
  PENDING_SHELL_MS,
  pendingFrame,
} from "@/components/layout/pending-shell";
import { SIDEBAR_WIDTH_STORAGE_PREFIX } from "@/lib/sidebar";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#527) : tant que la garde de `_authed` attend `/api/me`, la coquille de l'application, et
 * plus un écran vide.
 *
 * Le routeur est celui de l'application en petit : une racine sans état d'attente, comme
 * `__root.tsx`, et une garde à la place de `_authed` qui porte les options de la vraie route
 * (`pendingComponent`, `pendingMs`, `pendingMinMs`), lues sur elle. Seul son `beforeLoad` est
 * remplacé, par une réponse que le test fait attendre.
 */

const { Route: Authed } = await import("@/routes/_authed");

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // `/api/me` ne répond pas : c'est le serveur lent de l'audit.
  globalThis.fetch = (() =>
    new Promise<Response>(() => {})) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Waits real time, with React's work flushed on the way out. */
async function elapse(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** The app at `path`, behind a guard that answers when the test says so. */
function openAt(path: string) {
  let answer: () => void = () => {
    throw new Error("The guard has not started");
  };
  const root = createRootRoute({ component: () => <Outlet /> });
  const authed = createRoute({
    getParentRoute: () => root,
    id: "_authed",
    beforeLoad: () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
    pendingComponent: Authed.options.pendingComponent,
    pendingMs: Authed.options.pendingMs,
    pendingMinMs: Authed.options.pendingMinMs,
    component: () => <Outlet />,
  });
  const page = createRoute({
    getParentRoute: () => authed,
    path: "$",
    component: () => <p>The page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, answer: () => act(() => answer()) };
}

const LOADING = "Loading the app…";

test("the real _authed route carries the shell and its delays", () => {
  expect(Authed.options.pendingMs).toBe(PENDING_SHELL_MS);
  expect(Authed.options.pendingMinMs).toBe(PENDING_SHELL_MIN_MS);
  expect(Authed.options.pendingComponent).toBeDefined();
  // Short enough to beat a blank screen, long enough to stay away on a fast server.
  expect(PENDING_SHELL_MS).toBeGreaterThanOrEqual(200);
  expect(PENDING_SHELL_MS).toBeLessThanOrEqual(500);
});

test("a guard that answers quickly shows no shell: nothing blinks", async () => {
  const { view, answer } = openAt("/");
  await elapse(PENDING_SHELL_MS / 3);
  expect(view.queryByLabelText(LOADING)).toBeNull();
  await answer();
  await elapse(PENDING_SHELL_MS);
  expect(view.getByText("The page")).toBeTruthy();
  expect(view.queryByLabelText(LOADING)).toBeNull();
});

test("a slow guard shows the shell, sidebar and page in skeletons, then the page", async () => {
  const { view, answer } = openAt("/channel/abc");
  await elapse(PENDING_SHELL_MS / 3);
  expect(view.queryByLabelText(LOADING)).toBeNull();

  await elapse(PENDING_SHELL_MS);
  // One thing for a screen reader: a named progress bar, not a live region.
  const loading = view.getByLabelText(LOADING);
  expect(loading.tagName).toBe("PROGRESS");
  // Not inside anything marked busy, which some screen readers skip, the progress bar with it.
  expect(loading.closest("[aria-busy=true]")).toBeNull();
  expect(loading.closest("[aria-hidden=true]")).toBeNull();
  const frame = view.container.querySelector<HTMLElement>(
    "[data-slot=sidebar-wrapper]",
  );
  // La marque est déjà en place dans la barre latérale, sans bandeau au-dessus de la page.
  expect(frame?.style.getPropertyValue("--sidebar-width")).toBe("340px");
  expect(view.container.querySelector("[data-slot=escouade-band]")).toBeNull();
  expect(
    frame?.querySelector("[data-slot=sidebar] [data-slot=sidebar-brand]"),
  ).toBeTruthy();
  expect(view.container.querySelector("[data-slot=sidebar]")).not.toBeNull();
  // The page panel keeps the slot the theme lays it out by, against the sidebar.
  const panel = view.container.querySelector("[data-pending-shell]");
  expect(panel?.getAttribute("data-slot")).toBe("sidebar-inset");

  const bars = Array.from(
    view.container.querySelectorAll<HTMLElement>("[data-pending-bar]"),
  );
  expect(bars.length).toBeGreaterThan(10);
  for (const bar of bars) {
    const classes = bar.className.split(/\s+/);
    // The shimmer only for somebody who has not asked for less motion.
    expect(classes).toContain("motion-safe:animate-pulse");
    expect(classes).not.toContain("animate-pulse");
    // The theme's colour, in light and dark alike: no palette hue.
    expect(classes).toContain("bg-foreground/10");
    // Hidden from a screen reader, which hears the progress bar instead.
    expect(bar.closest("[aria-hidden=true]")).not.toBeNull();
  }

  await answer();
  // Held for its minimum once shown, then the page.
  await elapse(PENDING_SHELL_MIN_MS + 100);
  expect(view.getByText("The page")).toBeTruthy();
  expect(view.queryByLabelText(LOADING)).toBeNull();
});

test("the shell keeps the sidebar width the person left for that screen", async () => {
  window.localStorage.setItem(`${SIDEBAR_WIDTH_STORAGE_PREFIX}admin`, "360");
  const { view } = openAt("/admin/people");
  await elapse(PENDING_SHELL_MS + 100);
  const frame = view.container.querySelector<HTMLElement>(
    "[data-slot=sidebar-wrapper]",
  );
  expect(frame?.style.getPropertyValue("--sidebar-width")).toBe("360px");
});

test("each screen's shell has that screen's sidebar, and onboarding none", () => {
  expect(pendingFrame("/")).toEqual({ name: "app", width: "340px" });
  expect(pendingFrame("/channel/abc")).toEqual({ name: "app", width: "340px" });
  expect(pendingFrame("/admin")).toEqual({ name: "admin", width: "300px" });
  expect(pendingFrame("/admin/people")).toEqual({
    name: "admin",
    width: "300px",
  });
  expect(pendingFrame("/settings/skills")).toEqual({
    name: "settings",
    width: "300px",
  });
  // A path that only starts with the same letters is the app's.
  expect(pendingFrame("/administration")).toEqual({
    name: "app",
    width: "340px",
  });
  expect(pendingFrame("/onboarding")).toBeNull();
  expect(pendingFrame("/decouvrir")).toBeNull();
});
