import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  markConversationTab,
  takeConversationTab,
} from "@/lib/connections/conversation-tab";
import { setLocale } from "@/lib/i18n";
import { identityKeys } from "@/lib/identity/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { Route } from "@/routes/_authed/_app/connections.index";

/**
 * EVERY ONE-SHOT PARAMETER THIS SCREEN CONSUMES IS DROPPED FROM THE URL, NOT JUST `?linked=`.
 *
 * All three — `?connected=failed` from the Composio OAuth callback, `?authorized=<code>` from the
 * brokered per-action verifier, `?linked=` from the GitHub account-link callback — report something
 * that has already happened: read once, and then over. A parameter left in the address bar is read
 * again on every reload and on every back-navigation, so news that is minutes old is redrawn as
 * though it had just happened — somebody is told again that their account could not be connected,
 * or that there is no authorization in progress, about an attempt they have since finished.
 * `?linked=` was stripped and the other two were not.
 *
 * THE NOTICE STILL HAS TO BE DRAWN, which is the other half of the claim and the reason the strip
 * cannot be a bare navigate on mount: the screen reads each value once into state, draws the
 * sentence from that, and only the URL is cleaned. A test asserting an empty URL alone would be
 * satisfied by a screen that says nothing at all.
 */

const PATH = "/connections";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  // Let React's scheduler drain before the DOM globals it reads go away.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

type TestRouter = { state: { location: { search: unknown; href: string } } };

function renderScreen(search: string, catalogue: unknown[] = []) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Seeded rather than fetched: this screen's data is not what is under test here.
  queryClient.setQueryData(pluginKeys.page(), { servers: [], catalogue });
  queryClient.setQueryData(pluginKeys.connections(), { connections: [] });
  queryClient.setQueryData(identityKeys.links(), []);
  queryClient.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });

  const root = createRootRoute({ component: () => <Outlet /> });
  const screen = Route.update({
    id: PATH,
    path: PATH,
    getParentRoute: () => root,
  } as never);
  // The route tree is assembled by hand, so its types cannot describe it.
  const router = createRouter({
    routeTree: root.addChildren([screen]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [`${PATH}${search}`] }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router: router as TestRouter };
}

/** What the address bar holds now, as the router sees it. */
const searchOf = (router: TestRouter) => router.state.location.search;

