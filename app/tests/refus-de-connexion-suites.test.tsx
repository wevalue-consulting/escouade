// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authKeys } from "@/lib/auth/queries";
import { searchWithoutRefusal, signPageUrlFor } from "@/lib/auth/resume";
import { locale, setLocale } from "@/lib/i18n";

/**
 * Escouade (#510) : les suites de la page de connexion après un refus (PR 484).
 * - Le refus quitte l'adresse une fois lu : recharger la page ne le fait plus relire.
 * - Une personne refusée pendant une autorisation en cours revient ici avec son `flow_id`.
 * - Le bandeau « connexion d'organisation exigée » s'efface quand l'alerte `sso_required` le dit déjà.
 */

type Starter = (
  who: string,
  start: unknown,
  callbackURL?: string,
  errorCallbackURL?: string,
) => Promise<void>;
const realAuthClient = { ...(await import("@/lib/auth/client")) };
const started: Parameters<Starter>[] = [];
const spy: Starter = async (...args) => {
  started.push(args);
};
mock.module("@/lib/auth/client", () => ({
  providerName: realAuthClient.providerName,
  signInWith: (...args: Parameters<Starter>) => spy(...args),
  signInWithEmailDomain: (...args: Parameters<Starter>) => spy(...args),
}));
const { Route } = await import("@/routes/sign");

const ORIGIN = "http://localhost:3010";
const setURL = (url: string) =>
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);

beforeAll(() => {
  GlobalRegistrator.register();
  setURL(`${ORIGIN}/`);
});
afterEach(() => {
  cleanup();
  started.length = 0;
  setURL(`${ORIGIN}/`);
});
afterAll(() => {
  mock.module("@/lib/auth/client", () => realAuthClient);
  GlobalRegistrator.unregister();
});

/**
 * La page de connexion à cette adresse. Le routeur du test tient sa propre histoire en mémoire ;
 * la fenêtre est mise à la même adresse, comme dans le navigateur, pour lire ce que la page en fait.
 */
function renderSignAt(
  entry: string,
  options: { ssoRequired?: boolean; provider?: "okta" | "proconnect" } = {},
) {
  setURL(`${ORIGIN}${entry}`);
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), {
    providers: [options.provider ?? "proconnect"],
    sso: true,
    ssoRequired: options.ssoRequired ?? false,
  });
  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [entry] }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

/**
 * Escouade (#510, revue de la PR 515) : la page avec l'historique du navigateur, comme dans
 * l'application (`app/src/router.tsx` n'en donne pas d'autre). `@tanstack/history` prévient alors
 * le routeur de chaque `history.replaceState`, et le routeur relit l'adresse : c'est ce qu'un
 * historique en mémoire ne montre pas. Rend aussi le routeur, pour attendre qu'il ait relu.
 */
