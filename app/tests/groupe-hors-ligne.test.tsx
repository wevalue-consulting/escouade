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
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { GroupChat } from "@/components/channels/group-chat";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  answerGroupQuestionMutationOptions,
  type GroupMessage,
  groupKeys,
  sendGroupMessageMutationOptions,
  useOutgoingGroupLines,
} from "@/lib/groups";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#556) : hors ligne, une conversation de groupe le dit, et ce que la personne y envoie
 * reste à l'écran, marqué « En attente du réseau », jusqu'à ce qu'il parte, une seule fois.
 *
 * Avant, la zone de saisie se vidait et rien ne paraissait dans le fil : le message partait plus
 * tard sans que rien ne le dise, et la personne qui le croyait perdu le réécrivait.
 *
 * Le réseau est joué comme le navigateur le joue : `navigator.onLine` change, puis `window` reçoit
 * `offline` ou `online`. Le bandeau les lit, et TanStack Query aussi, qui met l'envoi en pause et le
 * reprend. Le groupe, l'envoi, la boîte des validations et la réponse à une question sont joués à
 * la frontière HTTP, comme le serveur y répond : au-dessus, tout est le vrai `GroupChat`.
 */

const CHANNEL = "group-offline";
const ERRANDS = "errand-helper";
const BUDGET = "budget-buddy";
const OFFLINE =
  "You're offline. Your messages will be sent when you're back online, as long as this page stays open.";
const WAITING = "Waiting for the network";
const TEXT = "Which area first on Saturday, downtown or Riverside?";
const QUESTION = "Where are you starting from?";
const ANSWER = "From home.";
const REPLY = "Downtown first, then Riverside on the way home.";
const REFUSED = "The server is not answering.";

function line(id: string, agentId: string | null, text: string): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId,
    text,
    status: "completed",
    createdAt: new Date().toISOString(),
  };
}

let messages: GroupMessage[] = [];
let groupSends: { id: string; text: string }[] = [];
let answers: unknown[] = [];
let questionOpen = false;
/** Held, the server has taken a message but its answer to the browser has not arrived yet. */
let answerHeld: Promise<void> = Promise.resolve();
/** The server refuses every message. */
let refusing = false;
let originalFetch: typeof fetch;
let signOutResponse: Promise<Response> | undefined;

/** Le réseau tombe ou revient, comme le navigateur le dit. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

let lecture = 200;
let readOnly = false;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/auth/sign-out" && signOutResponse)
      return signOutResponse;
    if (url.pathname === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === "/api/agents")
      return Response.json({
        agents: [
          { id: ERRANDS, name: "Errand Helper", avatarSeed: ERRANDS },
          { id: BUDGET, name: "Budget Buddy", avatarSeed: BUDGET },
        ],
      });
    if (url.pathname === `/api/groups/${CHANNEL}`) {
      // As the server takes a message: posted under the id the browser gave it, the Bots' turn
      // queued behind it.
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          id: string;
          text: string;
        };
        groupSends.push(body);
        if (refusing) {
          await answerHeld;
          return Response.json({ error: REFUSED }, { status: 503 });
        }
        messages = [
          ...messages,
          line(body.id, null, body.text),
          line(`${body.id}:${ERRANDS}`, ERRANDS, REPLY),
        ];
        await answerHeld;
        return Response.json({ id: body.id, queued: true }, { status: 202 });
      }
      if (lecture !== 200)
        return Response.json({ error: "Lecture refusée" }, { status: lecture });
      return Response.json({
        service: null,
        readOnly,
        bots: [
          { id: ERRANDS, name: "Errand Helper" },
          { id: BUDGET, name: "Budget Buddy" },
        ],
        people: [
          { userId: "me", email: "me@example.test", name: null, creator: true },
        ],
        messages,
      });
    }
    if (url.pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: questionOpen
          ? [
              {
                id: "q-1",
                botId: ERRANDS,
                conversationBotId: ERRANDS,
                threadId: "errand-helper-group-thread",
                channelId: CHANNEL,
                question: QUESTION,
                createdAt: "2026-12-08T09:00:00.000Z",
              },
            ]
          : [],
      });
    // As the server answers a group question: closed, and the answer posted to the group under the
    // id it gives every answer there (`approvals/questions.ts`).
    if (url.pathname === "/api/approvals/questions/q-1/respond") {
      answers.push(JSON.parse(String(init?.body)));
      if (refusing) {
        await answerHeld;
        return Response.json({ error: REFUSED }, { status: 503 });
      }
      questionOpen = false;
      messages = [...messages, line("person-response:q-1", null, ANSWER)];
      return Response.json({ id: "q-1", queued: true });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
beforeEach(() => {
  lecture = 200;
  readOnly = false;
  messages = [];
  groupSends = [];
  answers = [];
  questionOpen = false;
  answerHeld = Promise.resolve();
  refusing = false;
  signOutResponse = undefined;
});
afterEach(() => {
  // Back online before anything unmounts, so TanStack Query hears it too.
  act(() => network(true));
  onlineManager.setOnline(true);
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** One client per test, as the app has one: what one test leaves paused does not reach the next. */
function provider(queryClient: QueryClient) {
  return (children: ReactNode) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function group() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = provider(queryClient);
  const view = render(wrap(<GroupChat channelId={CHANNEL} />));
  return {
    queryClient,
    view,
    wrap,
    user: userEvent.setup({ document: document }),
  };
}

