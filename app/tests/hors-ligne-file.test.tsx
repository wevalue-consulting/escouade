// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import {
  forgetOfflineOutbox,
  waitingIn,
} from "@/components/channels/composer/offline-outbox";
import { ConversationView } from "@/components/channels/conversation-view";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#555) : un message écrit hors ligne survit au changement de conversation.
 *
 * Hors ligne, il attend dans la file de sa conversation. La personne en ouvre une autre : la vue de
 * la première se démonte (`key={channel.id}`), et la file passait avec elle. Elle attend maintenant
 * hors de la vue, et part dans sa conversation au retour du réseau, une seule fois.
 *
 * Le runtime est joué à la frontière HTTP, comme dans `reessayer-panne-modele.test.tsx` : `/run`
 * répond et garde ce qu'il a reçu. Tout le reste est réel : `ChannelChat`, la vue, la file, la zone
 * de saisie. Le réseau est joué comme le navigateur le joue : `navigator.onLine`, puis `online` ou
 * `offline` sur `window`.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;

function conversation(id: string): AgentChannel {
  return {
    id,
    name: id,
    agentIds: ["outbox-bot"],
    threadId: `${id}-thread`,
    active: true,
    lastMessageAt: "2026-12-07T00:00:00.000Z",
  };
}
const A = conversation("outbox-a");
const B = conversation("outbox-b");
const C = conversation("outbox-c");

let originalFetch: typeof fetch;
/** What each `/run` received, in order. */
let runs: RunAgentInput[] = [];
/** Whether `/run` fails, as a server refusing every request would. */
let runsFail = false;
/** Every `DELETE /api/attachments/:id`: a staged file given back. */
let released: string[] = [];
/** When set, `/run` answers only once it settles: a send still on its way. */
let runGate: Promise<void> | undefined;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** Whether the sign-out has answered, and the runs asked for after it. */
let signedOut = false;
let runsAfterSignOut = 0;

async function run(input: RunAgentInput): Promise<Response> {
  runs.push(input);
  if (signedOut) runsAfterSignOut += 1;
  await runGate;
  if (runsFail) return NativeResponse.json({}, { status: 503 });
  const messageId = `reply-${input.runId}`;
  return sse([
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "Noted." },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ]);
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url.pathname === "/api/auth/sign-out") {
        signedOut = true;
        return NativeResponse.json({ success: true });
      }
      if (url.pathname.startsWith("/api/attachments/") && method === "DELETE") {
        released.push(url.pathname);
        return new NativeResponse(null, { status: 204 });
      }
      // A file staged by the composer, as `POST /api/channels/:id/attachments` answers it.
      if (url.pathname.endsWith("/attachments") && method === "POST") {
        const file = (await request().formData()).get("file") as File;
        return NativeResponse.json(
          {
            id: `stored-${file.name}`,
            name: file.name,
            mimeType: "text/plain",
          },
          { status: 201 },
        );
      }
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/outbox-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/outbox-bot")
        return NativeResponse.json({
          agent: { id: "outbox-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/outbox-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "outbox-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      // New conversations: nothing to replay.
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      return NativeResponse.json({}, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
// What another test file left waiting must not be sent from here.
beforeEach(() => forgetOfflineOutbox());
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  forgetOfflineOutbox();
  runs = [];
  runsFail = false;
  runGate = undefined;
  signedOut = false;
  runsAfterSignOut = 0;
  released = [];
  network(true);
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The network drops or comes back, as the browser says so. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function screen(channel: AgentChannel) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat
          channel={channel}
          key={channel.id}
          runtimeAgentId="outbox-bot"
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

function open(channel: AgentChannel) {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [A, B, C].map((each) => ({
          ...each,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-07T00:00:00.000Z",
          pinned: false,
          lastReadAt: null,
        })),
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(screen(channel));
}

/**
 * The conversation on "/", beside the menus' sign-out button: the shared mutation, then "/sign", as
 * `useSignOut` and the skins' menus do. The conversation is still open when the mutation answers,
 * and closes on the way to "/sign".
 */
function openWithSignOut(channel: AgentChannel) {
  function SignOutButton() {
    const signOut = useMutation(signOutMutationOptions(queryClient));
    const navigate = useNavigate();
    return (
      <button
        type="button"
        onClick={() =>
          signOut.mutate(undefined, {
            onSuccess: () => void navigate({ to: "/sign" }),
          })
        }
      >
        Se déconnecter
      </button>
    );
  }
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => (
          <>
            <SignOutButton />
            {screen(channel)}
          </>
        ),
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/sign",
        component: () => <p>Se connecter</p>,
      }),
    ]),
  });
  const view = open(channel);
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

