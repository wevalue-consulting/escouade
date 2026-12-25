// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { answersToCopy, COPIED_MS } from "@/components/channels/answer-actions";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import type { TranscriptItem } from "@/components/channels/tool-activity";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#529) : sous chaque réponse terminée, « Copier » ; sous la dernière, « Réessayer ».
 *
 * Le fil est rendu seul, comme dans `transcript-skill-badge.test.tsx`. Le chemin réel de la relance,
 * du bouton jusqu'au run, est joué dans `reessayer-panne-modele.test.tsx`.
 */

let copied: string[] = [];
let clipboardFails = false;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  copied = [];
  clipboardFails = false;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The page's clipboard, as `navigator.clipboard` would hand it over. */
function clipboard() {
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (clipboardFails) throw new DOMException("Denied", "NotAllowedError");
        copied.push(text);
      },
    },
  });
}

function user(id: string, text: string): Message {
  return { id, role: "user", content: text };
}

function bot(id: string, text: string): Message {
  return { id, role: "assistant", content: text };
}

const THREAD: Message[] = [
  user("u1", "Summarise the meeting"),
  bot("a1", "**Three** decisions were taken."),
  user("u2", "Draft the email"),
  bot("a2", "Here is the draft:\n\n- one\n- two"),
];

function groups(view: ReturnType<typeof render>) {
  return view.queryAllByRole("group", { name: "Answer actions" });
}

test("an answer is the Bot's words between two requests, and copies as one Markdown text", () => {
  const items: TranscriptItem[] = [
    { kind: "text", id: "u1", role: "user", text: "Find the report" },
    { kind: "text", id: "a1", role: "assistant", text: "Searching." },
    {
      kind: "tool",
      id: "t1",
      toolCall: {
        id: "t1",
        type: "function",
        function: { name: "search", arguments: "{}" },
      },
      result: "[]",
    },
    { kind: "text", id: "a2", role: "assistant", text: "Found it: **Q3**." },
    { kind: "text", id: "u2", role: "user", text: "Thanks" },
    { kind: "text", id: "a3", role: "assistant", text: "You're welcome." },
  ];
  expect([...answersToCopy(items)]).toEqual([
    ["a2", "Searching.\n\nFound it: **Q3**."],
    ["a3", "You're welcome."],
  ]);
});

test("another Bot's answer, asked for by this one, is an answer of its own", () => {
  const asked = answerMessageId("ana", "call-1");
  const items: TranscriptItem[] = [
    { kind: "text", id: "u1", role: "user", text: "Ask Ana" },
    { kind: "text", id: "a1", role: "assistant", text: "Asking Ana." },
    { kind: "text", id: asked, role: "assistant", text: "Ana here." },
    { kind: "text", id: "a2", role: "assistant", text: "Ana says yes." },
  ];
  expect([...answersToCopy(items)]).toEqual([
    ["a1", "Asking Ana."],
    [asked, "Ana here."],
    ["a2", "Ana says yes."],
  ]);
});

test("every finished answer can be copied, as the Markdown it was written in, and says so", async () => {
  const view = render(<ChatTranscript messages={THREAD} restoring={false} />);
  // user-event puts its own clipboard on the page when set up: ours goes on after it.
  const person = userEvent.setup({ document: view.container.ownerDocument });
  clipboard();
  expect(groups(view)).toHaveLength(2);
  // A person's message has none.
  const first = groups(view)[0];
  if (!first) throw new Error("No actions under the first answer");
  const copy = within(first).getByRole("button", { name: "Copy" });
  const status = within(first).getByRole("status");
  // The status region is there before the click, empty, so a screen reader reads what lands in it.
  expect(status.textContent).toBe("");

  await person.click(copy);
  expect(copied).toEqual(["**Three** decisions were taken."]);
  await waitFor(() => expect(status.textContent).toBe("Copied"));
  // The button keeps its name and stays usable: never disabled, it would hold focus doing nothing.
  expect(copy.hasAttribute("disabled")).toBe(false);
  expect(first.getAttribute("data-said")).toBe("copied");

  // Copied again straight away: the region changes, so it is read again.
  await person.click(copy);
  await waitFor(() => expect(status.textContent).toBe("Copied "));
  expect(copied).toHaveLength(2);

  // And then it goes, and the actions go back to waiting for a pointer.
  await waitFor(() => expect(status.textContent).toBe(""), {
    timeout: COPIED_MS + 1000,
  });
  expect(first.hasAttribute("data-said")).toBe(false);
});