test("offline, a group shows the offline notice just above its composer, and drops it once back online", async () => {
  const { view } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  expect(view.queryByText(OFFLINE)).toBeNull();

  act(() => network(false));
  const notice = await view.findByText(OFFLINE);
  // The same polite region as in a conversation with one Bot, in the composer's own column.
  const region = notice.closest('[data-slot="offline-notice"]');
  expect(region?.getAttribute("role")).toBe("status");
  expect(region?.parentElement?.contains(box)).toBe(true);
  // Above it, as in a conversation with one Bot.
  expect(
    (region?.compareDocumentPosition(box) ?? 0) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  act(() => network(true));
  await waitFor(() => expect(view.queryByText(OFFLINE)).toBeNull());
});

test("a message sent offline stays on screen, marked as waiting for the network, and nothing goes", async () => {
  const { view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));

  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));

  // Not in the box, not lost: drawn as the person's message, faded, and saying what it waits for.
  const waiting = await view.findByText(WAITING);
  // Not a region of its own: born with its text, it is not read out. `groupe-echec-dit.test.tsx`.
  expect(waiting.hasAttribute("role")).toBe(false);
  const bubble = view.getByText(TEXT);
  expect(bubble.closest(".conversation-person-message")).toBeTruthy();
  expect(bubble.closest(".opacity-60")).toBeTruthy();
  expect(box.textContent).toBe("");
  // Nothing has left the browser.
  await settleReactWork();
  expect(groupSends).toEqual([]);
  expect(view.getByText(WAITING)).toBeTruthy();
});

test("back online, the waiting message goes once, and takes its place in the conversation", async () => {
  const { view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);

  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  expect(groupSends[0]?.text).toBe(TEXT);
  await waitFor(() => expect(view.queryByText(WAITING)).toBeNull());
  // In the conversation once: the line that arrived replaced the waiting one.
  await waitFor(() => expect(view.getAllByText(TEXT)).toHaveLength(1));
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeNull();

  // Once: the network coming back again, or the tab coming back to the front, sends nothing more.
  act(() => network(true));
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
});

test("refused once back online, the message is not retried: the refusal is said and the words come back", async () => {
  refusing = true;
  const { view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);

  act(() => network(true));
  expect((await view.findByRole("alert")).textContent).toBe(REFUSED);
  await waitFor(() => expect(box.textContent).toBe(TEXT));
  expect(view.queryByText(WAITING)).toBeNull();
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
});

test("leaving the group and coming back offline, the message still waits there, and goes once", async () => {
  const { view, wrap, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);

  // Another screen, then the group again: the route keys `GroupChat` on its channel, so it remounts.
  view.rerender(wrap(<p>Somewhere else</p>));
  expect(view.queryByText(TEXT)).toBeNull();
  view.rerender(wrap(<GroupChat channelId={CHANNEL} />));
  expect(await view.findByText(WAITING)).toBeTruthy();
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeTruthy();

  // The person, unsure it went, writes it again: it stays in the box, behind the one waiting.
  const again = await view.findByRole("textbox", { name: "Message" });
  await user.type(again, TEXT);
  await user.keyboard("{Enter}");
  await settleReactWork();
  expect(again.textContent).toBe(TEXT);

  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  await waitFor(() => expect(view.queryByText(WAITING)).toBeNull());
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
});

