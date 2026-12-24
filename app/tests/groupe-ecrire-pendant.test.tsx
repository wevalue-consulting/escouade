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
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupChat, QueuedAnnouncer } from "@/components/channels/group-chat";
import { type GroupMessage, groupKeys } from "@/lib/groups";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#425, spec 14 §5) : dans une conversation de groupe, on écrit pendant qu'un collègue IA
 * travaille. Le message part au serveur, qui met son tour en file, et il s'affiche « En attente »
 * jusqu'à ce que son tour commence.
 *
 * Avant, Entrée ne faisait rien et le bouton Envoyer restait grisé tant qu'un collègue IA
 * travaillait : la personne attendait la fin de son tour pour écrire.
 *
 * Le groupe, l'envoi, la boîte des validations et la réponse à une question sont joués à la
 * frontière HTTP, comme le serveur y répond pendant un tour : le message est posté, son tour attend
 * en file, et aucune ligne de collègue IA ne lui répond encore. Au-dessus, tout est le vrai
 * `GroupChat`. Le réseau est joué comme le navigateur le joue (`groupe-hors-ligne.test.tsx`).
 */

const CHANNEL = "group-while-working";
const ERRANDS = "errand-helper";
const BUDGET = "budget-buddy";
const FIRST = "Plan Saturday's errands.";
const WORKING = "Looking at the opening hours…";
const TEXT = "Not the market, it is closed on Saturdays.";
const SECOND = "And keep it under an hour.";
const TEAMMATE = "Can you add the pharmacy?";
const QUESTION = "Where are you starting from?";
const ANSWER = "From home.";
const QUEUED = "Queued";
const WAITING = "Waiting for the network";
const ANNOUNCED = "Your message is queued. It will be read in turn.";
const REFUSED = "The server is not answering.";

function line(
  id: string,
  agentId: string | null,
  text: string,
  status: GroupMessage["status"] = "completed",
  ownerUserId = "me",
): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId,
    agentId,
    text,
    status,
    createdAt: new Date().toISOString(),
  };
}

/** Errand Helper is answering the person's first message: its line is still being written. */
function working(): GroupMessage[] {
  return [
    line("m-1", null, FIRST),
    line(`m-1:${ERRANDS}`, ERRANDS, WORKING, "running"),
  ];
}

let messages: GroupMessage[] = [];
let groupSends: { id: string; text: string }[] = [];
let answers: unknown[] = [];
let questionOpen = false;
/** Held, the server has not taken the message yet: it is still on its way. */
let postHeld: Promise<void> = Promise.resolve();
/** The server refuses every message. */
let refusing = false;
let originalFetch: typeof fetch;

/** Le réseau tombe ou revient, comme le navigateur le dit. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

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
      // As the server takes a message during a turn (`group.ts`, `send`): posted under the id the
      // browser gave it, its own turn queued behind the one running, and no Bot on it yet.
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          id: string;
          text: string;
        };
        groupSends.push(body);
        await postHeld;
        if (refusing) return Response.json({ error: REFUSED }, { status: 503 });
        messages = [...messages, line(body.id, null, body.text)];
        return Response.json({ id: body.id, queued: true }, { status: 202 });
      }
      return Response.json({
        service: null,
        readOnly: false,
        bots: [
          { id: ERRANDS, name: "Errand Helper" },
          { id: BUDGET, name: "Budget Buddy" },
        ],
        people: [
          { userId: "me", email: "me@example.test", name: null, creator: true },
          {
            userId: "teammate",
            email: "teammate@example.test",
            name: null,
            creator: false,
          },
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
                botId: BUDGET,
                conversationBotId: BUDGET,
                threadId: "budget-buddy-group-thread",
                channelId: CHANNEL,
                question: QUESTION,
                createdAt: "2026-12-08T09:00:00.000Z",
              },
            ]
          : [],
      });
    // As the server answers a group question: closed, the answer posted to the group under the id it
    // gives every answer there, and the asking Bot's turn on it queued (`approvals/questions.ts`).
    if (url.pathname === "/api/approvals/questions/q-1/respond") {
      answers.push(JSON.parse(String(init?.body)));
      questionOpen = false;
      messages = [...messages, line("person-response:q-1", null, ANSWER)];
      return Response.json({ id: "q-1", queued: true });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
beforeEach(() => {
  messages = working();
  groupSends = [];
  answers = [];
  questionOpen = false;
  postHeld = Promise.resolve();
  refusing = false;
});
afterEach(() => {
  act(() => network(true));
  onlineManager.setOnline(true);
  setLocale("en");
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function group() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  return {
    queryClient,
    view,
    user: userEvent.setup({ document: document }),
    /** The group is read again, as its polling does once the server has moved on. */
    readAgain: () =>
      act(() =>
        queryClient.invalidateQueries({ queryKey: groupKeys.detail(CHANNEL) }),
      ),
  };
}

