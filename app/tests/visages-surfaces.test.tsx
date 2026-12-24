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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ColleagueAnnouncer } from "@/components/agents/colleague-announcer";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ConversationAvatar } from "@/components/channels/conversation-avatar";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { ConversationTurn } from "@/lib/agents/colleague-state";
import { agentKeys } from "@/lib/agents/queries";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import {
  type ChannelSummary,
  type ChannelWork,
  type ColleagueRow,
  channelKeys,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#86, spec 07) : les écrans qui branchent la table « état ← signal » sur les têtes. La
 * barre latérale, l'en-tête de la conversation, et l'annonce du passage à « attend votre
 * validation ». Les règles elles-mêmes sont testées sans écran dans `colleague-state.test.tsx`.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose: unknown = null;
  onerror: unknown = null;
  onmessage: unknown = null;
  onopen: unknown = null;
  close() {}
  send() {}
}

/** Un socket que le test fait parler, comme `/api/channels/events`. */
class ServerSocket extends OfflineWebSocket {
  static opened: ServerSocket[] = [];
  override readyState = 1;
  constructor() {
    super();
    ServerSocket.opened.push(this);
  }
  say(event: unknown) {
    const handler = this.onmessage as ((message: MessageEvent) => void) | null;
    handler?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  // Tout vient du cache : une lecture qui partirait quand même ne reçoit rien.
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/*
 * Escouade (spec 16) : `isTeamLead` reste sur Courrier, comme un serveur d'avant #564 l'envoie
 * encore. L'écran ne le lit plus : aucune surface ne dessine de béret ni ne dit le rôle.
 */
const ROSTER = [
  { id: "courrier", name: "Courrier", avatarSeed: "tete-02", isTeamLead: true },
  { id: "veille", name: "Veille", avatarSeed: "tete-03", isTeamLead: false },
  { id: "accueil", name: "Accueil", avatarSeed: "tete-04" },
];

function newClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  client.setQueryData(agentKeys.list(false), ROSTER);
  return client;
}

/** La boîte des validations, avec une carte en attente par entrée. */
function inbox(waiting: { botId: string; threadId: string }[]) {
  return {
    enabled: true,
    requests: waiting.map(({ botId, threadId }, index) => ({
      id: `request-${botId}-${threadId}-${index}`,
      status: "pending",
      createdAt: "2026-12-05T10:00:00.000Z",
      action: {
        botId,
        toolRef: "gmail.send",
        effect: "send",
        scope: "external",
        threadId,
        args: {},
        target: null,
      },
    })),
    questions: [],
  } as unknown as ApprovalInboxData;
}

function conversation(
  id: string,
  botId: string,
  more: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: ROSTER.find((bot) => bot.id === botId)?.name ?? botId,
    agentIds: [botId],
    threadId: `fil-${id}`,
    active: true,
    lastMessageAt: null,
    summary: `Conversation ${id}`,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-12-05T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...more,
  };
}

const routine = (botId: string): ChannelWork => ({
  kind: "routine",
  key: `run-${botId}`,
  routineId: "routine-1",
  botId,
  botName: null,
  since: "2026-12-05T10:00:00.000Z",
});

/** La liste des conversations, telle qu'un évènement ou une relecture la laisse. */
function list(client: QueryClient, channels: ChannelSummary[]) {
  act(() => {
    client.setQueryData(channelKeys.list(), {
      pages: [{ channels, nextCursor: null }],
      pageParams: [""],
    });
  });
}

/** Le temps qu'un état qui allait changer l'ait fait. */
async function pause() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
}

/** La boîte des validations relue, juste après ce qui vient de se passer. */
function reread(client: QueryClient, approvals: ApprovalInboxData) {
  act(() => {
    client.setQueryData(approvalInboxOptions().queryKey, approvals, {
      updatedAt: Date.now() + 1_000,
    });
  });
}

/*
 * Escouade (#506, spec 15 §3) : la barre de gauche a une ligne par collègue IA, tous ses sujets
 * réunis. Le serveur dit s'il travaille ou attend (`ColleagueRow.working`, `waiting`) ; la tête en
 * tire « a fini » une fois la boîte relue. La section **Groupes** garde les règles d'une
 * conversation : la boîte des validations, son `busy` et son `work`.
 */