test("a message written offline in a group the person has left goes once the network is back", async () => {
  const { view, wrap, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);

  view.rerender(wrap(<p>Somewhere else</p>));
  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  expect(groupSends[0]?.text).toBe(TEXT);
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
});

test("la déconnexion avant le retour du réseau empêche l'envoi du message au groupe", async () => {
  const { view, wrap, user, queryClient } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, TEXT);
  await user.keyboard("{Enter}");
  await view.findByText(WAITING);
  view.rerender(wrap(<p>Se connecter</p>));
  forgetOfflineOutbox();
  act(() => network(true));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(groupSends).toHaveLength(0);
});

test.each([true, false])(
  "message et réponse en attente pendant la déconnexion (réussie : %s)",
  async (accepted) => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      provider(client)(children);
    const lines = () =>
      renderHook(() => useOutgoingGroupLines(CHANNEL), { wrapper });
    const first = lines();
    const ending = Promise.withResolvers<Response>();
    signOutResponse = ending.promise;
    const signingOut = new MutationObserver(
      client,
      signOutMutationOptions(client),
    ).mutate();
    await settleReactWork();
    act(() => network(false));
    const message = new MutationObserver(
      client,
      sendGroupMessageMutationOptions(client, CHANNEL),
    ).mutate({ id: "m", text: TEXT, agentId: null });
    const answer = new MutationObserver(
      client,
      answerGroupQuestionMutationOptions(client, CHANNEL),
    ).mutate({ id: "q-1", response: ANSWER });
    await waitFor(() =>
      expect(first.result.current.map((line) => line.text)).toEqual([
        TEXT,
        ANSWER,
      ]),
    );
    await act(async () => {
      ending.resolve(Response.json({}, { status: accepted ? 200 : 503 }));
      if (accepted) await signingOut;
      else await expect(signingOut).rejects.toThrow();
    });
    const next = lines();
    const expected = accepted ? [] : [TEXT, ANSWER];
    expect(next.result.current.map((line) => line.text)).toEqual(expected);
    await waitFor(() =>
      expect(first.result.current.map((line) => line.text)).toEqual(expected),
    );
    // Les deux vues ont été quittées avant la reprise de la file.
    first.unmount();
    next.unmount();
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    await Promise.all([message, answer]);
    expect(groupSends.map((line) => line.text)).toEqual(accepted ? [] : [TEXT]);
    expect(answers).toEqual(accepted ? [] : [{ response: ANSWER }]);
  },
);

test("la fermeture retire la réponse libre du groupe avant tout nouvel envoi", async () => {
  questionOpen = true;
  const { view, wrap, user, queryClient } = group();
  await view.findByRole("region", { name: /waiting on your answer/ });
  const box = view.getByRole("textbox", { name: "Message" });
  await user.type(box, ANSWER);
  const send = view.getByRole("button", { name: "Send message" });
  act(forgetOfflineOutbox);
  view.rerender(wrap(<GroupChat channelId={CHANNEL} />));
  await user.click(send);
  expect(box.isConnected).toBe(false);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(answers).toEqual([]);
  expect(groupSends).toEqual([]);
});

test("an answer to a Bot's question, written offline, waits on screen too, and is answered once", async () => {
  questionOpen = true;
  const { view, user } = group();
  await view.findByRole("region", {
    name: "Errand Helper is waiting on your answer",
  });
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));

  await user.type(box, ANSWER);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);
  expect(
    view
      .getAllByText(ANSWER)
      .some((found) => found.closest(".conversation-person-message")),
  ).toBe(true);
  await settleReactWork();
  expect(answers).toEqual([]);
  expect(groupSends).toEqual([]);

  act(() => network(true));
  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));
  await waitFor(() => expect(view.queryByText(WAITING)).toBeNull());
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: "Errand Helper is waiting on your answer",
      }),
    ).toBeNull(),
  );
  await settleReactWork();
  expect(answers).toHaveLength(1);
  expect(groupSends).toEqual([]);
});