/** What the polite region above the composer says, for somebody who cannot see the line. */
function announced(view: ReturnType<typeof render>): string {
  return (
    view.container.querySelector('[data-slot="queued-announcer"]')
      ?.textContent ?? ""
  );
}

/** The sentence's node in that region: a new node is a new announcement. */
function said(view: ReturnType<typeof render>): Element | null {
  return view.container.querySelector('[data-slot="queued-announcer"] p');
}

test("while a Bot works, a member's message goes to the server and shows as queued until the turn that reads it", async () => {
  const { view, user, readAgain } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });

  // Sending is not held while the Bot works.
  await user.type(box, TEXT);
  const send = view.getByRole("button", { name: "Send message" });
  expect(send.hasAttribute("disabled")).toBe(false);
  await user.click(send);
  await waitFor(() =>
    expect(groupSends).toEqual([expect.objectContaining({ text: TEXT })]),
  );

  // In the conversation, faded and saying it waits; the box is free for the next one.
  const label = await view.findByText(QUEUED);
  const bubble = view.getByText(TEXT);
  expect(bubble.closest(".conversation-person-message")).toBeTruthy();
  expect(bubble.closest(".opacity-60")).toBeTruthy();
  expect(label.closest('[data-slot="message-footer"]')).toBeTruthy();
  expect(box.textContent).toBe("");
  // Not the word of a message that has not left.
  expect(view.queryByText(WAITING)).toBeNull();
  // Said once, in the one polite region, not by a region of its own on the line.
  expect(label.closest('[role="status"]')).toBeNull();
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));

  // Still waiting while the Bot goes on with the turn before it.
  await readAgain();
  await settleReactWork();
  expect(view.getByText(QUEUED)).toBeTruthy();

  // Its own turn starts: the server's first Bot line for it appears, and it no longer waits.
  const id = groupSends[0]?.id ?? "";
  messages = [
    ...messages.map((row) =>
      row.status === "running" ? { ...row, status: "completed" as const } : row,
    ),
    line(`${id}:${ERRANDS}`, ERRANDS, "", "running"),
  ];
  await readAgain();
  await waitFor(() => expect(view.queryByText(QUEUED)).toBeNull());
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeNull();
});

test("several messages written during one turn each go, in order, and each waits", async () => {
  const { view, user } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });

  await user.type(box, TEXT);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(groupSends).toHaveLength(1));
  await view.findByText(QUEUED);
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));
  const first = said(view);
  await user.type(box, SECOND);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(groupSends).toHaveLength(2));

  expect(groupSends.map((sent) => sent.text)).toEqual([TEXT, SECOND]);
  await waitFor(() => expect(view.getAllByText(QUEUED)).toHaveLength(2));
  // The second is said too: a new node, so a screen reader reads the same sentence again.
  await waitFor(() => expect(said(view)).not.toBe(first));
  expect(said(view)?.textContent).toBe(ANNOUNCED);
});

test("with no Bot at work, a message goes as before and is never marked as queued", async () => {
  messages = [
    line("m-1", null, FIRST),
    line(`m-1:${ERRANDS}`, ERRANDS, "Done: three stops."),
  ];
  let release = () => {};
  postHeld = new Promise((resolve) => {
    release = resolve;
  });
  const { view, user } = group();
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(1));

  // While it goes: drawn as sent, neither faded, nor marked, nor announced.
  await view.findByText(TEXT);
  await settleReactWork();
  expect(view.queryByText(QUEUED)).toBeNull();
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeNull();
  expect(announced(view)).toBe("");

  release();
  await waitFor(() => expect(view.getAllByText(TEXT)).toHaveLength(1));
  await settleReactWork();
  expect(view.queryByText(QUEUED)).toBeNull();
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeNull();
  expect(announced(view)).toBe("");
});

test("while it goes, a message sent during a turn already shows as queued, not as sent", async () => {
  let release = () => {};
  postHeld = new Promise((resolve) => {
    release = resolve;
  });
  const { queryClient, view, user } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(1));

  // The server has not taken it yet: the line is the one on its way, already faded and queued, but
  // not announced, since the server may still refuse it.
  await view.findByText(QUEUED);
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeTruthy();
  await settleReactWork();
  expect(announced(view)).toBe("");

  // Taken: its line is in the conversation, and now it is said.
  release();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));
  expect(view.getAllByText(TEXT)).toHaveLength(1);
  expect(view.getByText(QUEUED)).toBeTruthy();
});