async function signOutFrom(
  view: ReturnType<typeof open>,
  router: { state: { location: { pathname: string } } },
) {
  await userEvent.click(view.getByRole("button", { name: "Se déconnecter" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
  await settleReactWork();
}

async function sendOffline(view: ReturnType<typeof open>, text: string) {
  act(() => network(false));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText("Waiting for the network");
}

/** The person's requests a run carried, by their words. */
function requests(input: RunAgentInput | undefined) {
  return (input?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

test("a message written offline in A goes to A once the network is back, after the person opened B", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  expect(runs).toHaveLength(0);

  // The person opens B before the network comes back: A's view goes.
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  expect(view.queryByText("Draft the committee note")).toBeNull();

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.threadId).toBe(A.threadId);
  expect(requests(runs[0])).toEqual(["Draft the committee note"]);

  // Once: nothing sends it again, and B sent nothing.
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(released).toEqual([]);
});

test("A, then B, then C: what waits for A is never shown nor sent anywhere else", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  // B is drawn while A is still parked here: only a later conversation reads a full outbox.
  view.rerender(screen(C));
  await view.findByRole("textbox", { name: "Message" });
  await settleReactWork();
  expect(view.queryByText("Draft the committee note")).toBeNull();

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(runs[0]?.threadId).toBe(A.threadId);
});

test("A and B each have a message written offline: each goes to its own conversation", async () => {
  const view = open(A);
  await sendOffline(view, "Note for A");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  await sendOffline(view, "Note for B");
  view.rerender(screen(C));
  await view.findByRole("textbox", { name: "Message" });

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(2));
  await settleReactWork();
  expect(runs).toHaveLength(2);
  const byThread = Object.fromEntries(
    runs.map((input) => [input.threadId, requests(input)]),
  );
  expect(byThread[A.threadId]).toEqual(["Note for A"]);
  expect(byThread[B.threadId]).toEqual(["Note for B"]);
});

test("the network coming back again does not send it a second time", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await settleReactWork();
  act(() => network(false));
  act(() => network(true));
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("the network coming back as the person opens B still sends it to A, once", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");

  // The browser is online again, but A's view has not drained its queue yet when B opens.
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => true,
  });
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });

  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.threadId).toBe(A.threadId);
  expect(requests(runs[0])).toEqual(["Draft the committee note"]);
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(released).toEqual([]);
});

test("back in A while still offline, the message waits there again, can be taken back, and goes once", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });

  view.rerender(screen(A));
  // On screen again, still saying what it waits for, and still the person's to take back.
  await view.findByText("Waiting for the network");
  expect(view.getByText("Draft the committee note")).toBeTruthy();
  expect(
    view.getByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.threadId).toBe(A.threadId);
  expect(requests(runs[0])).toEqual(["Draft the committee note"]);
  // Once: from this view, and not a second time from where it waited while A was closed.
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("taken back in A before the network returns, it never goes", async () => {
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  view.rerender(screen(A));
  await view.findByText("Waiting for the network");
  // The conversation finishes opening first: the row is drawn again once its history is read.
  await settleReactWork();
  fireEvent.click(
    view.getByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  );
  await settleReactWork();
  expect(view.queryByText("Waiting for the network")).toBeNull();

  act(() => network(true));
  await settleReactWork();
  expect(runs).toHaveLength(0);
});

test("a send that fails once the network is back is not tried again on its own, and waits in A for the person", async () => {
  runsFail = true;
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });

  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await settleReactWork();
  // A server refusing everything does not get the same message again and again.
  act(() => network(false));
  act(() => network(true));
  await settleReactWork();
  expect(runs).toHaveLength(1);

  // It is not lost: back in A, it waits there, for the person to send something or take it back.
  view.rerender(screen(A));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("sent from A itself once the network is back, a failed send still waits in A after the person leaves", async () => {
  runsFail = true;
  const view = open(A);
  await sendOffline(view, "Draft the committee note");

  // The network comes back while the person is still in A: A's own queue sends it, and it fails.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();

  // Leaving A does not lose it, and nothing sends it on its own.
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  view.rerender(screen(A));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(released).toEqual([]);
});

test("sent from A itself, a send that fails after the person left A still waits in A", async () => {
  runsFail = true;
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const view = open(A);
  await sendOffline(view, "Draft the committee note");

  // The network comes back in A, A's own queue sends it, and the person opens B before it answers.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  await act(async () => answer());
  await settleReactWork();

  view.rerender(screen(A));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(released).toEqual([]);
});

test("joined to a new message, a send that fails after the person left A keeps what was written offline", async () => {
  runsFail = true;
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  // Back online in A: the first send fails, and the message waits in A, held.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await view.findByRole("button", {
    name: "Remove queued message: Draft the committee note",
  });

  // A new message joins it on its way; the person opens B before the answer, which fails.
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "And the agenda",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(2));
  // The failed first send stays in the transcript; the new request carries both, joined.
  expect(requests(runs[1]).at(-1)).toBe(
    "Draft the committee note\nAnd the agenda",
  );
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  await act(async () => answer());
  await settleReactWork();

  view.rerender(screen(A));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();
  await settleReactWork();
  expect(runs).toHaveLength(2);
});