test("?connected=failed is said once and then dropped from the URL", async () => {
  markConversationTab(window, "notion");
  const { view, router } = renderScreen("?connected=failed");
  await view.findByText(/Couldn't connect that account/);
  expect(takeConversationTab()).toBeNull();
  await waitFor(() => expect(searchOf(router)).toEqual({}));
  // And the sentence survives the strip: the news is read once, not withdrawn.
  expect(view.queryByText(/Couldn't connect that account/)).not.toBeNull();
  expect(router.state.location.href).toBe(PATH);
});

// Escouade (#74) : le fournisseur a rendu un compte qui n'est pas à l'adresse de la personne.
test("?connected=other-account says the account isn't at their address, and what to do", async () => {
  const { view, router } = renderScreen("?connected=other-account");
  await view.findByText(/That account isn't at your .* address/);
  expect(view.queryByText(/sign their account out/)).not.toBeNull();
  // Not the generic failure as well: one sentence, the one that says what to do.
  expect(view.queryByText(/Couldn't connect that account/)).toBeNull();
  await waitFor(() => expect(searchOf(router)).toEqual({}));
});

/*
 * Escouade (#313) : la phrase nomme le fournisseur chez qui vit le compte, et donne les deux causes.
 * Avant, elle citait ProConnect pour tous, et ne parlait que d'une autre session restée ouverte, alors
 * qu'un alias ou un compte personnel Google ou Notion est refusé aussi.
 */
for (const { code, provider, signOut } of [
  {
    code: "other-account-google",
    provider: /That Google account isn't at your .* address/,
    signOut: /sign their account out at Google/,
  },
  {
    code: "other-account-notion",
    provider: /That Notion account isn't at your .* address/,
    signOut: /sign their account out at Notion/,
  },
  {
    code: "other-account-identity-provider",
    provider: /The account your identity provider returned isn't at your/,
    signOut: /signed in to that provider \(ProConnect, for instance\)/,
  },
]) {
  test(`?connected=${code} names where the account lives, and both causes`, async () => {
    const { view, router } = renderScreen(`?connected=${code}`);
    const notice = await view.findByText(provider);
    // Une autre personne restée connectée chez ce fournisseur, et quoi faire.
    expect(notice.textContent).toMatch(/someone else is still signed in/);
    expect(notice.textContent).toMatch(signOut);
    // Ou son propre compte à une autre adresse.
    expect(notice.textContent).toMatch(
      /your own .*account under another address/,
    );
    // ProConnect n'est cité que pour le fournisseur d'identité.
    expect(notice.textContent?.includes("ProConnect")).toBe(
      code === "other-account-identity-provider",
    );
    expect(view.queryByText(/Couldn't connect that account/)).toBeNull();
    await waitFor(() => expect(searchOf(router)).toEqual({}));
  });
}

test("en français, la phrase nomme Google, Notion ou le fournisseur d'identité, et ProConnect pour ce dernier seul (#313)", async () => {
  setLocale("fr");
  try {
    for (const { code, provider } of [
      { code: "other-account-google", provider: "Google" },
      { code: "other-account-notion", provider: "Notion" },
      {
        code: "other-account-identity-provider",
        provider: "votre fournisseur d'identité",
      },
    ]) {
      const { view } = renderScreen(`?connected=${code}`);
      const notice = await view.findByText(/n'est pas à votre adresse dans/);
      const text = notice.textContent ?? "";
      expect(text).toContain(provider);
      expect(text).toContain("rien n'a été enregistré");
      // Les deux causes : une autre personne restée connectée, ou son compte à une autre adresse.
      expect(text).toContain("une autre personne est restée connectée");
      expect(text).toContain("mais à une autre adresse");
      expect(text.includes("ProConnect")).toBe(
        code === "other-account-identity-provider",
      );
      cleanup();
    }
  } finally {
    setLocale("en");
  }
});

test("an other-account code this build does not know draws nothing, not a borrowed member", async () => {
  for (const code of ["other-account-ailleurs", "toString", "__proto__"]) {
    const { view, router } = renderScreen(`?connected=${code}`);
    await waitFor(() => expect(searchOf(router)).toEqual({}));
    expect(view.queryByText(/isn't at your .* address/)).toBeNull();
    expect(view.queryByText(/account your identity provider/)).toBeNull();
    cleanup();
  }
});

/*
 * Escouade (#1415) : Fichiers ne connaît une personne qu'après sa première visite. Le retour le dit
 * par son propre code ; la phrase dit d'ouvrir Fichiers une fois, puis de reconnecter, avec le lien
 * vers l'instance que le catalogue rend.
 */
const FICHIERS = {
  key: "lasuite-drive",
  title: "Fichiers",
  vendor: "La Suite numérique",
  summary: "Vos fichiers.",
  auth: "user-oauth",
  driveOrigin: "https://fichiers.ministere.test",
};

test("?connected=first-visit-lasuite-drive dit d'ouvrir Fichiers une fois, avec le lien, puis de reconnecter", async () => {
  setLocale("fr");
  try {
    const { view, router } = renderScreen(
      "?connected=first-visit-lasuite-drive",
      [FICHIERS],
    );
    const notice = await view.findByRole("alert");
    const text = notice.textContent ?? "";
    expect(text).toContain("Fichiers n'a pas reconnu votre compte");
    expect(text).toContain("rien n'a été enregistré");
    expect(text).toContain(
      "Si vous n'avez jamais utilisé Fichiers, ouvrez-le une fois avec votre compte de travail",
    );
    expect(text).toContain("connectez de nouveau Fichiers");
    const link = await view.findByRole("link", { name: /Ouvrir Fichiers/ });
    expect(notice.contains(link)).toBe(true);
    expect(link.getAttribute("href")).toBe("https://fichiers.ministere.test");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    // Une seule phrase : pas l'échec ordinaire en plus.
    expect(view.queryByText(/Impossible de connecter ce compte/)).toBeNull();
    await waitFor(() => expect(searchOf(router)).toEqual({}));
    // La phrase survit au nettoyage de l'adresse.
    expect(
      view.queryByText(/Fichiers n'a pas reconnu votre compte/),
    ).not.toBeNull();
  } finally {
    setLocale("en");
  }
});

test("sans l'adresse de Fichiers dans le catalogue, la phrase seule, sans lien inventé", async () => {
  const { view } = renderScreen("?connected=first-visit-lasuite-drive", [
    { ...FICHIERS, driveOrigin: undefined },
  ]);
  await view.findByText(/Drive didn't recognize your account/);
  expect(view.queryByRole("link", { name: /Open Drive/ })).toBeNull();
});

/*
 * Escouade (#1431) : Docs, comme Fichiers, ne connaît une personne qu'après sa première visite. Son
 * propre code, sa propre phrase et le lien vers son instance, jamais celui de Fichiers.
 */
const DOCS = {
  key: "lasuite-docs",
  title: "Docs",
  vendor: "La Suite numérique",
  summary: "Vos documents.",
  auth: "user-oauth",
  docsOrigin: "https://docs.ministere.test",
};

test("#1431 · ?connected=first-visit-lasuite-docs dit d'ouvrir Docs une fois, avec le lien, puis de reconnecter", async () => {
  setLocale("fr");
  try {
    const { view, router } = renderScreen(
      "?connected=first-visit-lasuite-docs",
      [DOCS, FICHIERS],
    );
    const notice = await view.findByRole("alert");
    const text = notice.textContent ?? "";
    expect(text).toContain("Docs n'a pas reconnu votre compte");
    expect(text).toContain("rien n'a été enregistré");
    expect(text).toContain(
      "Si vous n'avez jamais utilisé Docs, ouvrez-le une fois avec votre compte de travail",
    );
    expect(text).toContain("connectez de nouveau Docs");
    expect(text).not.toContain("Fichiers");
    const link = await view.findByRole("link", { name: /Ouvrir Docs/ });
    expect(notice.contains(link)).toBe(true);
    expect(link.getAttribute("href")).toBe("https://docs.ministere.test");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    // Le lien de Fichiers n'apparaît pas, même si Fichiers est au catalogue.
    expect(view.queryByRole("link", { name: /Ouvrir Fichiers/ })).toBeNull();
    // Une seule phrase : pas l'échec ordinaire en plus.
    expect(view.queryByText(/Impossible de connecter ce compte/)).toBeNull();
    await waitFor(() => expect(searchOf(router)).toEqual({}));
    // La phrase survit au nettoyage de l'adresse.
    expect(
      view.queryByText(/Docs n'a pas reconnu votre compte/),
    ).not.toBeNull();
  } finally {
    setLocale("en");
  }
});

test("#1431 · sans l'adresse de Docs dans le catalogue, la phrase seule, sans lien inventé", async () => {
  const { view } = renderScreen("?connected=first-visit-lasuite-docs", [
    { ...DOCS, docsOrigin: undefined },
    FICHIERS,
  ]);
  await view.findByText(/Docs didn't recognize your account/);
  expect(view.queryByRole("link", { name: /Open Docs/ })).toBeNull();
  expect(view.queryByRole("link", { name: /Open Drive/ })).toBeNull();
});

test("un code de première visite que cette version ne connaît pas ne dessine rien", async () => {
  for (const code of [
    "first-visit-ailleurs",
    "first-visit-google-drive",
    "toString",
    "__proto__",
  ]) {
    const { view, router } = renderScreen(`?connected=${code}`, [
      DOCS,
      FICHIERS,
    ]);
    await waitFor(() => expect(searchOf(router)).toEqual({}));
    expect(view.queryByText(/didn't recognize your account/)).toBeNull();
    expect(view.queryByRole("link", { name: /Open Drive/ })).toBeNull();
    expect(view.queryByRole("link", { name: /Open Docs/ })).toBeNull();
    cleanup();
  }
});

test("?authorized= is said once and then dropped from the URL", async () => {
  const { view, router } = renderScreen("?authorized=no-attempt");
  await view.findByText(/There's no authorization in progress/);
  await waitFor(() => expect(searchOf(router)).toEqual({}));
  expect(
    view.queryByText(/There's no authorization in progress/),
  ).not.toBeNull();
  expect(router.state.location.href).toBe(PATH);
});

/** The one that was already stripped, kept here so the three are pinned in one place. */
test("?linked= is said once and then dropped from the URL", async () => {
  const { view, router } = renderScreen("?linked=failed");
  await view.findByText(/Couldn't link your GitHub account/);
  await waitFor(() => expect(searchOf(router)).toEqual({}));
  expect(view.queryByText(/Couldn't link your GitHub account/)).not.toBeNull();
});

/**
 * ALL THREE AT ONCE, because stripping them one at a time is the failure mode a per-parameter
 * effect invites: each navigate replaces the whole search, so one that drops `connected` while
 * rebuilding `authorized` leaves the second behind for ever.
 */
test("all three arriving together leave nothing behind", async () => {
  const { view, router } = renderScreen(
    "?connected=failed&authorized=no-attempt&linked=failed",
  );
  await view.findByText(/Couldn't connect that account/);
  await waitFor(() => expect(searchOf(router)).toEqual({}));
  expect(router.state.location.href).toBe(PATH);
  expect(
    view.queryByText(/There's no authorization in progress/),
  ).not.toBeNull();
  expect(view.queryByText(/Couldn't link your GitHub account/)).not.toBeNull();
});

/** Nothing to consume means nothing to clean up, and no navigation at all. */
test("an arrival with no one-shot parameter is left exactly as it came", async () => {
  const { router } = renderScreen("");
  await waitFor(() => expect(searchOf(router)).toEqual({}));
  expect(router.state.location.href).toBe(PATH);
});
