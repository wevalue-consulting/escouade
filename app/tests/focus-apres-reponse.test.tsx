// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1917) : où va le focus quand la réponse à une carte de validation la retire du fil. Tab et le
 * repli de la carte se jugent dans un vrai navigateur : `focus-apres-reponse-navigateur.test.tsx`.
 */

const realFetch = globalThis.fetch;
let requests: { id: string }[] = [];
let decisions: string[] = [];
/** Le serveur garde la réponse tant que le test ne l'a pas rendue. */
let hold: Promise<void> | undefined;

const request = (id: string, createdAt: string) => ({
  id,
  status: "pending",
  createdAt,
  action: {
    botId: "general",
    toolRef: "arcade-Slack/PostMessage",
    effect: "write",
    scope: "arcade-Slack",
    threadId: "fil",
    toolCallId: id,
    args: {},
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: "Sending something to other people asks you first.",
    },
  },
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const decided = /^\/api\/approvals\/(\w+)\/decision$/.exec(path)?.[1];
      if (decided) {
        await hold;
        decisions.push(`${decided} ${JSON.parse(String(init?.body)).decision}`);
        requests = requests.filter(({ id }) => id !== decided);
        return Response.json({});
      }
      if (path === "/api/approvals")
        return Response.json({
          enabled: true,
          requests,
          rules: [],
          teamRules: [],
          questions: [],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: realFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  decisions = [];
  hold = undefined;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = realFetch;
  GlobalRegistrator.unregister();
});

const call = (id: string): Message => ({
  id: `message-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: { name: "mcp__arcade-Slack__PostMessage", arguments: "{}" },
    },
  ],
});

/** Un fil où deux cartes attendent, et un champ hors du fil. */
async function thread() {
  requests = [
    request("first", "2026-12-24T10:00:00Z"),
    request("second", "2026-12-24T10:01:00Z"),
  ];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript
          busy={false}
          messages={[
            { id: "u", role: "user", content: "Tell both teams." },
            call("first"),
            { id: "between", role: "assistant", content: "One more." },
            call("second"),
          ]}
          restoring={false}
          threadId="fil"
        />
        <input aria-label="Elsewhere" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  const cards = () =>
    view.queryAllByRole("region", { name: "Waiting for your approval" });
  await waitFor(() => expect(cards()).toHaveLength(2));
  const [first] = cards();
  const row = first?.closest<HTMLElement>(
    '[data-slot="message-scroller-item"]',
  );
  const deny = first?.querySelector<HTMLInputElement>(
    'input[aria-label="Deny"]',
  );
  if (!row || !deny) throw new Error("pas de carte dans une ligne du fil");
  const answer = () => {
    deny.focus();
    fireEvent.keyDown(deny, { key: "2", code: "Digit2" });
    fireEvent.keyUp(deny, { key: "2", code: "Digit2" });
    fireEvent.keyDown(deny, { key: "Enter", code: "Enter" });
    fireEvent.keyUp(deny, { key: "Enter", code: "Enter" });
  };
  return { view, cards, row, answer };
}

/**
 * La première réponse est enregistrée et la boîte relue. Pas « la carte a disparu » : happy-dom ne finit
 * pas l'animation de son repli.
 */
async function answered() {
  await waitFor(() => expect(decisions).toEqual(["first deny"]));
  await settleReactWork();
}

/** L'élément qui a le focus, par identité : happy-dom écrit tout son document dans un échec. */
const focused = (element: Element | null) => document.activeElement === element;

test("le focus va à la ligne du fil, focalisable le temps de l'avoir", async () => {
  const { view, row, answer } = await thread();
  answer();
  await answered();
  expect(focused(row)).toBe(true);
  expect(row.getAttribute("tabindex")).toBe("-1");
  view.getByLabelText("Elsewhere").focus();
  expect(row.hasAttribute("tabindex")).toBe(false);
});

test("une touche encore tenue ne répond pas à la carte suivante ; un chiffre y choisit", async () => {
  const { cards, row, answer } = await thread();
  answer();
  await answered();
  for (const key of ["Enter", "2"]) {
    const code = key === "2" ? "Digit2" : key;
    fireEvent.keyDown(row, { key, code, repeat: true });
    fireEvent.keyUp(row, { key, code });
  }
  // Entrée, sans choix fait sur la carte suivante, n'envoie rien.
  fireEvent.keyDown(row, { key: "Enter", code: "Enter" });
  await settleReactWork();
  expect(decisions).toEqual(["first deny"]);
  const second = within(cards().at(-1) as HTMLElement);
  expect(second.queryByRole("radio", { checked: true })).toBeNull();

  fireEvent.keyDown(row, { key: "2", code: "Digit2" });
  const chosen = second.getByRole("radio", { name: "Deny", checked: true });
  expect(focused(chosen)).toBe(true);
  expect(decisions).toEqual(["first deny"]);
});

test("un focus parti ailleurs pendant l'envoi y reste", async () => {
  const { view, answer } = await thread();
  let release = () => {};
  hold = new Promise((done) => {
    release = done;
  });
  answer();
  const elsewhere = view.getByLabelText("Elsewhere");
  elsewhere.focus();
  release();
  await answered();
  expect(focused(elsewhere)).toBe(true);
});
