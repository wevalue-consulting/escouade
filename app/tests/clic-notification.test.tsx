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
  onlineManager,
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
import {
  AvisDuNavigateur,
  BotsNavBadge,
} from "@/components/bot-profile/attention";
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

/** Où regarde la personne : ailleurs, sauf quand un test dit le contraire. */
let regard: ReturnType<typeof awayFromOpenBot>;

beforeAll(() => {
  GlobalRegistrator.register();
  // Chargée avant la fausse page, la bibliothèque se croit sur un serveur et ne relit jamais.
  environmentManager.setIsServer(() => false);
  regard = awayFromOpenBot();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setSystemTime();
  focusManager.setFocused(undefined);
  globalThis.fetch = originalFetch;
  globalThis.Notification = originalNotification;
  refreshNotificationPermission();
  localStorage.clear();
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
/** Les lectures à faire échouer, avant que le serveur ne réponde de nouveau. */
let pannes = 0;
let pannesDesSuggestions = 0;

async function ouvrir(Ecran: () => React.ReactNode = BotsNavBadge) {
  reponse = { bots: [veille()], lastPingId: null };
  lectures = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/bots/attention")) {
        lectures += 1;
        if (pannes > 0) {
          pannes -= 1;
          throw new TypeError("Failed to fetch");
        }
        return Response.json(reponse);
      }
      if (pannesDesSuggestions > 0) {
        pannesDesSuggestions -= 1;
        throw new TypeError("Failed to fetch");
      }
      return Response.json({ suggestions: [] });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  const client = new QueryClient({
    // Comme l'application (`query-client.ts`) : une relance par défaut.
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Ecran /> }),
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

/** Ce qu'un autre onglet du même navigateur a écrit, il y a `age` millisecondes. */
const autreOnglet = (cle: string, n: number, age = 0) =>
  localStorage.setItem(
    cle,
    JSON.stringify({ onglet: "un-autre", a: Date.now() - age, n }),
  );

/** Une demande arrive : combien d'avis cet onglet montre-t-il ? */
async function avisPour(questions: number): Promise<number> {
  const { relire } = await ouvrir();
  reponse = { ...reponse, bots: [veille({ questions })] };
  await relire();
  await act(async () => {
    await Bun.sleep(20);
  });
  return avis.length;
}

test.each([
  ["un autre onglet vient de prévenir", 1, 60_000, 1, 0],
  ["l'autre avis est vieux", 1, 200_000, 1, 1],
  ["une demande de plus est arrivée depuis", 1, 60_000, 2, 1],
])("deux onglets : %s", async (_, dejaDit, age, questions, montres) => {
  navigateur("granted");
  autreOnglet("escouade-avis:veille", dejaDit, age);
  expect(await avisPour(questions)).toBe(montres);
});

test("la personne a Escouade sous les yeux dans un autre onglet : pas d'avis", async () => {
  navigateur("granted");
  autreOnglet("escouade-onglet-en-vue", 0, 5_000);
  expect(await avisPour(1)).toBe(0);
});

test("un onglet en vue fermé sans le dire ne retient pas l'avis", async () => {
  navigateur("granted");
  autreOnglet("escouade-onglet-en-vue", 0, 60_000);
  expect(await avisPour(1)).toBe(1);
});

test("une demande réglée libère l'avis de la suivante, même prévenue ailleurs", async () => {
  navigateur("granted");
  const { relire } = await ouvrir();
  const attend = async (questions: number) => {
    reponse = { ...reponse, bots: [veille({ questions })] };
    await relire();
    // L'écran suit la lecture au tour suivant.
    await act(async () => {
      await Bun.sleep(20);
    });
  };
  await attend(1);
  await waitFor(() => expect(avis).toHaveLength(1));
  autreOnglet("escouade-avis:veille", 1);
  await attend(0);
  await attend(1);
  await waitFor(() => expect(avis).toHaveLength(2));
});

test("un avis groupé déjà montré par un autre onglet ne revient pas", async () => {
  navigateur("granted");
  autreOnglet("escouade-avis:ping-avis-1", 1);
  const { relire } = await ouvrir();
  reponse = { ...reponse, lastPingId: "avis-1" };
  await relire();
  await act(async () => {
    await Bun.sleep(20);
  });
  expect(avis).toHaveLength(0);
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

test.each(["une lecture ratée", "le réseau coupé un moment"])(
  "un onglet au fond prévient encore après %s",
  async (panne) => {
    navigateur("granted");
    jest.useFakeTimers();
    await ouvrir();
    act(() => focusManager.setFocused(false));
    const quinzeSecondes = () =>
      act(async () => {
        jest.advanceTimersByTime(15_000);
        for (let tour = 0; tour < 20; tour++) await Promise.resolve();
      });
    try {
      if (panne === "une lecture ratée") pannes = 1;
      else {
        pannes = 2;
        act(() => onlineManager.setOnline(false));
      }
      await quinzeSecondes();
      await quinzeSecondes();
      act(() => onlineManager.setOnline(true));
      reponse = { ...reponse, bots: [veille({ approvals: 1 })] };
      await quinzeSecondes();
      await quinzeSecondes();
      expect(pannes).toBe(0);
      expect(avis).toHaveLength(1);
    } finally {
      pannes = 0;
      onlineManager.setOnline(true);
    }
  },
);

test("ce que la personne a vu dans cet onglet ne la prévient pas depuis un autre", async () => {
  navigateur("granted");
  regard.look();
  try {
    expect(await avisPour(1)).toBe(0);
  } finally {
    regard.away();
  }
  // La trace que l'autre onglet lira, et qui le retient.
  expect(
    JSON.parse(localStorage.getItem("escouade-avis:veille") ?? "null"),
  ).toMatchObject({ n: 1 });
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

test("un écran sans pastille prévient aussi, et le clic ouvre ce qui attend (#2201)", async () => {
  navigateur("granted");
  const { router, relire } = await ouvrir(AvisDuNavigateur);
  reponse = {
    ...reponse,
    bots: [veille({ approvals: 1, waitingIn: "c-1" })],
  };
  await relire();
  await waitFor(() => expect(avis).toHaveLength(1));
  act(() => avis[0]?.onclick?.());
  expect(router.history.location.pathname).toBe("/channel/c-1");
});

test("Paramètres et Administration branchent les avis (#2201)", async () => {
  for (const ecran of ["settings", "admin"])
    expect(
      await Bun.file(
        new URL(`../src/routes/_authed/${ecran}/route.tsx`, import.meta.url),
      ).text(),
    ).toContain("<AvisDuNavigateur />");
});

test("une lecture ratée des points de suivi, onglet au fond, n'arrête pas les avis suivants (#2201)", async () => {
  navigateur("granted");
  const { relire } = await ouvrir();
  act(() => focusManager.setFocused(false));
  pannesDesSuggestions = 1;
  try {
    for (const [ping, montres] of [
      ["avis-1", 1],
      ["avis-2", 2],
    ] as const) {
      reponse = { ...reponse, lastPingId: ping };
      await relire();
      await waitFor(() => expect(avis).toHaveLength(montres));
    }
  } finally {
    pannesDesSuggestions = 0;
  }
});
