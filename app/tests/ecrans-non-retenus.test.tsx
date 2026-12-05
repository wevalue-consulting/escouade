// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les écrans des fonctions d'OpenBot qu'Escouade ne retient pas (#182, spec 09, « Ce qu'on
 * ajoute », §2) : chacun n'apparaît que quand le serveur dit sa fonction configurée.
 *
 * - Administration > Plugins, « Plus d'applications » : seulement avec un courtier configuré
 *   (`composioConfigured` de `/api/plugins`).
 * - Fiche d'un collègue IA, « Vous joindre », et sa page : seulement avec Slack, Teams ou les SMS
 *   (`available` de `/api/delivery`).
 * - Administration > Permissions : « Local computer access » seulement dans l'application de bureau
 *   (le signal de #71), « Add Bots to Slack and Teams » seulement avec Slack et Teams.
 * - Paramètres > Notifications : la description ne promet plus de choisir où recevoir les nouvelles.
 *
 * Comme pour #71, un serveur qui ne répond pas laisse l'écran tel qu'il était, avec son erreur. Les
 * autres lignes de la table sont vérifiées ailleurs : Configuration par
 * `server/tests/setup-checklist.test.ts`, « Où vont les nouvelles » par
 * `update-routing-settings.test.tsx`, Modèle par `admin-providers.test.tsx` et
 * `server/tests/model-catalogue.test.ts`, les habillages par `skins.test.ts`,
 * `skins-account.test.tsx` et `theme-setting.test.tsx`, l'édition personnelle par
 * `personal-settings.test.tsx`. `server/scripts/mutants-ecrans-masques.ts` mute chaque condition.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { CapabilitiesSection } from "@/components/admin/controls/capabilities-section";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { PluginsListPage } from "@/components/manage/plugins-list-page";
import type { AgentProfile } from "@/lib/agents/queries";
import { deliveryQueryOptions } from "@/lib/delivery";
import { Route as ReachRoute } from "@/routes/_authed/_app/bots.$agentId.reach";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

type Available = {
  slack: boolean;
  teams: boolean;
  sms: boolean;
  push: boolean;
};
const NONE: Available = { slack: false, teams: false, sms: false, push: false };

/** Ce que le serveur répond à chaque lecture ; `null` pour `/api/delivery` : il ne répond pas. */
function serving(answers: {
  available?: Available | null;
  composioConfigured?: boolean;
  capabilities?: unknown[];
}) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/delivery") {
      if (answers.available === null)
        return Response.json({ error: "unavailable" }, { status: 503 });
      return Response.json({
        bindings: [],
        devices: [],
        deliveries: [],
        available: answers.available ?? NONE,
      });
    }
    if (url === "/api/plugins")
      return Response.json({
        catalogue: [],
        servers: [],
        composioConfigured: answers.composioConfigured ?? false,
        authorizesPerAction: false,
        provider: "composio",
        botsMayCallBack: true,
        redirectUri: null,
        skills: [],
      });
    if (url.startsWith("/api/plugins/access-requests"))
      return Response.json({ requests: [], counts: { total: 0, byApp: {} } });
    if (url === "/api/plugins/connections")
      return Response.json({ connections: [], redirectUri: null });
    if (url === "/api/admin/enterprise")
      return Response.json({
        capabilities: answers.capabilities ?? [],
        settings: {
          ssoRequired: false,
          actionRecording: false,
          inactiveComputerDays: 30,
          modelAllowlist: { enabled: false, models: [] },
          mcpAllowlist: { enabled: false, servers: [] },
          proactiveDailyRuns: 24,
          modelSelection: false,
        },
        groups: [],
        network: [],
        defaultDestinations: [],
        mcpServers: [],
        builtInModel: null,
        scim: {
          configured: false,
          connectionId: "",
          baseUrl: null,
          rotating: false,
        },
        otel: { configured: false },
        actionRecordRetentionDays: 30,
      });
    if (url.includes("/api/routines"))
      return Response.json({ routines: [], sweep: null });
    if (url.includes("/api/plugins/for/"))
      return Response.json({ tools: [], skills: [] });
    if (url.includes("/api/team-bots"))
      return Response.json({ teamBots: [], publishable: [] });
    if (url === "/api/responsibilities")
      return Response.json({ responsibilities: [] });
    if (url === "/api/memory/sources") return Response.json({ sources: [] });
    if (url === "/api/proactive/settings")
      return Response.json({ settings: [], allowed: true });
    if (url === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        questions: [],
        rules: [],
        teamRules: [],
      });
    if (url === "/api/capabilities") return Response.json({ edition: "team" });
    if (url === "/api/bots/routing")
      return Response.json({
        routing: {
          progress: "all",
          decision: "all",
          question: "all",
          attention: "all",
        },
      });
    if (url === "/api/settings/preferences")
      return Response.json({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          approvalCardExplained: false,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    return Response.json({
      user: { id: "me", role: "admin", email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
}

/** Une marque qui apparaît une fois les canaux du déploiement lus, ou leur lecture échouée. */
function ChannelsRead() {
  const reach = useQuery(deliveryQueryOptions());
  return reach.isFetched ? <output aria-label="Channels read" /> : null;
}

/** La page dans un routeur, pour ses liens, avec les adresses qu'ils visent. */
function draw(page: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <>
        {page}
        <ChannelsRead />
      </>
    ),
  });
  const elsewhere = [
    "/admin/plugins/composio",
    "/admin/plugins/arcade",
    "/admin/permissions/describe",
    "/bots/$agentId/reach",
  ].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: () => null }),
  );
  const router = createRouter({
    routeTree: root.addChildren([home, ...elsewhere]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe("Administration > Plugins, « Plus d'applications »", () => {
  test("sans courtier configuré, ni section, ni ligne, ni variable à poser", async () => {
    serving({ composioConfigured: false });
    const view = draw(<PluginsListPage />);
    await view.findByText("Nothing connected yet");
    expect(view.queryByText("More apps")).toBeNull();
    expect(view.queryByTestId("plugin-directory")).toBeNull();
    expect(view.container.textContent).not.toContain("COMPOSIO_API_KEY");
  });

  test("un courtier configuré la fait revenir, et elle mène à son répertoire", async () => {
    serving({ composioConfigured: true });
    const view = draw(<PluginsListPage />);
    expect(await view.findByText("More apps")).toBeTruthy();
    expect(view.getByTestId("plugin-directory").getAttribute("href")).toBe(
      "/admin/plugins/composio",
    );
  });
});

const BOT: AgentProfile = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "public",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

describe("Fiche d'un collègue IA, « Vous joindre »", () => {
  async function rows(available: Available | null) {
    serving({ available });
    const view = draw(<BotSettingsRows agent={BOT} />);
    await view.findByText("Setup");
    await view.findByLabelText("Channels read");
    await settleReactWork();
    return view;
  }

  test("sans Slack, Teams ni SMS, la ligne n'est pas là, même avec les notifications", async () => {
    for (const available of [NONE, { ...NONE, push: true }]) {
      const view = await rows(available);
      expect(view.queryByText("Reaching you")).toBeNull();
      cleanup();
    }
  });

  test("un seul canal la fait revenir, les SMS comme Slack", async () => {
    for (const available of [
      { ...NONE, sms: true },
      { ...NONE, slack: true, teams: true },
    ]) {
      const view = await rows(available);
      expect(
        view.getByText("Reaching you").closest("a")?.getAttribute("href"),
      ).toBe("/bots/expenses/reach");
      cleanup();
    }
  });

  test("un serveur qui ne dit pas ses canaux laisse la ligne, et la page dit l'erreur", async () => {
    const view = await rows(null);
    expect(view.getByText("Reaching you")).toBeTruthy();
  });

  type BeforeLoad = (input: {
    context: { queryClient: QueryClient };
    params: { agentId: string };
  }) => Promise<unknown>;
  const beforeLoad = ReachRoute.options.beforeLoad as unknown as BeforeLoad;

  async function opening(available: Available | null) {
    serving({ available });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    try {
      await beforeLoad({
        context: { queryClient },
        params: { agentId: "expenses" },
      });
      return "open";
    } catch (thrown) {
      return isRedirect(thrown) ? thrown.options : thrown;
    }
  }

  test("sa page ramène à la fiche du collègue IA tant qu'aucun canal n'est configuré", async () => {
    expect(await opening(NONE)).toMatchObject({
      to: "/bots/$agentId",
      params: { agentId: "expenses" },
      replace: true,
    });
    expect(await opening({ ...NONE, push: true })).toMatchObject({
      to: "/bots/$agentId",
    });
  });

  test("sa page s'ouvre avec un canal configuré, ou quand le serveur ne répond pas", async () => {
    expect(await opening({ ...NONE, sms: true })).toBe("open");
    expect(await opening({ ...NONE, slack: true, teams: true })).toBe("open");
    expect(await opening(null)).toBe("open");
  });
});

describe("Administration > Permissions", () => {
  const capability = (
    key: string,
    title: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    capability: key,
    title,
    description: `${title}, described.`,
    default: true,
    organization: null,
    roles: {},
    groups: {},
    ...overrides,
  });
  const CAPABILITIES = [
    capability("useBots", "Use Bots"),
    // Une exception gardée en base pour une permission que l'écran ne montre pas.
    capability("localComputer", "Local computer access", {
      roles: { user: false },
    }),
    capability("slackTeams", "Add Bots to Slack and Teams"),
  ];

  async function permissions(available: Available | null) {
    serving({ available, capabilities: CAPABILITIES });
    const view = draw(<CapabilitiesSection />);
    await view.findByText("Use Bots");
    await view.findByLabelText("Channels read");
    await settleReactWork();
    return view;
  }

  function inTheDesktopApp() {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: async () => null,
      transformCallback: () => 1,
    };
  }

  test("dans un navigateur et sans Slack ni Teams, aucune des deux, ni ligne, ni exception", async () => {
    const view = await permissions(NONE);
    expect(view.queryByText("Local computer access")).toBeNull();
    expect(view.queryByText("Add Bots to Slack and Teams")).toBeNull();
    // L'exception gardée pour la permission masquée n'est pas comptée.
    expect(
      view.getByText("None. Everybody gets the switches above"),
    ).toBeTruthy();
    fireEvent.click(
      view.getByRole("button", { name: /Role and group overrides/ }),
    );
    const dialog = within(await view.findByRole("dialog"));
    expect(dialog.getByText("Use Bots")).toBeTruthy();
    expect(dialog.queryByText("Local computer access")).toBeNull();
    expect(dialog.queryByText("Add Bots to Slack and Teams")).toBeNull();
  });

  test("dans l'application de bureau, « Local computer access » revient", async () => {
    inTheDesktopApp();
    const view = await permissions(NONE);
    expect(view.getByText("Local computer access")).toBeTruthy();
    expect(view.getByText("1 set")).toBeTruthy();
    expect(view.queryByText("Add Bots to Slack and Teams")).toBeNull();
  });

  test("Slack et Teams configurés font revenir la leur, Teams seul aussi", async () => {
    for (const available of [
      { ...NONE, slack: true, teams: true },
      { ...NONE, teams: true },
    ]) {
      const view = await permissions(available);
      expect(view.getByText("Add Bots to Slack and Teams")).toBeTruthy();
      expect(view.queryByText("Local computer access")).toBeNull();
      cleanup();
    }
  });

  test("les SMS seuls ne la font pas revenir", async () => {
    const view = await permissions({ ...NONE, sms: true, push: true });
    expect(view.queryByText("Add Bots to Slack and Teams")).toBeNull();
  });

  test("un serveur qui ne dit pas ses canaux la laisse", async () => {
    const view = await permissions(null);
    expect(view.getByText("Add Bots to Slack and Teams")).toBeTruthy();
  });
});

describe("Paramètres > Notifications", () => {
  test("la page ne promet plus de choisir où recevoir les nouvelles", async () => {
    serving({ available: NONE });
    const Page = NotificationsRoute.options.component as ComponentType;
    const view = draw(<Page />);
    expect(
      await view.findByText(
        "Check-ins for all of your Bots. Set each Bot’s update frequency on its page.",
      ),
    ).toBeTruthy();
    await view.findByLabelText("Channels read");
    await settleReactWork();
    expect(view.container.textContent).not.toContain("Choose where");
    expect(view.queryByText("Where updates go")).toBeNull();
  });
});
