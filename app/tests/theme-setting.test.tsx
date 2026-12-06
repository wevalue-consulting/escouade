// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/*
 * Paramètres, Apparence, Thème : le système, clair ou sombre (Modern Web Guidance,
 * « dark-mode-toggle »). La page, le fournisseur et le stockage sont les vrais ; seul le système est
 * simulé, pour le faire changer pendant le test.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { LEGACY_THEME_STORAGE_KEY, THEME_STORAGE_KEY } from "@/lib/theme";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { settleReactWork } from "./settle-react-work";

/** Le réglage du système, qu'un test peut changer comme le ferait le système à la tombée du jour. */
const system = {
  dark: false,
  listeners: new Set<() => void>(),
  set(dark: boolean) {
    this.dark = dark;
    for (const listener of this.listeners) listener();
  },
};

const originalFetch = global.fetch;
let originalMatchMedia: typeof window.matchMedia;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
  originalMatchMedia = window.matchMedia;
});
beforeEach(() => {
  system.dark = false;
  system.listeners.clear();
  window.matchMedia = ((query: string) => ({
    media: query,
    get matches() {
      return query === "(prefers-color-scheme: dark)" && system.dark;
    },
    addEventListener: (_: string, listener: () => void) =>
      system.listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      system.listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  for (const old of document.head.querySelectorAll('meta[name="color-scheme"]'))
    old.remove();
  const meta = document.createElement("meta");
  meta.name = "color-scheme";
  meta.content = "light dark";
  document.head.append(meta);
  // Les autres lignes de la page lisent le serveur ; aucune n'est vérifiée ici.
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  window.matchMedia = originalMatchMedia;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function renderGeneral() {
  const Page = GeneralRoute.options.component as ComponentType;
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Page />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

const drawn = () => ({
  dark: document.documentElement.classList.contains("dark"),
  meta: document
    .querySelector('meta[name="color-scheme"]')
    ?.getAttribute("content"),
});

const stored = () => ({
  theme: window.localStorage.getItem(THEME_STORAGE_KEY),
  legacy: window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY),
});

test("par défaut, le thème suit le système, le dit, et ne garde rien", async () => {
  const view = renderGeneral();
  const select = await view.findByRole("combobox", { name: "Theme" });
  expect(select.textContent).toContain("System (currently light)");
  expect(drawn()).toEqual({ dark: false, meta: "light dark" });

  act(() => system.set(true));
  await waitFor(() => expect(drawn().dark).toBe(true));
  expect(select.textContent).toContain("System (currently dark)");
  expect(drawn().meta).toBe("light dark");
  expect(stored()).toEqual({ theme: null, legacy: null });
});

test("l'ancien « light », écrit à chaque chargement, rend la main au système", async () => {
  window.localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "light");
  system.dark = true;
  renderGeneral();
  await waitFor(() => expect(stored()).toEqual({ theme: null, legacy: null }));
  expect(drawn()).toEqual({ dark: true, meta: "light dark" });
});

test("l'ancien « dark » reste sombre", async () => {
  window.localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "dark");
  renderGeneral();
  await waitFor(() =>
    expect(stored()).toEqual({ theme: "dark", legacy: null }),
  );
  expect(drawn()).toEqual({ dark: true, meta: "dark" });
});

test("choisir Sombre le garde, même quand le système change ; Système l'efface", async () => {
  const user = userEvent.setup({ document });
  const view = renderGeneral();
  await user.click(await view.findByRole("combobox", { name: "Theme" }));
  await user.click(await view.findByRole("option", { name: "Dark" }));
  await waitFor(() => expect(drawn()).toEqual({ dark: true, meta: "dark" }));
  expect(stored().theme).toBe("dark");

  // Le système passe en sombre, puis revient en clair : le choix reste.
  act(() => system.set(true));
  act(() => system.set(false));
  expect(drawn()).toEqual({ dark: true, meta: "dark" });
  expect(stored().theme).toBe("dark");

  await user.click(view.getByRole("combobox", { name: "Theme" }));
  await user.click(
    await view.findByRole("option", { name: "System (currently light)" }),
  );
  await waitFor(() =>
    expect(drawn()).toEqual({ dark: false, meta: "light dark" }),
  );
  expect(stored().theme).toBeNull();
});

test("choisir Clair écarte un système sombre", async () => {
  system.dark = true;
  const user = userEvent.setup({ document });
  const view = renderGeneral();
  await user.click(await view.findByRole("combobox", { name: "Theme" }));
  await user.click(await view.findByRole("option", { name: "Light" }));
  await waitFor(() => expect(drawn()).toEqual({ dark: false, meta: "light" }));
  expect(stored().theme).toBe("light");
});

test("un choix fait dans un autre onglet est suivi", async () => {
  const view = renderGeneral();
  const select = await view.findByRole("combobox", { name: "Theme" });
  act(() => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    window.dispatchEvent(
      new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "dark" }),
    );
  });
  await waitFor(() => expect(drawn()).toEqual({ dark: true, meta: "dark" }));
  expect(select.textContent).toContain("Dark");
});

/*
 * Escouade (#182, spec 09, question 2) : les habillages d'OpenBot ne sont pas retenus. Apparence
 * propose le thème et la langue, et aucun habillage, sans condition.
 */
test("Apparence ne propose aucun habillage", async () => {
  const view = renderGeneral();
  await view.findByRole("combobox", { name: "Theme" });
  expect(view.queryByRole("combobox", { name: "Skin" })).toBeNull();
  expect(view.queryByText("Skin")).toBeNull();
  for (const name of ["OpenDots", "OpenDuet", "OpenFuse"])
    expect(view.container.textContent).not.toContain(name);
});
