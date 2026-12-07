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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  NOTIFY_PROMPT_AFTER_MS,
  NOTIFY_PROMPT_KEY,
  NotifyPrompt,
  NotifyPromptWhenUseful,
} from "@/components/notifications/notify-prompt";
import type { ApprovalInboxData } from "@/lib/approvals";
import { refreshNotificationPermission } from "@/lib/notifications/permission";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : l'offre d'activer les notifications paraît au moment où elle sert, et non plus
 * dès le premier message de chaque conversation. Un tour qui dure, ou un collègue IA qui attend la
 * personne dans cette conversation (une question, une validation). Une fois parue, elle reste
 * jusqu'à la réponse ; une fois répondue, elle ne revient pas dans ce navigateur.
 */

const originalFetch = globalThis.fetch;
const originalNotification = (globalThis as { Notification?: unknown })
  .Notification;

let inbox: ApprovalInboxData;
let inboxReads: number;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010/" });
});
beforeEach(() => {
  window.localStorage.clear();
  inboxReads = 0;
  inbox = {
    enabled: true,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/approvals")) {
        inboxReads += 1;
        return Response.json(inbox);
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  (globalThis as { Notification?: unknown }).Notification = {
    permission: "default",
    requestPermission: async () => "default",
  };
  refreshNotificationPermission();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  (globalThis as { Notification?: unknown }).Notification =
    originalNotification;
  refreshNotificationPermission();
  GlobalRegistrator.unregister();
});

const OFFER = "Get notified when your Bot finishes or needs your approval.";
const offer = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-notify-prompt]");
const pause = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** A pending action in the approval inbox, in the conversation `threadId`. */
function pendingIn(threadId: string): ApprovalInboxData["requests"][number] {
  return {
    id: `r-${threadId}`,
    status: "pending",
    createdAt: new Date().toISOString(),
    action: {
      botId: "expenses",
      toolRef: "gmail.send",
      effect: "send",
      scope: "external",
      threadId,
      args: {},
      target: null,
    },
  };
}

test("an offer is made after twenty seconds of a turn, not before", () => {
  expect(NOTIFY_PROMPT_AFTER_MS).toBe(20_000);
});

test("a turn shorter than the delay makes no offer", async () => {
  const view = render(
    <NotifyPromptWhenUseful after={80} busy threadId="t-1" />,
  );
  await pause(20);
  view.rerender(
    <NotifyPromptWhenUseful after={80} busy={false} threadId="t-1" />,
  );
  await pause(120);

  expect(offer(view)).toBeNull();
});

test("a turn that runs past the delay makes the offer, and it stays when the turn ends", async () => {
  const view = render(
    <NotifyPromptWhenUseful after={30} busy threadId="t-1" />,
  );
  expect(offer(view)).toBeNull();

  await waitFor(() => expect(offer(view)).not.toBeNull());
  expect(view.getByText(OFFER)).toBeTruthy();

  view.rerender(
    <NotifyPromptWhenUseful after={30} busy={false} threadId="t-1" />,
  );
  expect(offer(view)).not.toBeNull();
});

test("a question waiting above the composer makes the offer at once", () => {
  const view = render(
    <NotifyPromptWhenUseful busy={false} threadId="t-1" waiting />,
  );

  expect(offer(view)).not.toBeNull();
});

test("an action waiting on a validation in this conversation makes the offer", async () => {
  inbox.requests = [pendingIn("t-1")];
  const view = render(<NotifyPromptWhenUseful busy={false} threadId="t-1" />);

  await waitFor(() => expect(offer(view)).not.toBeNull());
});

test("a question asked in this conversation, read from the inbox, makes the offer", async () => {
  inbox.questions = [
    {
      id: "q-1",
      botId: "expenses",
      threadId: "t-1",
      question: "Which account?",
      createdAt: new Date().toISOString(),
    },
  ];
  const view = render(<NotifyPromptWhenUseful busy={false} threadId="t-1" />);

  await waitFor(() => expect(offer(view)).not.toBeNull());
});

test("a validation waiting in another conversation makes no offer here", async () => {
  inbox.requests = [
    pendingIn("t-2"),
    { ...pendingIn("t-1"), status: "approved" },
  ];
  const view = render(<NotifyPromptWhenUseful busy={false} threadId="t-1" />);

  await waitFor(() => expect(inboxReads).toBeGreaterThan(0));
  await act(settleReactWork);
  expect(offer(view)).toBeNull();
});

test("once answered in this browser it never comes back, and the inbox is not read for it", async () => {
  window.localStorage.setItem(NOTIFY_PROMPT_KEY, "2026-12-07T10:00:00.000Z");
  inbox.requests = [pendingIn("t-1")];
  const view = render(
    <NotifyPromptWhenUseful after={10} busy threadId="t-1" waiting />,
  );
  await pause(40);

  expect(offer(view)).toBeNull();
  expect(inboxReads).toBe(0);
});

/*
 * Sur un téléphone, la carte prenait environ 15 % de l'écran. Elle mesure sa propre largeur
 * (`@container`) : étroite, une rangée sans icône, une phrase courte et « Activer ». happy-dom ne
 * calcule aucune mise en page, donc ce test fixe les classes ; le nom du bouton reste entier.
 */
test("the offer is its own size container, compact when narrow, and its button keeps its whole name", () => {
  const view = render(<NotifyPrompt />);
  const card = offer(view) as HTMLElement;

  expect(card.className.split(/\s+/)).toContain("@container");
  expect(card.className.split(/\s+/)).toContain("flex-nowrap");
  const icon = card.querySelector('[data-slot="item-media"]');
  expect(icon?.className.split(/\s+/)).toEqual(
    expect.arrayContaining(["hidden", "@md:flex"]),
  );
  expect(view.getByText("Get notified when your Bot finishes?").className).toBe(
    "@md:hidden",
  );
  expect(view.getByText(OFFER).className).toBe("hidden @md:inline");
  // The short label is where the accessible name starts (WCAG 2.5.3).
  const enable = view.getByRole("button", { name: "Enable notifications" });
  expect(enable.textContent).toContain("Enable");
});
