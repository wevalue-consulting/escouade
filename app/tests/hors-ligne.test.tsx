// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { ConversationView } from "@/components/channels/conversation-view";
import {
  OfflineNotice,
  waitingForNetwork,
} from "@/components/channels/offline-notice";
import { stoppedReason } from "@/lib/copilot/stopped-turn";
import { setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#527) : hors ligne, l'interface le dit, et un message écrit hors ligne n'est pas
 * présenté comme envoyé.
 *
 * Le réseau est joué comme le navigateur le joue : `navigator.onLine` change, puis `window` reçoit
 * `offline` ou `online`. Le bandeau, la file de la conversation et la phrase d'un tour coupé lisent
 * ces deux-là, et rien d'autre.
 */

/** Nothing here talks to a server: the composer's one request (`/api/capabilities`) is answered. */
const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), {
      status: 404,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  forgetOfflineOutbox();
  network(true);
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Le réseau tombe ou revient, comme le navigateur le dit. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

const OFFLINE =
  "You're offline. Your messages will be sent when you're back online, as long as this page stays open.";

test("the offline notice appears in a polite status region while offline, and goes once back online", async () => {
  const view = render(<OfflineNotice />);
  // The region is there before anything is said in it, so a screen reader hears it when it fills.
  const region = view.getByRole("status");
  expect(region.textContent).toBe("");
  // And it is not hidden while empty: a hidden region is out of the accessibility tree, and would
  // come back into it already filled, which a screen reader may not read.
  expect(region.className).not.toMatch(/hidden/);
  expect(region.hidden).toBe(false);
  expect(region.getAttribute("aria-hidden")).toBeNull();

  act(() => network(false));
  expect(region.textContent).toBe(OFFLINE);
  expect(region.getAttribute("role")).toBe("status");

  act(() => network(true));
  expect(region.textContent).toBe("");
});

test("en français, le bandeau dit hors ligne, et le message en attente ce qu'il attend", () => {
  setLocale("fr");
  try {
    const view = render(<OfflineNotice />);
    act(() => network(false));
    expect(view.getByRole("status").textContent).toBe(
      "Vous êtes hors ligne. Vos messages partiront au retour du réseau, si cette page reste ouverte.",
    );
    expect(waitingForNetwork()).toBe("En attente du réseau");
  } finally {
    setLocale("en");
  }
});

test("a conversation shows the notice above its composer while offline", async () => {
  const view = render(
    <ConversationView messages={[]} onSubmit={() => {}} queueWhileBusy />,
  );
  expect(view.queryByText(OFFLINE)).toBeNull();
  act(() => network(false));
  const notice = await view.findByText(OFFLINE);
  const column = view.container.querySelector("[data-slot=composer-column]");
  expect(column?.contains(notice)).toBe(true);
  act(() => network(true));
  await waitFor(() => expect(view.queryByText(OFFLINE)).toBeNull());
});

test("a message sent offline waits for the network instead of looking sent, and goes once when it is back", async () => {
  const sent: ComposerDraft[] = [];
  const view = render(
    <ConversationView
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      queueWhileBusy
    />,
  );
  act(() => network(false));

  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Summarise my inbox");
  await user.click(view.getByRole("button", { name: "Send message" }));

  // Not sent: held, still on screen, and saying what it waits for.
  await view.findByText("Waiting for the network");
  expect(view.getByText("Summarise my inbox")).toBeTruthy();
  expect(sent).toEqual([]);
  // Still taken back like any message that has not gone.
  expect(
    view.getByRole("button", {
      name: "Remove queued message: Summarise my inbox",
    }),
  ).toBeTruthy();

  act(() => network(true));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.text).toBe("Summarise my inbox");
  await waitFor(() =>
    expect(view.queryByText("Waiting for the network")).toBeNull(),
  );
  // Once: the queue is empty, and nothing sends it again.
  await settleReactWork();
  expect(sent).toHaveLength(1);
});

test("a message queued during a turn that ends offline waits for the network, then goes once", async () => {
  const sent: ComposerDraft[] = [];
  const conversation = (pending: boolean) => (
    <ConversationView
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      pending={pending}
      queueWhileBusy
    />
  );
  // Typed while the Bot has the turn: it waits in the queue, as it always did.
  const view = render(conversation(true));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Then draft the reply");
  // While a turn runs the composer's button stops the Bot: the form is sent instead, as Enter does.
  fireEvent.submit(view.container.querySelector("form") as HTMLFormElement);
  await view.findByRole("button", {
    name: "Remove queued message: Then draft the reply",
  });

  // The network drops, then the turn ends: the queue does not drain into a send that cannot go.
  act(() => network(false));
  view.rerender(conversation(false));
  await settleReactWork();
  expect(sent).toHaveLength(0);
  expect(view.getByText("Waiting for the network")).toBeTruthy();

  // Back online: it goes, once.
  act(() => network(true));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.text).toBe("Then draft the reply");
  await settleReactWork();
  expect(sent).toHaveLength(1);
});

test("online, a message is sent at once, as before", async () => {
  const sent: ComposerDraft[] = [];
  const view = render(
    <ConversationView
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      queueWhileBusy
    />,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Summarise my inbox");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(view.queryByText("Waiting for the network")).toBeNull();
});

test("a turn cut off by the network says so in words, offline and online (#1625)", () => {
  // What the browsers say when a request cannot get through, or when a stream is cut part way:
  // Chrome and Edge, Firefox, Safari.
  const failures = [
    new TypeError("Failed to fetch"),
    new TypeError("NetworkError when attempting to fetch resource."),
    new TypeError("Load failed"),
    new TypeError("network error"),
    new TypeError("Error in input stream"),
    new TypeError("The network connection was lost."),
  ];
  network(false);
  for (const failure of failures)
    expect(stoppedReason(failure)).toBe(
      "You're offline, so the answer couldn't reach you. Try again once you're back online.",
    );
  // Online, the server could not be reached, or the link to it broke on the way: never the browser's words.
  network(true);
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const failure of failures)
      expect(stoppedReason(failure)).toBe(
        `${PRODUCT} couldn't reach its server, so the answer couldn't reach you. Check your connection, then try again.`,
      );
  } finally {
    console.warn = warn;
  }
  // Anything else is still passed on in its own words.
  expect(stoppedReason(new TypeError("Something else broke"))).toBe(
    "Something else broke",
  );
});