describe("barre latérale", () => {
  function colleague(
    agentId: string,
    more: Partial<ColleagueRow> = {},
  ): ColleagueRow {
    return {
      agentId,
      name: ROSTER.find((bot) => bot.id === agentId)?.name ?? agentId,
      active: true,
      pinned: false,
      assigned: false,
      currentChannelId: `sujet-${agentId}`,
      title: `Conversation ${agentId}`,
      lastMessageAt: null,
      unread: [],
      working: false,
      waiting: false,
      ...more,
    };
  }

  function renderSidebar(
    rows: ColleagueRow[],
    approvals: ApprovalInboxData,
    groups: ChannelSummary[] = [],
  ) {
    const client = newClient();
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      localEvaluation: false,
      edition: "team",
    });
    client.setQueryData(authKeys.currentUser(), {
      id: "maya",
      name: "Maya Chen",
      email: "maya@example.com",
      role: "user",
      onboarding: null,
    });
    client.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
      messageListEmphasis: "thread",
      approvalCardExplained: true,
      narration: null,
      skin: "openbot",
      proactive: "on",
    });
    client.setQueryDefaults(botLifecycleKeys.attention, {
      staleTime: Number.POSITIVE_INFINITY,
      refetchInterval: false,
    });
    client.setQueryData(botLifecycleKeys.attention, {
      bots: [],
      lastPingId: null,
    });
    client.setQueryData(approvalInboxOptions().queryKey, approvals);
    client.setQueryData(channelKeys.colleagues(), rows);
    client.setQueryData(channelKeys.groups(), {
      pages: [{ channels: groups, nextCursor: null }],
      pageParams: [""],
    });
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <SidebarProvider>
            <AppSidebar />
          </SidebarProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    /** La ligne d'un collègue IA ou d'un groupe : le lien qui porte son titre. */
    const row = async (id: string) => {
      const title = await view.findByText(`Conversation ${id}`);
      const link = title.closest("a");
      if (!link) throw new Error(`pas de ligne pour ${id}`);
      return link as HTMLElement;
    };
    const stateOf = async (id: string) =>
      (await row(id))
        .querySelector("[data-colleague-state]")
        ?.getAttribute("data-colleague-state");
    /** La barre relue, telle que le serveur la rend après un évènement. */
    const bar = (next: ColleagueRow[]) =>
      act(() => {
        client.setQueryData(channelKeys.colleagues(), next);
      });
    return { client, view, row, stateOf, bar };
  }

  test("attend une validation : une carte attend dans l'un de ses sujets", async () => {
    const { row, stateOf } = renderSidebar(
      [colleague("veille", { waiting: true }), colleague("courrier")],
      inbox([]),
    );
    expect(await stateOf("veille")).toBe("waiting");
    expect((await row("veille")).textContent).toContain(
      "Waiting for your approval",
    );
    expect(await stateOf("courrier")).toBe("idle");
  });

  test("au travail : l'un de ses sujets travaille, la ligne le dit « En cours »", async () => {
    const { row, stateOf } = renderSidebar(
      [colleague("veille", { working: true })],
      inbox([]),
    );
    expect(await stateOf("veille")).toBe("working");
    expect((await row("veille")).textContent).toContain("Working");
  });

  test("a fini quand le travail s'arrête, une fois la boîte relue ; la carte passe avant le travail", async () => {
    const { client, stateOf, bar } = renderSidebar(
      [
        colleague("veille", { working: true }),
        colleague("courrier", { working: true, waiting: true }),
      ],
      inbox([]),
    );
    expect(await stateOf("veille")).toBe("working");
    expect(await stateOf("courrier")).toBe("waiting");
    bar([
      colleague("veille"),
      colleague("courrier", { working: true, waiting: true }),
    ]);
    // Tant que la boîte n'est pas relue, une carte a peut-être arrêté le travail : au travail.
    expect(await stateOf("veille")).toBe("working");
    reread(client, inbox([]));
    await waitFor(async () => expect(await stateOf("veille")).toBe("done"));
  });

  test("le travail s'arrête sur une carte : il attend, sans « a fini » entre les deux", async () => {
    const { client, stateOf, bar } = renderSidebar(
      [colleague("veille", { working: true })],
      inbox([]),
    );
    expect(await stateOf("veille")).toBe("working");
    bar([colleague("veille")]);
    expect(await stateOf("veille")).toBe("working");
    bar([colleague("veille", { waiting: true })]);
    reread(client, inbox([{ botId: "veille", threadId: "fil-sujet" }]));
    const seen: (string | null | undefined)[] = [];
    await waitFor(async () => {
      seen.push(await stateOf("veille"));
      expect(seen.at(-1)).toBe("waiting");
    });
    expect(seen).not.toContain("done");
  });

  test("un groupe : une carte en attente pour son collègue dans ce fil, ou son travail", async () => {
    const { row } = renderSidebar(
      [],
      inbox([{ botId: "veille", threadId: "fil-g1" }]),
      [
        { ...conversation("g1", "veille"), agentIds: ["veille", "accueil"] },
        {
          ...conversation("g2", "veille", { work: [routine("veille")] }),
          agentIds: ["veille", "accueil"],
        },
      ],
    );
    // Les têtes d'un groupe portent un seul marqueur ; son état se dit dans la phrase cachée.
    expect((await row("g1")).textContent).toContain(
      "Waiting for your approval",
    );
    expect((await row("g2")).textContent).toContain("Working");
  });

  test("aucune ligne ne porte la pastille du béret ni ne dit « chef d'équipe »", async () => {
    const { row } = renderSidebar(
      [colleague("courrier"), colleague("veille")],
      inbox([]),
    );
    for (const id of ["courrier", "veille"]) {
      const line = await row(id);
      expect(line.querySelector("[data-mark='team-lead']")).toBeNull();
      expect(line.textContent).not.toContain("Team lead");
    }
  });
});

