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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { markConversationTab } from "@/lib/connections/conversation-tab";
import { deploymentKeys } from "@/lib/deployment/queries";
import { locale, setLocale } from "@/lib/i18n";
import { serverWords } from "@/lib/i18n/server-words";
import {
  disconnectConfirmation,
  disconnectOutcome,
} from "@/lib/plugins/disconnect-words";
import type { OwnDisconnection } from "@/lib/plugins/mutations";
import type {
  CatalogueItem,
  DisconnectRevocation,
  PluginServer,
  PluginsPage,
} from "@/lib/plugins/queries";
import { PRODUCT } from "@/lib/product-name";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as AdminPluginRoute } from "@/routes/_authed/admin/plugins/$key";
import { settleReactWork } from "./settle-react-work";

/**
 * #75 : la page d'un connecteur OAuth personnel (Notion, Google Drive, Microsoft 365, Docs) offre
 * « Déconnecter », qui remplace « La déconnexion n'est pas encore possible ici ».
 *
 * Ce qui est vérifié : la confirmation avant tout envoi, et ce qu'elle dit selon le fournisseur ;
 * Annuler qui n'envoie rien ; la demande `DELETE /api/plugins/connections/:id`, et elle seule ; ce
 * que la page dit après, y compris quand le fournisseur n'a pas confirmé la révocation ; un refus du
 * serveur dit dans le dialogue.
 *
 * #464 : la page d'administration du connecteur, où l'administrateur voit son propre compte
 * (« Votre compte »), offre la même déconnexion, avec le même dialogue.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function entry(
  key: string,
  title: string,
  vendor: string,
  disconnect: DisconnectRevocation,
): CatalogueItem {
  return {
    key,
    title,
    vendor,
    summary: `${title} for your Bots.`,
    docsUrl: "",
    auth: "user-oauth",
    disconnect,
    perInstance: false,
    oneStep: false,
  };
}

const CATALOGUE = [
  entry("notion", "Notion", "Notion", "revoked"),
  entry("microsoft-365", "Microsoft 365", "Microsoft", "consent_page"),
  {
    ...entry("lasuite-docs", "Docs", "La Suite numérique", "revoked_session"),
    docsOrigin: "https://docs.ministere.test",
  },
  {
    ...entry(
      "lasuite-drive",
      "Fichiers",
      "La Suite numérique",
      "revoked_session",
    ),
    driveOrigin: "https://fichiers.ministere.test",
  },
];

function server(key: string): PluginServer {
  return {
    id: key,
    title: CATALOGUE.find((item) => item.key === key)?.title ?? key,
    vendor: key,
    url: `https://${key}.example/mcp`,
    summary: "",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: false,
    authScheme: null,
    tools: [],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "any",
    ownerGrantsChosen: null,
  } as unknown as PluginServer;
}

function page(): PluginsPage {
  return {
    catalogue: CATALOGUE,
    servers: CATALOGUE.map((item) => server(item.key)),
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    authorizesPerAction: false,
  } as unknown as PluginsPage;
}

let connected: string[] = [];
/** #1462 : celles dont le jeton est révoqué. */
let revoked: string[] = [];
const writes: string[] = [];
/** Ce que le serveur répond à la déconnexion. */
let answer: { status: number; body: unknown } = {
  status: 200,
  body: { vendorRevocationRequested: true, disconnect: "revoked" },
};