function renderSignInBrowser(
  entry: string,
  options: { ssoRequired?: boolean } = {},
) {
  setURL(`${ORIGIN}${entry}`);
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), {
    providers: ["proconnect"],
    sso: true,
    ssoRequired: options.ssoRequired ?? false,
  });
  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createBrowserHistory(),
  } as never) as unknown as {
    state: { location: { search: Record<string, unknown> } };
  };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return {
    view,
    router,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

const REMOVED_EN = "An admin has removed your access to";
const ORGANIZATION_EN =
  "Your organization requires you to sign in with your company account";

/* 1. Le refus quitte l'adresse. */

test("le refus lu, error et error_description quittent l'adresse sans rechargement ; les autres paramètres, le fragment et l'état de l'historique restent tels quels", async () => {
  const entry =
    "/sign?flow_id=a%20b%2Fc&error=access_removed&error_description=x%20y&autre=1#ancre";
  setURL(`${ORIGIN}${entry}`);
  window.history.replaceState({ marque: 510 }, "", entry);
  const { view } = renderSignAt(entry);
  const alert = await view.findByRole("alert");
  await waitFor(() =>
    expect(window.location.search).toBe("?flow_id=a%20b%2Fc&autre=1"),
  );
  expect(window.location.pathname).toBe("/sign");
  expect(window.location.hash).toBe("#ancre");
  expect(window.history.state).toEqual({ marque: 510 });
  // La phrase reste affichée.
  expect(alert.textContent).toContain(REMOVED_EN);
});

test("sans refus, l'adresse n'est pas touchée", async () => {
  const entry = "/sign?flow_id=h1";
  const { view } = renderSignAt(entry);
  await view.findByText(/Continue with ProConnect/);
  expect(`${window.location.pathname}${window.location.search}`).toBe(entry);
});

test("searchWithoutRefusal ne retire que les paramètres du refus, et garde chaque autre paire telle qu'elle était écrite", () => {
  expect(searchWithoutRefusal("?error=x")).toBe("");
  expect(searchWithoutRefusal("")).toBe("");
  expect(
    searchWithoutRefusal("?flow_id=a%20b&error=x&error_description=y+z&n=1+2"),
  ).toBe("?flow_id=a%20b&n=1+2");
  // Une clé encodée reste la même clé.
  expect(searchWithoutRefusal("?err%6Fr=x&e=1")).toBe("?e=1");
  // Une valeur qui contient le nom n'est pas une clé.
  expect(searchWithoutRefusal("?note=error&flow_id=f")).toBe(
    "?note=error&flow_id=f",
  );
});

/* 2. Le refus garde le flow_id. */

test("en se connectant avec un handle, la page donne au fournisseur une adresse de refus sur cette origine qui le garde ; sans handle, aucune", async () => {
  const withHandle = renderSignAt("/sign?flow_id=h1");
  await withHandle.user.click(
    await withHandle.view.findByText(/Continue with ProConnect/),
  );
  await waitFor(() => expect(started).toHaveLength(1));
  expect(started[0]?.[3]).toBe(`${ORIGIN}/sign?flow_id=h1`);
  cleanup();
  started.length = 0;

  const without = renderSignAt("/sign");
  await without.user.click(
    await without.view.findByText(/Continue with ProConnect/),
  );
  await waitFor(() => expect(started).toHaveLength(1));
  expect(started[0]).toHaveLength(4);
  expect(started[0]?.[3] === undefined).toBe(true);
});

test("le formulaire de l'adresse professionnelle donne la même adresse de refus", async () => {
  const { view, user } = renderSignAt("/sign?flow_id=h1");
  await user.type(
    await view.findByPlaceholderText(/you@company.com/),
    "agent@administration.test",
  );
  await user.click(view.getByText(/Continue with your company account/));
  await waitFor(() => expect(started).toHaveLength(1));
  expect(started[0]?.[3]).toBe(`${ORIGIN}/sign?flow_id=h1`);
});

test("signPageUrlFor encode le handle comme une valeur sur cette origine, et n'en fait jamais une destination", () => {
  for (const handle of ["https://evil.test/", "a b&c/../d", "//evil.test"]) {
    const url = new URL(signPageUrlFor("https://app.example", handle) ?? "");
    expect([handle, url.origin, url.pathname, [...url.searchParams]]).toEqual([
      handle,
      "https://app.example",
      "/sign",
      [["flow_id", handle]],
    ]);
  }
  // Inutilisable : aucun handle, ni vide ni trop long, et aucune erreur.
  expect(signPageUrlFor("https://app.example", undefined) === undefined).toBe(
    true,
  );
  expect(signPageUrlFor("https://app.example", "") === undefined).toBe(true);
  expect(
    signPageUrlFor("https://app.example", "x".repeat(5000)) === undefined,
  ).toBe(true);
});

/* 3. Une seule phrase pour la connexion d'organisation exigée. */

test("revenue du refus sso_required, la page dit une fois que la connexion d'organisation est exigée, dans l'alerte, qui précise le fournisseur", async () => {
  const { view } = renderSignAt(
    `/sign?error=${SIGN_IN_REFUSAL_CODES.ssoRequired}`,
    { ssoRequired: true },
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("not through that provider");
  expect(view.container.textContent?.split(ORGANIZATION_EN).length ?? 0).toBe(
    2,
  );
});

test("sans ce refus, le bandeau dit que la connexion d'organisation est exigée, comme avant", async () => {
  const { view } = renderSignAt("/sign", { ssoRequired: true });
  await view.findByText(new RegExp(ORGANIZATION_EN));
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.container.textContent?.split(ORGANIZATION_EN).length ?? 0).toBe(
    2,
  );
});

test("un autre refus n'efface pas le bandeau", async () => {
  const { view } = renderSignAt(
    `/sign?error=${SIGN_IN_REFUSAL_CODES.accessRemoved}`,
    { ssoRequired: true },
  );
  await view.findByRole("alert");
  expect(view.container.textContent).toContain(ORGANIZATION_EN);
});

test("à la tentative suivante, l'alerte part et le bandeau revient : rien de ce qu'il disait n'est perdu", async () => {
  const { view, user } = renderSignAt(
    `/sign?error=${SIGN_IN_REFUSAL_CODES.ssoRequired}`,
    { ssoRequired: true },
  );
  await view.findByRole("alert");
  await user.type(
    await view.findByPlaceholderText(/you@company.com/),
    "agent@administration.test",
  );
  await user.click(view.getByText(/Continue with your company account/));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(view.container.textContent?.split(ORGANIZATION_EN).length ?? 0).toBe(
    2,
  );
});

/* Avec l'historique du navigateur, comme dans l'application. */

const BROWSER_ENTRY = `/sign?error=${SIGN_IN_REFUSAL_CODES.ssoRequired}&flow_id=f%201%2F2&autre=a%20b#ancre`;

test("avec l'historique du navigateur, le routeur relit l'adresse sans le refus, et la page dit toujours une seule fois que la connexion d'organisation est exigée", async () => {
  const { view, router } = renderSignInBrowser(BROWSER_ENTRY, {
    ssoRequired: true,
  });
  await view.findByRole("alert");
  // Le refus quitte l'adresse, le reste demeure tel qu'il était écrit…
  await waitFor(() =>
    expect(window.location.search).toBe("?flow_id=f%201%2F2&autre=a%20b"),
  );
  expect(window.location.hash).toBe("#ancre");
  // … et le routeur l'a relue : il ne voit plus `error`, mais garde le handle.
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      flow_id: "f 1/2",
      autre: "a b",
    }),
  );
  await waitFor(() =>
    expect(view.container.textContent?.split(ORGANIZATION_EN).length ?? 0).toBe(
      2,
    ),
  );
  expect(view.getByRole("alert").textContent).toContain(
    "not through that provider",
  );
});