describe("en-tête de la conversation", () => {
  function header(
    props: {
      turn?: ConversationTurn | null;
      work?: ChannelWork[];
      approvals?: ApprovalInboxData;
      botId?: string;
    } = {},
  ) {
    const client = newClient();
    client.setQueryData(
      approvalInboxOptions().queryKey,
      props.approvals ?? inbox([]),
    );
    const draw = (turn: ConversationTurn | null): ReactNode => (
      <QueryClientProvider client={client}>
        <ConversationAvatar
          agentIds={[props.botId ?? "veille"]}
          channelId="conv-1"
          size={22}
          threadId="fil-conv-1"
          turn={turn}
          work={props.work}
        />
      </QueryClientProvider>
    );
    const view = render(draw(props.turn ?? null));
    const state = () =>
      view.container
        .querySelector("[data-colleague-state]")
        ?.getAttribute("data-colleague-state");
    return {
      client,
      view,
      state,
      redraw: (turn: ConversationTurn) => view.rerender(draw(turn)),
    };
  }

  const turn = (working: boolean, thinking = false): ConversationTurn => ({
    channelId: "conv-1",
    working,
    thinking,
  });

  test("attend une validation : une carte en attente avec son botId et le threadId de la conversation", () => {
    const { state, view } = header({
      approvals: inbox([{ botId: "veille", threadId: "fil-conv-1" }]),
      turn: turn(true),
    });
    // La carte passe avant le tour.
    expect(state()).toBe("waiting");
    expect(view.container.textContent).toContain("Waiting for your approval");
    cleanup();
    const elsewhere = header({
      approvals: inbox([{ botId: "veille", threadId: "fil-autre" }]),
    });
    expect(elsewhere.state()).toBe("idle");
  });

  test("au travail et réfléchit : le tour que la conversation décrit, le même marqueur", () => {
    const { state, view, redraw } = header({ turn: turn(true, true) });
    expect(state()).toBe("thinking");
    expect(
      view.container.querySelector("[data-marker='working']"),
    ).not.toBeNull();
    redraw(turn(true, false));
    expect(state()).toBe("working");
    expect(
      view.container.querySelector("[data-marker='working']"),
    ).not.toBeNull();
  });

  test("le tour d'une autre conversation ne compte pas", () => {
    const { state } = header({
      turn: { channelId: "conv-2", working: true, thinking: false },
    });
    expect(state()).toBe("idle");
  });

  test("une tâche programmée qui le nomme le montre au travail, comme dans la barre latérale", () => {
    const { state } = header({ work: [routine("veille")] });
    expect(state()).toBe("working");
  });

  test("a fini quand le tour s'arrête, une fois la boîte relue", async () => {
    const { client, state, redraw } = header({ turn: turn(true) });
    expect(state()).toBe("working");
    redraw(turn(false));
    // La boîte n'est pas encore relue : une carte a peut-être arrêté le tour.
    expect(state()).toBe("working");
    reread(client, inbox([]));
    await waitFor(() => expect(state()).toBe("done"));
  });

  test("le tour s'arrête sur une validation : il attend, sans « a fini » entre les deux", async () => {
    const { client, state, redraw } = header({ turn: turn(true) });
    redraw(turn(false));
    expect(state()).toBe("working");
    const seen: (string | null | undefined)[] = [];
    reread(client, inbox([{ botId: "veille", threadId: "fil-conv-1" }]));
    await waitFor(() => {
      seen.push(state());
      expect(state()).toBe("waiting");
    });
    expect(seen).not.toContain("done");
  });

  test("un tour que cette conversation n'a pas lancé : sa ligne dans la liste le dit au travail", async () => {
    // Revenir dans une conversation qui travaille, un autre onglet, une livraison depuis la
    // messagerie : la conversation n'a encore rien dit de son tour, la barre latérale le sait.
    const { client, state } = header();
    expect(state()).toBe("idle");
    list(client, [conversation("conv-1", "veille", { busy: true })]);
    await waitFor(() => expect(state()).toBe("working"));
    // Le `work` de sa ligne aussi, et la ligne d'une autre conversation ne compte pas.
    cleanup();
    const relay = header();
    list(relay.client, [
      conversation("conv-2", "veille", { busy: true }),
      conversation("conv-1", "veille", { work: [routine("accueil")] }),
    ]);
    await waitFor(() => expect(relay.state()).toBe("working"));
    // Le relais réglé, son `work` vidé : a fini, une fois la boîte relue.
    list(relay.client, [
      conversation("conv-2", "veille", { busy: true }),
      conversation("conv-1", "veille", { work: [] }),
    ]);
    reread(relay.client, inbox([]));
    await waitFor(() => expect(relay.state()).toBe("done"));
  });

  test("le socket dit la fin du tour : a fini ; une liste relue qui perd le busy : au repos", async () => {
    const { client, state } = header();
    list(client, [conversation("conv-1", "veille", { busy: true })]);
    await waitFor(() => expect(state()).toBe("working"));
    list(client, [conversation("conv-1", "veille", { busy: false })]);
    reread(client, inbox([]));
    await waitFor(() => expect(state()).toBe("done"));
    cleanup();
    const lost = header();
    list(lost.client, [conversation("conv-1", "veille", { busy: true })]);
    await waitFor(() => expect(lost.state()).toBe("working"));
    list(lost.client, [conversation("conv-1", "veille")]);
    reread(lost.client, inbox([]));
    await pause();
    expect(lost.state()).toBe("idle");
  });

  test("l'en-tête ne porte pas de béret, même pour un collègue que le serveur dit encore chef", () => {
    const { view } = header({ botId: "courrier" });
    expect(view.container.querySelector("[data-mark='team-lead']")).toBeNull();
    expect(view.container.textContent).not.toContain("Team lead");
  });
});

