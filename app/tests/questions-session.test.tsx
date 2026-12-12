// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QuestionNotice } from "@/components/approvals/question-notice";
import { useWaitingByBot, WaitingForYou } from "@/components/approvals/waiting";
import { approvalInboxOptions } from "@/lib/approvals";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { settleReactWork } from "./settle-react-work";

const original = globalThis.fetch;
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = original;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const question = {
  id: "q",
  botId: "bot",
  threadId: "thread",
  createdAt: "2026-10-09T10:00:00Z",
  question: "Where?",
  parts: [{ header: "City", question: "Where?", options: ["Rome"] }],
};
const request = {
  id: "d",
  status: "pending",
  createdAt: question.createdAt,
  action: {
    botId: "bot",
    toolRef: "computer_click",
    effect: "write",
    scope: "shop.example",
    threadId: "thread",
    args: { element: "Pay now" },
    target: {},
  },
};

function Board() {
  return useWaitingByBot(undefined).byBot.get("bot")?.rows;
}

test.each(["liste", "tableau", "formulaire"])(
  "après les en-têtes de déconnexion et une relecture en échec, aucune réponse, décision ni abandon de l'ancien écran (%s)",
  async (surface) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const body = Promise.withResolvers<unknown>();
    const accepted = Promise.withResolvers<void>();
    let account = "Alice";
    let unavailable = false;
    const writes: unknown[] = [];
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const path = String(input);
      if (path === "/api/auth/sign-out") {
        const response = Response.json({});
        response.json = () => {
          accepted.resolve();
          return body.promise;
        };
        return response;
      }
      if (init?.method && init.method !== "GET") {
        writes.push([
          account,
          path,
          init.body && JSON.parse(String(init.body)),
        ]);
        return Response.json({});
      }
      if (path === "/api/approvals")
        return unavailable
          ? Response.json({}, { status: 503 })
          : Response.json({
              requests: [request],
              questions: [
                account === "Alice"
                  ? question
                  : { ...question, id: "q-bob", question: "Next city?" },
              ],
            });
      return Response.json({ agents: [{ id: "bot", name: "Bot" }] });
    }) as typeof fetch;
    const draw = (key = "courant") => (
      <QueryClientProvider client={client} key={key}>
        {surface === "liste" ? (
          <WaitingForYou />
        ) : surface === "tableau" ? (
          <Board />
        ) : (
          <QuestionNotice
            question={question}
            botName="Bot"
            avatarSeed="bot"
            onAnswered={async (text) => {
              writes.push([account, text]);
            }}
          />
        )}
      </QueryClientProvider>
    );
    const view = render(draw());
    const actions =
      surface === "tableau"
        ? ["Dismiss Where?", "Allow"]
        : surface === "liste"
          ? ["Allow once"]
          : ["Dismiss question"];
    const buttons = await Promise.all(
      actions.map((name) => view.findByRole("button", { name })),
    );
    if (surface === "tableau")
      fireEvent.click(view.getByRole("button", { name: "Answer" }));
    const input = await view.findByRole("textbox");
    await userEvent.type(input, "Paris");
    const send = view.getByRole("button", { name: "Send answer" });
    expect(send.hasAttribute("disabled")).toBe(false);
    const closing = new MutationObserver(
      client,
      signOutMutationOptions(client),
    ).mutate();
    try {
      await act(async () => {
        await accepted.promise;
      });
      expect(input.isConnected).toBe(false);
      // La boîte conserve ses données après le 503. Le cookie change dans
      // l'autre onglet, avant toute nouvelle lecture du compte dans celui-ci.
      unavailable = true;
      await act(async () => {
        await expect(
          client.fetchQuery(approvalInboxOptions()),
        ).rejects.toThrow();
      });
      await settleReactWork();
      view.rerender(draw());
      account = "Bob";
      fireEvent.click(send);
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      for (const button of buttons) fireEvent.click(button);
      await settleReactWork();
      expect(writes).toEqual([]);
      for (const button of buttons) expect(button.isConnected).toBe(false);
      // Même en rouvrant un volet pendant le départ, les données en cache
      // ne doivent pas recréer une commande de réponse ou de validation.
      view.rerender(draw("rouvert"));
      expect(view.queryByRole("button")).toBeNull();
      expect(view.queryByRole("textbox")).toBeNull();
    } finally {
      body.resolve({});
      await closing;
    }
    view.unmount();
    unavailable = false;
    if (surface !== "liste") return;
    const next = render(draw());
    await next.findByText(/Next city/);
    const answer = next.getByRole("textbox");
    expect((answer as HTMLTextAreaElement).value).toBe("");
    await userEvent.type(answer, "Lyon");
    fireEvent.click(next.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(writes).toEqual([
        ["Bob", "/api/approvals/questions/q-bob/respond", { response: "Lyon" }],
      ]),
    );
  },
);