test("refused by the server, a message written during a turn is never announced as queued", async () => {
  refusing = true;
  let release = () => {};
  postHeld = new Promise((resolve) => {
    release = resolve;
  });
  const { view, user } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  await view.findByText(QUEUED);
  await settleReactWork();

  // The refusal is said, the words come back, and nothing ever said it was queued.
  release();
  expect((await view.findByRole("alert")).textContent).toBe(REFUSED);
  await waitFor(() => expect(box.textContent).toBe(TEXT));
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
  expect(view.queryByText(QUEUED)).toBeNull();
  expect(announced(view)).toBe("");
});

test("the announcement empties itself after a while, and a later one is said again", async () => {
  const view = render(<QueuedAnnouncer clearAfterMs={50} ids={[]} />);
  view.rerender(<QueuedAnnouncer clearAfterMs={50} ids={["m-2"]} />);
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));
  await waitFor(() => expect(announced(view)).toBe(""));
  // Emptied, the region is there still, ready for the next one.
  view.rerender(<QueuedAnnouncer clearAfterMs={50} ids={["m-2", "m-3"]} />);
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));
});

test("a teammate's message waiting on the turn shows as queued, and is not announced to this member", async () => {
  const { view, readAgain } = group();
  await view.findByText(WORKING);
  messages = [
    ...messages,
    line("m-2", null, TEAMMATE, "completed", "teammate"),
  ];
  await readAgain();
  const label = await view.findByText(QUEUED);
  expect(view.getByText(TEAMMATE).closest(".opacity-60")).toBeTruthy();
  expect(label.closest('[data-slot="message-footer"]')).toBeTruthy();
  await settleReactWork();
  expect(announced(view)).toBe("");
});

test("one's own message already waiting when the group opens shows as queued, and is not announced", async () => {
  messages = [...working(), line("m-2", null, TEXT)];
  const { view } = group();
  await view.findByText(QUEUED);
  expect(view.getByText(TEXT).closest(".opacity-60")).toBeTruthy();
  await settleReactWork();
  // Nothing changed: it waited already.
  expect(announced(view)).toBe("");
});

test("a message is announced once, even when it waits again between two turns", async () => {
  const { view, user, readAgain } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, TEXT);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(announced(view)).toBe(ANNOUNCED));
  const first = said(view);

  // Between two turns no Bot works for a moment, and nothing is marked as waiting.
  messages = messages.map((row) =>
    row.status === "running" ? { ...row, status: "completed" as const } : row,
  );
  await readAgain();
  await waitFor(() => expect(view.queryByText(QUEUED)).toBeNull());
  // Budget Buddy then answers the first message: the person's message waits again, unannounced.
  messages = [
    ...messages,
    line(`m-1:${BUDGET}`, BUDGET, "Checking the budget…", "running"),
  ];
  await readAgain();
  await view.findByText(QUEUED);
  await settleReactWork();
  expect(said(view)).toBe(first);
});

test("an answer to a Bot's question, given while another Bot works, waits for its turn too", async () => {
  questionOpen = true;
  const { view, user } = group();
  await view.findByRole("region", {
    name: "Budget Buddy is waiting on your answer",
  });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, ANSWER);
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));
  expect(groupSends).toEqual([]);
  await view.findByText(QUEUED);
  expect(
    view
      .getAllByText(ANSWER)
      .some((found) => found.closest(".opacity-60") !== null),
  ).toBe(true);
});

test("written offline while a Bot works, a message waits for the network, then for its turn, and goes once", async () => {
  setLocale("fr");
  const { view, user, readAgain } = group();
  await view.findByText(WORKING);
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));

  await user.type(box, TEXT);
  await user.click(view.getByRole("button", { name: "Envoyer le message" }));

  // First the network, in its own words: nothing has left the browser.
  await view.findByText("En attente du réseau");
  expect(view.queryByText("En attente")).toBeNull();
  await settleReactWork();
  expect(groupSends).toEqual([]);
  // Escouade (#779) : by the region that was already in the page, not by the label under the bubble.
  expect(announced(view)).toBe(
    "Votre message est en attente du réseau. Il partira à son retour.",
  );

  // Back online: it goes once, then waits for its turn.
  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  expect(groupSends[0]?.text).toBe(TEXT);
  await view.findByText("En attente");
  expect(view.queryByText("En attente du réseau")).toBeNull();
  expect(view.getAllByText(TEXT)).toHaveLength(1);
  await waitFor(() =>
    expect(announced(view)).toBe(
      "Votre message est en attente. Il sera lu à son tour.",
    ),
  );

  // Once: the network coming back again, or the tab coming back to the front, sends nothing more.
  act(() => network(true));
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await readAgain();
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
  expect(view.getByText("En attente")).toBeTruthy();
});