test("la présentation d'une conversation vide dit le nom, sans béret", () => {
  const client = newClient();
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "personal",
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationIntro
        agent={{
          id: "courrier",
          name: "Courrier",
          avatarSeed: "tete-02",
          visibility: "public",
        }}
      />
    </QueryClientProvider>,
  );
  expect(view.container.querySelector("[data-mark='team-lead']")).toBeNull();
  // Escouade (#540) : la tête est cachée aux lecteurs d'écran, le titre dit son nom.
  expect(
    view.getByRole("img", { hidden: true }).getAttribute("aria-label"),
  ).toBe("Courrier");
  expect(view.getByRole("heading", { name: "Courrier" })).toBeTruthy();
});

describe("annonce", () => {
  function announcer(start: ApprovalInboxData, clearAfterMs = 10_000) {
    const client = newClient();
    client.setQueryData(approvalInboxOptions().queryKey, start);
    const view = render(
      <QueryClientProvider client={client}>
        <ColleagueAnnouncer clearAfterMs={clearAfterMs} />
      </QueryClientProvider>,
    );
    const region = view.getByTestId("colleague-announcer");
    const set = (next: ApprovalInboxData) =>
      act(() => {
        client.setQueryData(approvalInboxOptions().queryKey, next);
      });
    return { region, set };
  }

  test("le passage à « attend votre validation » est annoncé par une région polie, l'action d'abord (#2127)", async () => {
    setLocale("fr");
    const { region, set } = announcer(inbox([]));
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    set(inbox([{ botId: "veille", threadId: "fil-1" }]));
    await waitFor(() =>
      expect(region.textContent).toBe(
        "gmail.send sur external. Veille attend votre validation.",
      ),
    );
  });

  test("ce qui attendait déjà au premier chargement n'est pas un passage", async () => {
    const { region, set } = announcer(
      inbox([{ botId: "veille", threadId: "fil-1" }]),
    );
    // Une relecture identique, puis une carte en moins : rien à annoncer.
    set(inbox([{ botId: "veille", threadId: "fil-1" }]));
    set(inbox([]));
    await settleReactWork();
    expect(region.textContent).toBe("");
  });

  test("une seconde carte du même collègue, avant que la phrase ne s'efface, est annoncée aussi", async () => {
    const { region, set } = announcer(inbox([]));
    set(inbox([{ botId: "courrier", threadId: "fil-1" }]));
    await waitFor(() =>
      expect(region.textContent).toBe(
        "gmail.send on external. Courrier is waiting for your approval.",
      ),
    );
    const first = region.firstElementChild;
    set(
      inbox([
        { botId: "courrier", threadId: "fil-1" },
        { botId: "courrier", threadId: "fil-2" },
      ]),
    );
    // La même phrase, dans un nouveau nœud : le lecteur d'écran la relit.
    await waitFor(() => expect(region.firstElementChild).not.toBe(first));
    expect(region.textContent).toBe(
      "gmail.send on external. Courrier is waiting for your approval.",
    );
  });

  test("seul ce passage est annoncé, chaque fois, et la phrase s'efface ensuite", async () => {
    const { region, set } = announcer(inbox([]), 30);
    set(inbox([{ botId: "courrier", threadId: "fil-1" }]));
    await waitFor(() =>
      expect(region.textContent).toBe(
        "gmail.send on external. Courrier is waiting for your approval.",
      ),
    );
    await waitFor(() => expect(region.textContent).toBe(""));
    // Le même collègue, arrêté dans une autre conversation : annoncé de nouveau.
    set(
      inbox([
        { botId: "courrier", threadId: "fil-1" },
        { botId: "courrier", threadId: "fil-2" },
      ]),
    );
    await waitFor(() =>
      expect(region.textContent).toBe(
        "gmail.send on external. Courrier is waiting for your approval.",
      ),
    );
  });
});