const originalFetch = global.fetch;
beforeEach(() => {
  connected = ["notion"];
  revoked = [];
  writes.length = 0;
  answer = {
    status: 200,
    body: { vendorRevocationRequested: true, disconnect: "revoked" },
  };
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        writes.push(`${init.method} ${path}`);
        if (answer.status === 200)
          connected = connected.filter((id) => !path.endsWith(`/${id}`));
        return Response.json(answer.body, { status: answer.status });
      }
      if (path === "/api/plugins") return Response.json(page());
      if (path === "/api/plugins/connections")
        return Response.json({
          connections: connected.map((serverId) => ({
            serverId,
            scope: "",
            connectedAt: "2026-12-01T10:00:00.000Z",
            revoked: revoked.includes(serverId),
            holder: "person",
          })),
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(key: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const one = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => app,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([app.addChildren([one as never])]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/connections/${key}`] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }), client };
}

/** Ouvre le menu « Connecté » puis « Déconnecter votre compte … ». */
async function askToDisconnect(
  { view, user }: ReturnType<typeof draw>,
  title: string,
) {
  await user.click(await view.findByRole("button", { name: /Connected/ }));
  await user.click(
    await view.findByRole("menuitem", {
      name: `Disconnect your ${title} account`,
    }),
  );
  return view.findByRole("dialog");
}

describe("Retour au sujet après connexion (#1046)", () => {
  test("le bouton ferme seulement le nouvel onglet et ne relance rien", async () => {
    const before = locale();
    const close = window.close;
    let closed = 0;
    window.close = () => {
      closed++;
    };
    setLocale("fr");
    try {
      markConversationTab(window, "notion");
      const { view, user } = draw("notion");
      const button = await view.findByRole("button", {
        name: "Fermer cet onglet",
      });
      expect(view.getByRole("status").textContent).toContain(
        "l'onglet de la conversation",
      );
      expect(closed).toBe(0);
      await user.click(button);
      expect(closed).toBe(1);
      expect(writes).toEqual([]);
      view.unmount();
      const direct = draw("notion").view;
      await direct.findByRole("button", { name: "Connecté" });
      expect(
        direct.queryByRole("button", { name: "Fermer cet onglet" }),
      ).toBeNull();
    } finally {
      window.close = close;
      setLocale(before);
    }
  });

  test("une autre application déjà connectée ne propose pas de fermer son onglet", async () => {
    markConversationTab(window, "lasuite-docs");
    const { view } = draw("notion");
    await view.findByRole("button", { name: "Connected" });
    expect(view.queryByRole("button", { name: "Close this tab" })).toBeNull();
  });

  test("le témoin seul ne confirme pas la connexion", async () => {
    markConversationTab(window, "lasuite-docs");
    const { view } = draw("lasuite-docs");
    await view.findByRole("button", { name: "Connect" });
    expect(view.queryByRole("button", { name: "Close this tab" })).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe("Première connexion à Docs", () => {
  test("lien vers l'instance avant de connecter le compte, sans lancer la connexion", async () => {
    const before = locale();
    setLocale("fr");
    try {
      const { view } = draw("lasuite-docs");
      const link = await view.findByRole("link", { name: /Ouvrir Docs/ });
      expect(link.getAttribute("href")).toBe("https://docs.ministere.test");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(
        view.getByText(/Si vous n'avez jamais utilisé Docs/).textContent,
      ).toContain(`compte de travail, puis revenez dans ${PRODUCT}`);
      expect(view.getByRole("button", { name: "Connecter" })).toBeTruthy();
      expect(writes).toEqual([]);
    } finally {
      setLocale(before);
    }
  });

  test("la consigne disparaît une fois Docs connecté", async () => {
    connected = ["lasuite-docs"];
    const { view } = draw("lasuite-docs");
    await view.findByRole("button", { name: "Connected" });
    expect(view.queryByRole("link", { name: /Open Docs/ })).toBeNull();
    expect(view.queryByText(/used Docs before/)).toBeNull();
  });
});

// #1415 : Fichiers, comme Docs, ne connaît une personne qu'après sa première visite.
describe("Première connexion à Fichiers", () => {
  test("la page de Fichiers : lien vers son instance avant de connecter, sans lancer la connexion", async () => {
    const before = locale();
    setLocale("fr");
    try {
      const { view } = draw("lasuite-drive");
      const link = await view.findByRole("link", { name: /Ouvrir Fichiers/ });
      expect(link.getAttribute("href")).toBe("https://fichiers.ministere.test");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toContain("noreferrer");
      expect(
        view.getByText(/Si vous n'avez jamais utilisé Fichiers/).textContent,
      ).toContain(`compte de travail, puis revenez dans ${PRODUCT}`);
      expect(view.queryByRole("link", { name: /Ouvrir Docs/ })).toBeNull();
      expect(view.getByRole("button", { name: "Connecter" })).toBeTruthy();
      expect(writes).toEqual([]);
    } finally {
      setLocale(before);
    }
  });

  test("la consigne disparaît une fois Fichiers connecté", async () => {
    connected = ["lasuite-drive"];
    const { view } = draw("lasuite-drive");
    await view.findByRole("button", { name: "Connected" });
    expect(view.queryByRole("link", { name: /Open Drive/ })).toBeNull();
    expect(view.queryByText(/used Drive before/)).toBeNull();
  });

  test("la page d'administration de Fichiers donne la même aide, au même endroit", async () => {
    const { view } = drawAdmin("lasuite-drive");
    const link = await view.findByRole("link", { name: /Open Drive/ });
    expect(link.getAttribute("href")).toBe("https://fichiers.ministere.test");
    expect(view.getByText(/If you haven't used Drive before/)).toBeTruthy();
    expect(writes).toEqual([]);
  });

  test("une fois Fichiers connecté, la page d'administration ne la donne plus", async () => {
    connected = ["lasuite-drive"];
    const { view } = drawAdmin("lasuite-drive");
    await view.findByRole("button", { name: "Disconnect" });
    expect(view.queryByRole("link", { name: /Open Drive/ })).toBeNull();
    expect(view.queryByText(/used Drive before/)).toBeNull();
  });
});

describe("Déconnecter un compte OAuth personnel", () => {
  test("rien ne part avant la confirmation, et le dialogue dit ce que le fournisseur révoque", async () => {
    const drawn = draw("notion");
    const dialog = await askToDisconnect(drawn, "Notion");

    expect(writes).toEqual([]);
    expect(dialog.textContent).toContain("Disconnect your Notion account?");
    expect(dialog.textContent).toContain(
      disconnectConfirmation({ title: "Notion", vendor: "Notion" }, "revoked"),
    );
    // L'ancienne phrase a disparu de la page.
    expect(drawn.view.container.textContent).not.toContain(
      "You can't disconnect here yet",
    );
  });

  test("Annuler n'envoie rien, et la connexion reste", async () => {
    const drawn = draw("notion");
    await askToDisconnect(drawn, "Notion");

    await drawn.user.click(drawn.view.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(drawn.view.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual([]);
    expect(drawn.view.getByRole("button", { name: /Connected/ })).toBeTruthy();
  });

  test("Déconnecter envoie la déconnexion de ce connecteur, et la page dit ce qui a été révoqué", async () => {
    const drawn = draw("notion");
    await askToDisconnect(drawn, "Notion");

    await drawn.user.click(
      drawn.view.getByRole("button", { name: "Disconnect" }),
    );

    await waitFor(() =>
      expect(writes).toEqual(["DELETE /api/plugins/connections/notion"]),
    );
    expect((await drawn.view.findByRole("status")).textContent).toBe(
      `Notion account disconnected. Notion revoked ${PRODUCT}'s access.`,
    );
    // Relu : la ligne repasse à Connecter.
    expect(
      await drawn.view.findByRole("button", { name: "Connect" }),
    ).toBeTruthy();
  });

  test("une révocation que le fournisseur n'a pas confirmée est dite, avec où couper l'accès", async () => {
    answer = {
      status: 200,
      body: {
        vendorRevocationRequested: false,
        revocationFailure: "status_503",
        disconnect: "revoked",
      },
    };
    const drawn = draw("notion");
    await askToDisconnect(drawn, "Notion");
    await drawn.user.click(
      drawn.view.getByRole("button", { name: "Disconnect" }),
    );

    const status = await drawn.view.findByRole("status");
    expect(status.textContent).toContain("didn't confirm the revocation");
    expect(status.textContent).toContain("may stay valid there");
  });

  test("Microsoft : le dialogue et la page renvoient à « Mes applications »", async () => {
    connected = ["microsoft-365"];
    answer = {
      status: 200,
      body: { vendorRevocationRequested: false, disconnect: "consent_page" },
    };
    const drawn = draw("microsoft-365");
    const dialog = await askToDisconnect(drawn, "Microsoft 365");
    expect(dialog.textContent).toContain('"My Apps"');

    await drawn.user.click(
      drawn.view.getByRole("button", { name: "Disconnect" }),
    );

    await waitFor(() =>
      expect(writes).toEqual(["DELETE /api/plugins/connections/microsoft-365"]),
    );
    expect((await drawn.view.findByRole("status")).textContent).toContain(
      '"My Apps"',
    );
  });

  test("un refus du serveur est dit dans le dialogue, qui reste ouvert", async () => {
    answer = {
      status: 500,
      body: {
        error:
          "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
      },
    };
    const drawn = draw("notion");
    const dialog = await askToDisconnect(drawn, "Notion");
    await drawn.user.click(
      drawn.view.getByRole("button", { name: "Disconnect" }),
    );

    await waitFor(() =>
      expect(dialog.textContent).toContain("Press Disconnect again"),
    );
    expect(drawn.view.getByRole("dialog")).toBeTruthy();
    expect(drawn.view.queryByRole("status")).toBeNull();
  });
});

