// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#84, spec 03 §4) : la bulle de la première carte de validation. Elle explique les choix
 * affichés sur cette carte, et seulement eux, dans les phrases de la carte : quatre sur une carte
 * ordinaire, deux sur une carte fermée ou « à faire soi-même ». Elle rappelle que refuser est sans
 * conséquence, ne bloque pas la carte, est reliée à ses choix pour un lecteur d'écran, se ferme par
 * Échap ou par son bouton et rend alors le focus à la carte. Fermée ou la carte répondue,
 * `approvalCardExplained` passe à vrai et elle ne revient plus.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

type Kind = "ordinary" | "closed" | "hand_off";

/** A pending request as `GET /api/approvals` returns it, of each kind of card. */
const request = (id: string, kind: Kind) => ({
  id,
  status: "pending",
  createdAt: "2026-12-04T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "workspace",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args: { path: "notes.md" },
    target: null,
    policy:
      kind === "closed"
        ? {
            behaviour: "ask",
            source: "safety",
            kind: "sending",
            closed: true,
            reason: "Chaque envoi vous est soumis.",
          }
        : kind === "hand_off"
          ? {
              behaviour: "hand_off",
              source: "personal_rule",
              reason: "A rule leaves this to you.",
            }
          : {
              behaviour: "ask",
              source: "personal_rule",
              reason: "A rule asks before this kind of action.",
            },
  },
});

function serving(kinds: Kind[], explained = false) {
  const state = {
    explained,
    patches: [] as unknown[],
    decisions: [] as string[],
    pending: new Set(kinds.map((_, at) => `r${at}`)),
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/api/me")
      return Response.json({
        user: {
          id: "me",
          email: "maya@example.com",
          name: "Maya",
          role: "user",
          onboarding: { completedAt: "2026-12-01T00:00:00Z", step: 4 },
        },
      });
    if (path === "/api/settings/preferences") {
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        state.patches.push(body);
        if (body.approvalCardExplained === true) state.explained = true;
      }
      return Response.json({
        preferences: {
          ...DEFAULT_USER_PREFERENCES,
          approvalCardExplained: state.explained,
        },
      });
    }
    if (path === "/api/approvals")
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: kinds.flatMap((kind, at) =>
          state.pending.has(`r${at}`) ? [request(`r${at}`, kind)] : [],
        ),
      });
    const decided = path.match(/^\/api\/approvals\/([^/]+)\/decision$/);
    if (decided && method === "POST") {
      // Recorded, and left pending: the card stays on screen, answered, so what is checked is the
      // bubble leaving it, not the card folding away.
      state.decisions.push(decided[1] ?? "");
      return Response.json({ ok: true });
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return state;
}

function draw(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    ),
  };
}

const bubbleOf = (view: ReturnType<typeof draw>) =>
  view.findByRole("note", { name: "How to answer this request" });
/** What the bubble explains, one line per choice. */
const explained = (bubble: HTMLElement) =>
  within(bubble)
    .getAllByRole("listitem")
    .map((item) => item.textContent);

test.each([
  [
    "ordinary",
    [
      "Allow once: The Bot does it this time. You're asked again next time.",
      "Allow for this conversation: The Bot does it now, and again in this conversation without asking.",
      "Always allow here: The Bot does it now, and here without asking from now on.",
      "Deny: The Bot doesn't do it, and is told you said no.",
    ],
    "Deny",
  ],
  [
    "closed",
    [
      "Allow once: The Bot does it this time. You're asked again next time.",
      "Deny: The Bot doesn't do it, and is told you said no.",
    ],
    "Deny",
  ],
  [
    "hand_off",
    [
      "I did it myself: You've done it, so the Bot carries on from there.",
      "Don't do it: The Bot doesn't do it, and is told you said no.",
    ],
    "Don't do it",
  ],
] as const)(
  "on a first %s card, the bubble explains exactly the choices the card shows",
  async (kind, lines, deny) => {
    serving([kind]);
    const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
    const bubble = await bubbleOf(view);

    expect(explained(bubble)).toEqual([...lines]);
    // The choices the card shows, in the same order and the same words.
    expect(
      view
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(lines.map((line) => line.slice(0, line.indexOf(":"))));
    expect(bubble.textContent).toContain(`"${deny}" has no consequence`);
    // Read with the card's choices.
    expect(view.getByRole("group").getAttribute("aria-describedby")).toBe(
      bubble.id,
    );
  },
);

test("the bubble does not block the card: answering without closing it marks it seen", async () => {
  const state = serving(["ordinary"]);
  const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await bubbleOf(view);

  fireEvent.click(view.getByRole("button", { name: "Allow once" }));

  await waitFor(() => expect(state.decisions).toEqual(["r0"]));
  await waitFor(() =>
    expect(state.patches).toEqual([{ approvalCardExplained: true }]),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("note", { name: "How to answer this request" }),
    ).toBeNull(),
  );
});