test("a send from the outbox that fails while A is open again still waits in A after the person leaves once more", async () => {
  runsFail = true;
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const view = open(A);
  await sendOffline(view, "Draft the committee note");
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });

  // The network is back and the send leaves from B; the person opens A before it answers.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  view.rerender(screen(A));
  await view.findByRole("textbox", { name: "Message" });
  await act(async () => answer());
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();

  // Leaving A again does not lose it, and nothing sends it on its own.
  view.rerender(screen(B));
  await view.findByRole("textbox", { name: "Message" });
  view.rerender(screen(A));
  expect(
    await view.findByRole("button", {
      name: "Remove queued message: Draft the committee note",
    }),
  ).toBeTruthy();
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(released).toEqual([]);
});

test("a file parked offline rides with its message once the network is back, and is never given back on the way", async () => {
  const sent: ComposerDraft[] = [];
  const first = render(
    <ConversationView
      channelId="outbox-files"
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      queueWhileBusy
    />,
  );
  act(() => network(false));
  fireEvent.drop(first.container.querySelector("form") as HTMLFormElement, {
    dataTransfer: {
      files: [new File(["hello"], "notes.txt", { type: "text/plain" })],
      items: [],
      types: ["Files"],
    },
  });
  await waitFor(() => {
    expect(first.queryByLabelText("Remove notes.txt")).not.toBeNull();
    const button = first.queryByLabelText(
      "Send message",
    ) as HTMLButtonElement | null;
    expect(button?.disabled).toBe(false);
  });
  const user = userEvent.setup({ document: first.container.ownerDocument });
  await user.type(
    await first.findByRole("textbox", { name: "Message" }),
    "Here are the notes",
  );
  await user.click(first.getByRole("button", { name: "Send message" }));
  await first.findByText("Waiting for the network");

  // The person goes elsewhere: the file is not given back with the view.
  first.unmount();
  await settleReactWork();
  expect(released).toEqual([]);

  act(() => network(true));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.text).toBe("Here are the notes");
  expect(sent[0]?.attachments.map((attachment) => attachment.filename)).toEqual(
    ["notes.txt"],
  );
  await settleReactWork();
  expect(sent).toHaveLength(1);
  expect(released).toEqual([]);
});

test("signing out from A, which holds a message written offline after a failed send: nothing stays in the tab", async () => {
  runsFail = true;
  const { view, router } = openWithSignOut(A);
  await sendOffline(view, "Draft the committee note");
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await view.findByRole("button", {
    name: "Remove queued message: Draft the committee note",
  });

  // A closes after the sign-out answered: what it held is not put back.
  await signOutFrom(view, router);
  expect(waitingIn(A.id)).toBeUndefined();
});

test("signing out from A during a turn, with a message written offline waiting: nothing is sent after it", async () => {
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const { view, router } = openWithSignOut(A);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "First request",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1));
  // The turn is still on its way; the network drops, the person writes, the network comes back.
  act(() => network(false));
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Draft the committee note",
  );
  await user.click(
    view.getByRole("button", { name: /^(Send message|Queue message)$/ }),
  );
  await view.findByText("Waiting for the network");
  act(() => network(true));
  await settleReactWork();

  await signOutFrom(view, router);
  await act(async () => answer());
  await settleReactWork();
  act(() => network(false));
  act(() => network(true));
  await settleReactWork();
  expect(runsAfterSignOut).toBe(0);
  expect(waitingIn(A.id)).toBeUndefined();
});

test("a send from the outbox still on its way at sign-out, which then fails, is not put back", async () => {
  runsFail = true;
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const first = open(A);
  await sendOffline(first, "Draft the committee note");
  first.unmount();
  const { view, router } = openWithSignOut(B);
  await view.findByRole("textbox", { name: "Message" });

  // The network is back: the outbox sends A's message; the person signs out before it answers.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await signOutFrom(view, router);
  await act(async () => answer());
  await settleReactWork();
  expect(waitingIn(A.id)).toBeUndefined();
});

test("a send from A itself still on its way at sign-out, which then fails, is not put back", async () => {
  runsFail = true;
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  runGate = answered;
  const { view, router } = openWithSignOut(A);
  await sendOffline(view, "Draft the committee note");

  // The network is back in A: its own queue sends; the person signs out before it answers.
  act(() => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  await signOutFrom(view, router);
  await act(async () => answer());
  await settleReactWork();
  expect(waitingIn(A.id)).toBeUndefined();
});