test("a copy the browser refuses says so, rather than pretending", async () => {
  clipboard();
  clipboardFails = true;
  const view = render(<ChatTranscript messages={THREAD} restoring={false} />);
  const last = groups(view).at(-1);
  if (!last) throw new Error("No actions under the last answer");
  act(() => within(last).getByRole("button", { name: "Copy" }).click());
  await waitFor(() =>
    expect(within(last).getByRole("status").textContent).toBe("Copy failed"),
  );
  expect(copied).toEqual([]);
});

test("Retry sits under the last answer only, and asks again from the keyboard", async () => {
  const retried: number[] = [];
  const view = render(
    <ChatTranscript
      messages={THREAD}
      onRetry={() => retried.push(1)}
      restoring={false}
    />,
  );
  const [first, last] = groups(view);
  if (!first || !last) throw new Error("Two answers, two sets of actions");
  expect(within(first).queryByRole("button", { name: "Retry" })).toBeNull();
  const retry = within(last).getByRole("button", { name: "Retry" });

  // Focused, then pressed with Enter: a real button, which the keyboard can use.
  const person = userEvent.setup({ document: view.container.ownerDocument });
  retry.focus();
  await person.keyboard("{Enter}");
  expect(retried).toEqual([1]);
});

test("a turn stopped before its first word offers no Retry under the answer before it", () => {
  // The person pressed Stop before the Bot wrote anything: no failure, and the last answer answers
  // the request before. Retry there would run the last request again, under the wrong answer.
  const view = render(
    <ChatTranscript
      messages={[...THREAD, user("u3", "And the minutes?")]}
      onRetry={() => {}}
      restoring={false}
    />,
  );
  expect(groups(view)).toHaveLength(2);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("a failed turn keeps Retry under its reason, and only there", () => {
  // A part of an answer came before the failure: it is the last answer, and still has no Retry.
  const view = render(
    <ChatTranscript
      messages={[
        ...THREAD,
        user("u3", "And the minutes?"),
        bot("a3", "Here is the no"),
      ]}
      onRetry={() => {}}
      restoring={false}
      stopped="Your model provider is having problems right now."
    />,
  );
  expect(view.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  for (const group of groups(view))
    expect(within(group).queryByRole("button", { name: "Retry" })).toBeNull();
});

test("an answer still being written has no actions yet", () => {
  const view = render(
    <ChatTranscript
      busy
      messages={THREAD}
      onRetry={() => {}}
      restoring={false}
    />,
  );
  // The earlier answer is finished; the last one is the turn in flight.
  expect(groups(view)).toHaveLength(1);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("the last answer's actions stay in view; older ones wait for a pointer or the keyboard, except on touch", () => {
  const view = render(<ChatTranscript messages={THREAD} restoring={false} />);
  const [first, last] = groups(view);
  if (!first || !last) throw new Error("Two answers, two sets of actions");
  // Hidden only where something hovers, and shown on hover of the answer, on focus, and while
  // "Copied" is up. On a touch screen (`hover: none`) the media query does not apply: always shown.
  for (const rule of [
    "[@media(hover:hover)]:opacity-0",
    "[@media(hover:hover)]:group-hover/answer:opacity-100",
    "focus-within:opacity-100",
    "data-[said]:opacity-100",
  ])
    expect(first.className).toContain(rule);
  expect(last.className).not.toContain("opacity-0 ");
  expect(last.className).not.toContain("[@media(hover:hover)]:opacity-0");
  // The answer is the hover target, and the fade is opt-in to motion.
  expect(first.closest(".group\\/answer")).not.toBeNull();
  expect(first.className).toContain("motion-safe:transition-opacity");
});

test("#2220 · a finished answer whose total does not add up says so, outside what Copy takes; one still being written does not", async () => {
  const faux =
    "| Item | Amount |\n|---|---|\n| A | 1 200 € |\n| B | 3 400 € |\n\nTotal: 5 600 €.";
  const messages = [user("u1", "Add these up"), bot("a1", faux)];
  const encours = render(
    <ChatTranscript busy messages={messages} restoring={false} />,
  );
  expect(encours.queryByText(/Check this total/)).toBeNull();
  encours.unmount();

  const view = render(<ChatTranscript messages={messages} restoring={false} />);
  expect(view.getByText(/Check this total/).textContent).toContain(
    "the answer says 5 600 €, but the rows of the “Amount” column add up to 4,600",
  );
  const person = userEvent.setup({ document: view.container.ownerDocument });
  clipboard();
  const [actions] = groups(view);
  if (!actions) throw new Error("No actions under the answer");
  await person.click(within(actions).getByRole("button", { name: "Copy" }));
  expect(copied).toEqual([faux]);
});