test("Escape closes the bubble, gives focus back to the card, and it is seen", async () => {
  const state = serving(["closed"]);
  const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await bubbleOf(view);
  const close = view.getByRole("button", { name: "Close the explanation" });
  close.focus();

  fireEvent.keyDown(close, { key: "Escape" });

  await waitFor(() =>
    expect(
      view.queryByRole("note", { name: "How to answer this request" }),
    ).toBeNull(),
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Allow once");
  await waitFor(() =>
    expect(state.patches).toEqual([{ approvalCardExplained: true }]),
  );
  // The card is still there, waiting for an answer.
  expect(state.decisions).toEqual([]);
  expect(view.getByRole("button", { name: "Allow once" })).toBeTruthy();
});

test("its button closes it too", async () => {
  const state = serving(["hand_off"]);
  const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await bubbleOf(view);

  fireEvent.click(view.getByRole("button", { name: "Close the explanation" }));

  await waitFor(() =>
    expect(state.patches).toEqual([{ approvalCardExplained: true }]),
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    "I did it myself",
  );
});

test("once seen, no card shows it again", async () => {
  serving(["ordinary"], true);
  const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await view.findByRole("region", { name: "Waiting for your approval" });
  await settleReactWork();
  expect(
    view.queryByRole("note", { name: "How to answer this request" }),
  ).toBeNull();
});

test("two cards waiting at once: only one shows the bubble", async () => {
  serving(["ordinary", "closed"]);
  const view = draw(
    <>
      <InlineApproval toolCallId="r0-call" fallback={null} />
      <InlineApproval toolCallId="r1-call" fallback={null} />
    </>,
  );
  await bubbleOf(view);
  await settleReactWork();
  expect(
    view.getAllByRole("note", { name: "How to answer this request" }),
  ).toHaveLength(1);
});

test("a bubble shown and lost to a reload, without an answer, shows again", async () => {
  const state = serving(["ordinary"]);
  const first = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await bubbleOf(first);
  first.unmount();
  expect(state.patches).toEqual([]);

  const again = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  expect(await bubbleOf(again)).toBeTruthy();
});

test("la décision suspendue sur la carte ne part pas au retour du réseau après déconnexion", async () => {
  const state = serving(["ordinary"]);
  const view = draw(<InlineApproval toolCallId="r0-call" fallback={null} />);
  await bubbleOf(view);
  try {
    act(() => onlineManager.setOnline(false));
    fireEvent.click(view.getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(view.client.isMutating()).toBe(1));
    forgetOfflineOutbox();
    view.rerender(
      <QueryClientProvider client={view.client}>
        <InlineApproval toolCallId="r0-call" fallback={null} />
      </QueryClientProvider>,
    );
    await act(async () => {
      onlineManager.setOnline(true);
      await view.client.resumePausedMutations();
    });
    expect(state.decisions).toEqual([]);
    expect(state.patches).toEqual([]);
    expect(view.getByRole("button", { name: "Allow once" })).toBeTruthy();
  } finally {
    onlineManager.setOnline(true);
  }
});