test("a message already in the conversation is not drawn a second time while its send settles", async () => {
  let release = () => {};
  answerHeld = new Promise((resolve) => {
    release = resolve;
  });
  const { queryClient, view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(1));

  // The group is read again, as its polling does, before the server's answer to the send arrives.
  await act(() =>
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(CHANNEL) }),
  );
  // Drawn from the new read: the Bot's line that came with it is on screen.
  await view.findByText(REPLY);
  expect(view.getAllByText(TEXT)).toHaveLength(1);

  release();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await settleReactWork();
  expect(view.getAllByText(TEXT)).toHaveLength(1);
});

test("online, a message goes at once, and is never marked as waiting", async () => {
  const { view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  expect(view.queryByText(WAITING)).toBeNull();
  await waitFor(() => expect(view.getAllByText(TEXT)).toHaveLength(1));
  expect(view.queryByText(WAITING)).toBeNull();
});

for (const status of [503, 403, 200])
  test(`#1098 : le brouillon reste protégé si le groupe devient indisponible (lecture ${status})`, async () => {
    messages = [line("precedent", null, "Message antérieur")];
    const { view, user, queryClient } = group();
    const field = await view.findByRole("textbox", { name: "Message" });
    await user.type(field, "Brouillon privé");
    expect(view.getByText("Message antérieur")).toBeTruthy();
    const reload = async () => {
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: groupKeys.detail(CHANNEL),
        });
      });
    };
    lecture = status;
    readOnly = status === 200;
    await reload();
    if (readOnly) await view.findByText(/You can still read the conversation/);
    else {
      await view.findByRole("alert");
      expect(view.queryByText("Message antérieur")).toBeNull();
      expect(view.queryByRole("textbox")).toBeNull();
    }
    expect(field.isConnected).toBe(true);
    expect(
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ).toBe(false);
    await user.keyboard("{Enter}");
    expect(groupSends).toHaveLength(0);
    expect(answers).toHaveLength(0);
    lecture = 200;
    readOnly = false;
    if (status === 200) await reload();
    else
      await user.click(
        view.getByRole("button", { name: "Reload conversation" }),
      );
    await waitFor(() =>
      expect(
        view
          .getByRole("button", { name: "Send message" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(view.getByRole("textbox", { name: "Message" })).toBe(field);
    expect(field.textContent).toBe("Brouillon privé");
    expect(groupSends).toHaveLength(0);
  });

for (const question of [false, true])
  for (const suite of ["", "suite"])
    test(`#1106 : refus tardif après une erreur de lecture (réponse ${question}, suite ${!!suite})`, async () => {
      questionOpen = question;
      const { view, user, queryClient } = group();
      const field = await view.findByRole("textbox", { name: "Message" });
      if (question)
        await view.findByRole("region", {
          name: "Errand Helper is waiting on your answer",
        });
      const pending = Promise.withResolvers<void>();
      answerHeld = pending.promise;
      refusing = true;
      const text = question ? ANSWER : TEXT;
      const writes = question ? answers : groupSends;
      try {
        await user.type(field, text);
        await user.keyboard("{Enter}");
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(field.textContent).toBe("");
        if (suite) await user.type(field, suite);
        lecture = 503;
        await act(async () => {
          await queryClient.invalidateQueries({
            queryKey: groupKeys.detail(CHANNEL),
          });
        });
        await view.findByRole("alert");
        expect(view.queryByRole("textbox")).toBeNull();
        pending.resolve();
        await waitFor(() => expect(queryClient.isMutating()).toBe(0));
        await settleReactWork();
        expect(
          window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
        ).toBe(false);
        lecture = 200;
        await user.click(
          view.getByRole("button", { name: "Reload conversation" }),
        );
        const again = await view.findByRole("textbox", { name: "Message" });
        expect(again).toBe(field);
        expect(again.textContent).toBe([text, suite].filter(Boolean).join(" "));
        expect(writes).toHaveLength(1);
        expect(view.getByRole("alert").textContent).toBe(REFUSED);
      } finally {
        pending.resolve();
      }
    });
