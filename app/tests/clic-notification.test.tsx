// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  jest,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { refreshNotificationPermission } from "@/lib/notifications/permission";
import { awayFromOpenBot } from "./desktop-notifications.fixture";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2150) : une notification qui ne mène nulle part, ou qui n'arrive pas, ne sert à rien.
 * Le clic ouvre ce qui attend, et un onglet au fond prévient quand la personne l'a demandé.
 */

const originalFetch = globalThis.fetch;
const originalNotification = globalThis.Notification;

beforeAll(() => {
  GlobalRegistrator.register();
  // Chargée avant la fausse page, la bibliothèque se croit sur un serveur et ne relit jamais.
  environmentManager.setIsServer(() => false);
  awayFromOpenBot();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setSystemTime();
  focusManager.setFocused(undefined);
  globalThis.fetch = originalFetch;
  globalThis.Notification = originalNotification;
  refreshNotificationPermission();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Avis = { title: string; onclick: (() => void) | null; close(): void };
let avis: Avis[] = [];

function navigateur(permission: NotificationPermission) {
  avis = [];
  class FausseNotification implements Avis {
    static permission = permission;
    onclick: (() => void) | null = null;
    constructor(public title: string) {
      avis.push(this);
    }
    close() {}
  }
  globalThis.Notification =
    FausseNotification as unknown as typeof Notification;
  refreshNotificationPermission();
}

const veille = (champs: object = {}) => ({
  agentId: "veille",
  name: "Veille",
  questions: 0,
  approvals: 0,
  handoffs: 0,
  unread: 0,
  paused: false,
  notify: "all",
  items: 0,
  tasks: { needsInput: 0, ready: 0, failed: 0 },
  ...champs,
});

let reponse: { bots: object[]; lastPingId: string | null };
let lectures = 0;

async function ouvrir() {
  reponse = { bots: [veille()], lastPingId: null };
  lectures = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/bots/attention")) {
        lectures += 1;
        return Response.json(reponse);
      }
      return Response.json({ suggestions: [] });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: BotsNavBadge }),
    history: createMemoryHistory({ initialEntries: ["/channel/autre"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(client.getQueryState(botLifecycleKeys.attention)?.status).toBe(
      "success",
    ),
  );
  const relire = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: botLifecycleKeys.attention });
    });
  return { router, relire };
}

test.each([
  ["dans une conversation", { waitingIn: "c-1" }, "/channel/c-1"],
  ["hors d'une conversation", {}, "/bots/veille"],
])(
  "le clic ouvre ce qui attend %s, depuis une autre page",
  async (_, ou, page) => {
    navigateur("granted");
    const { router, relire } = await ouvrir();
    reponse = { ...reponse, bots: [veille({ approvals: 1, ...ou })] };
    await relire();
    await waitFor(() => expect(avis).toHaveLength(1));
    expect(router.history.location.pathname).toBe("/channel/autre");
    act(() => avis[0]?.onclick?.());
    expect(router.history.location.pathname).toBe(page);
  },
);

test("le clic sur l'avis groupé ouvre Collègues IA", async () => {
  navigateur("granted");
  const { router, relire } = await ouvrir();
  reponse = { ...reponse, lastPingId: "avis-1" };
  await relire();
  await waitFor(() => expect(avis).toHaveLength(1));
  act(() => avis[0]?.onclick?.());
  expect(router.history.location.pathname).toBe("/bots");
});

/** Une minute, onglet devant ou au fond : combien de lectures de plus ? */
async function uneMinute(devant: boolean): Promise<number> {
  jest.useFakeTimers();
  await ouvrir();
  const avant = lectures;
  act(() => focusManager.setFocused(devant));
  for (let i = 0; i < 4; i++)
    await act(async () => {
      jest.advanceTimersByTime(15_000);
      for (let tour = 0; tour < 20; tour++) await Promise.resolve();
    });
  return lectures - avant;
}

test("un onglet au fond continue de demander ce qui attend, notifications activées", async () => {
  navigateur("granted");
  expect(await uneMinute(false)).toBeGreaterThanOrEqual(3);
});

test.each(["default", "denied"] as const)(
  "sans notifications (%s), un onglet au fond ne demande rien",
  async (permission) => {
    navigateur(permission);
    // Le témoin : devant, il demande.
    expect(await uneMinute(true)).toBeGreaterThanOrEqual(3);
    cleanup();
    jest.useRealTimers();
    expect(await uneMinute(false)).toBe(0);
  },
);