/*
 * Une fin de travail fait relire la boîte tout de suite, pour que la tête dise « a fini » ou
 * « attend votre validation » sans attendre les 10 secondes de son minuteur. Le début d'un tour ne
 * la fait pas relire : l'évènement porte aussi un `work` vide, qui n'y est pour rien.
 */
test("le socket : un busy à faux ou un relais réglé fait relire la boîte, pas le début d'un tour", async () => {
  ServerSocket.opened.length = 0;
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  try {
    const client = newClient();
    const read = () =>
      client.setQueryData(approvalInboxOptions().queryKey, inbox([]));
    read();
    client.setQueryData(channelKeys.list(), {
      pages: [{ channels: [conversation("g", "veille")], nextCursor: null }],
      pageParams: [""],
    });
    function Page() {
      useChannelEvents();
      return null;
    }
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
    const socket = ServerSocket.opened[0] as ServerSocket;
    const stale = () =>
      client.getQueryState(approvalInboxOptions().queryKey)?.isInvalidated;
    const event = (more: Record<string, unknown>) => ({
      channelId: "g",
      memberIds: ["maya"],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      ...more,
    });

    act(() => socket.say(event({ busy: true, work: [] })));
    expect(stale()).toBe(false);
    act(() => socket.say(event({ busy: false, work: [] })));
    expect(stale()).toBe(true);
    read();
    act(() => socket.say(event({ work: [routine("veille")] })));
    expect(stale()).toBe(false);
    act(() => socket.say(event({ work: [] })));
    expect(stale()).toBe(true);
  } finally {
    globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
  }
});