test("avec l'historique du navigateur, la tentative suivante efface l'alerte et rend le bandeau", async () => {
  const { view, user, router } = renderSignInBrowser(BROWSER_ENTRY, {
    ssoRequired: true,
  });
  await view.findByRole("alert");
  await waitFor(() =>
    expect("error" in router.state.location.search).toBe(false),
  );
  await user.type(
    await view.findByPlaceholderText(/you@company.com/),
    "agent@administration.test",
  );
  await user.click(view.getByText(/Continue with your company account/));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(view.container.textContent?.split(ORGANIZATION_EN).length ?? 0).toBe(
    2,
  );
  // Le handle est toujours celui de l'adresse, encodé dans l'adresse de refus.
  expect(started.at(-1)?.[3]).toBe(`${ORIGIN}/sign?flow_id=f%201%2F2`);
});

test("l'ouverture du fournisseur Okta se lit avec une élision", async () => {
  const langue = locale();
  setLocale("fr");
  try {
    const { view, user } = renderSignAt("/sign", { provider: "okta" });
    await user.click(
      await view.findByRole("button", { name: "S'identifier avec Okta" }),
    );
    expect(
      await view.findByRole("button", { name: "Ouverture d'Okta…" }),
    ).toBeTruthy();
  } finally {
    setLocale(langue);
  }
});