describe("#1462 : la fiche d'une connexion au jeton révoqué", () => {
  test("dit que l'accès est perdu, propose Reconnecter, et ne dit plus « Connecté »", async () => {
    connected = ["lasuite-drive"];
    revoked = ["lasuite-drive"];
    const { view, user } = draw("lasuite-drive");
    expect(
      (await view.findByTestId("account-needs-reconnect")).textContent,
    ).toBe("Access lost");
    expect(
      view.getByText(/Access to your Fichiers account no longer works/),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Connected/ })).toBeNull();
    // Ni autorisations ni date de connexion : elles ne disent plus un accès.
    expect(view.queryByText("Allowed")).toBeNull();
    expect(view.queryByText("Connected", { selector: "div" })).toBeNull();
    expect(writes).toEqual([]);
    await user.click(view.getByRole("button", { name: "Reconnect" }));
    await waitFor(() =>
      expect(writes).toEqual([
        "POST /api/plugins/servers/lasuite-drive/connect",
      ]),
    );
  });

  test("la déconnexion reste possible, par le menu et après confirmation", async () => {
    connected = ["lasuite-drive"];
    revoked = ["lasuite-drive"];
    const { view, user } = draw("lasuite-drive");
    await user.click(
      await view.findByRole("button", {
        name: "More for your Fichiers account",
      }),
    );
    await user.click(
      await view.findByRole("menuitem", {
        name: "Disconnect your Fichiers account",
      }),
    );
    expect(await view.findByRole("dialog")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  test("en français", async () => {
    const before = locale();
    setLocale("fr");
    try {
      connected = ["lasuite-docs"];
      revoked = ["lasuite-docs"];
      const { view } = draw("lasuite-docs");
      expect(
        (await view.findByTestId("account-needs-reconnect")).textContent,
      ).toBe("Accès perdu");
      expect(
        view.getByText(/L'accès à votre compte Docs n'est plus valable/),
      ).toBeTruthy();
      expect(view.getByRole("button", { name: "Reconnecter" })).toBeTruthy();
      expect(view.queryByRole("button", { name: /^Connecté/ })).toBeNull();
    } finally {
      setLocale(before);
    }
  });

  test("un jeton valable garde « Connecté », ses autorisations et sa date", async () => {
    connected = ["lasuite-drive"];
    const { view } = draw("lasuite-drive");
    expect(await view.findByRole("button", { name: /Connected/ })).toBeTruthy();
    expect(view.getByText("Allowed")).toBeTruthy();
    expect(view.queryByTestId("account-needs-reconnect")).toBeNull();
  });
});

describe("ce que la page dit, selon le fournisseur", () => {
  const notion = { title: "Notion", vendor: "Notion" };
  const docs = { title: "Docs", vendor: "La Suite numérique" };
  const microsoft = { title: "Microsoft 365", vendor: "Microsoft" };

  test("avant : une phrase par façon de révoquer, et aucune ne promet ce que le fournisseur ne fait pas", () => {
    expect(disconnectConfirmation(notion, "revoked")).toContain(
      "asks Notion to revoke",
    );
    expect(disconnectConfirmation(docs, "revoked_session")).toContain(
      "same sign-in session",
    );
    const consent = disconnectConfirmation(microsoft, "consent_page");
    expect(consent).toContain('"My Apps"');
    expect(consent).not.toContain("revoke its access");
    const expires = disconnectConfirmation(docs, "expires");
    expect(expires).toContain("stays valid there until it expires");
    expect(expires).not.toContain("revoke its access");
    // Un serveur plus ancien, qui ne dit rien : la phrase ne promet aucune révocation.
    expect(disconnectConfirmation(notion, undefined)).not.toContain("revoke");
  });

  test("#464 : après, l'autre connecteur de La Suite tombé avec est nommé, et lui seul", () => {
    const docs = { title: "Docs", vendor: "La Suite numérique" };
    const revoked = {
      vendorRevocationRequested: true,
      disconnect: "revoked_session" as const,
    };
    const alone = disconnectOutcome(docs, revoked);
    const withFiles = disconnectOutcome(docs, {
      ...revoked,
      alsoEnded: [{ key: "lasuite-drive", title: "Fichiers" }],
    });

    expect(withFiles.startsWith(alone)).toBe(true);
    expect(withFiles).toContain(
      "Your Fichiers connection ended with it: connect it again if a Bot needs it.",
    );
    expect(alone).not.toContain("Fichiers");
  });

  test("après : un échec l'emporte sur le mot du fournisseur", () => {
    const failed: OwnDisconnection = {
      vendorRevocationRequested: false,
      revocationFailure: "timeout",
      disconnect: "consent_page",
    };
    expect(disconnectOutcome(microsoft, failed)).toContain(
      "didn't confirm the revocation",
    );
    expect(
      disconnectOutcome(docs, {
        vendorRevocationRequested: false,
        disconnect: "expires",
      }),
    ).toContain("stays valid until it expires");
  });

  test("en français, avec le vocabulaire de l'interface", () => {
    const before = locale();
    setLocale("fr");
    try {
      expect(disconnectConfirmation(notion, "revoked")).toBe(
        `${PRODUCT} demande à Notion de révoquer son accès à votre compte Notion, puis efface votre jeton. Les collègues IA ne pourront plus l'utiliser en votre nom.`,
      );
      expect(disconnectConfirmation(microsoft, "consent_page")).toContain(
        "« Mes applications »",
      );
      expect(
        serverWords("That account isn't connected. Reload the page."),
      ).toBe("Ce compte n'est pas connecté. Rechargez la page.");
    } finally {
      setLocale(before);
    }
  });
});

/** La page d'administration du connecteur (`/admin/plugins/:key`), en édition d'équipe. */
function drawAdmin(key: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const one = (
    AdminPluginRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/admin/plugins/$key",
    path: "/admin/plugins/$key",
    getParentRoute: () => authed,
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([one as never])]),
    history: createMemoryHistory({
      initialEntries: [`/admin/plugins/${key}`],
    }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

describe("#464 : la page d'administration du connecteur, sur le compte de l'administrateur", () => {
  test("« Déconnecter » demande la même confirmation, puis la page dit ce qui a été révoqué", async () => {
    const { view, user } = drawAdmin("notion");
    await user.click(await view.findByRole("button", { name: "Disconnect" }));
    const dialog = await view.findByRole("dialog");

    expect(writes).toEqual([]);
    expect(dialog.textContent).toContain("Disconnect your Notion account?");
    expect(dialog.textContent).toContain(
      disconnectConfirmation({ title: "Notion", vendor: "Notion" }, "revoked"),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Disconnect" }),
    );

    await waitFor(() =>
      expect(writes).toEqual(["DELETE /api/plugins/connections/notion"]),
    );
    const said = await view.findByRole("status");
    expect(said.textContent).toBe(
      disconnectOutcome(
        { title: "Notion", vendor: "Notion" },
        { vendorRevocationRequested: true, disconnect: "revoked" },
      ),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  });

  test("Annuler n'envoie rien", async () => {
    const { view, user } = drawAdmin("notion");
    await user.click(await view.findByRole("button", { name: "Disconnect" }));
    const dialog = await view.findByRole("dialog");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual([]);
  });

  test("sans compte connecté, il n'y a rien à déconnecter", async () => {
    connected = [];
    const { view } = drawAdmin("notion");
    await view.findByRole("button", { name: /^Connect/ });
    expect(view.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });
});
