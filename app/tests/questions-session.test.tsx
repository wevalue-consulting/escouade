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
import { approvalInboxOptions, approvalsKey } from "@/lib/approvals";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys, currentUserQueryOptions } from "@/lib/auth/queries";
import { watchSession } from "@/lib/auth/session-watch";
import { sharedUseKeys } from "@/lib/plugins/shared-use";
import { settleReactWork } from "./settle-react-work";

const original = globalThis.fetch;
let stop: (() => void) | undefined;
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  stop?.();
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
    client.setQueryData(authKeys.currentUser(), { id: "Alice" });
    client.setQueryData(sharedUseKeys.requests(), [{ id: "shared-Alice" }]);
    stop = watchSession(client, () => {});
    let profile = Promise.withResolvers<Response>();
    const stale = Promise.withResolvers<Response>();
    let delay = false;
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
      if (path === "/api/me") return profile.promise;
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
      if (path === "/api/approvals" && delay) return stale.promise;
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
      // La relecture échoue. Le cookie change dans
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
    // Le POST est terminé, mais /sign attend encore la réponse de /api/me.
    let reading = client.ensureQueryData(currentUserQueryOptions());
    view.rerender(draw("navigation"));
    const dismiss = view.queryByRole("button", { name: /Dismiss/ });
    if (dismiss) fireEvent.click(dismiss);
    await settleReactWork();
    expect(writes).toEqual([]);
    expect(view.queryByRole("button")).toBeNull();
    expect(client.getQueryData(approvalsKey)).toBeUndefined();
    expect(client.getQueryData(sharedUseKeys.requests())).toBeUndefined();

    // Une lecture intermédiaire ne doit pas passer dans la session suivante.
    client.setQueryData(approvalsKey, {
      questions: [question],
      requests: [request],
    });
    if (surface === "tableau") {
      // Une identité illisible ne confirme personne, même si la boîte répond.
      profile.resolve(Response.json({}, { status: 503 }));
      await expect(reading).rejects.toThrow();
      view.rerender(draw("identité inconnue"));
      expect(view.queryByRole("button")).toBeNull();
      profile = Promise.withResolvers<Response>();
      reading = client.ensureQueryData(currentUserQueryOptions());
    }
    delay = true;
    const pending = client.fetchQuery(approvalInboxOptions()).then(
      () => "success",
      () => "cancelled",
    );
    delay = false;
    await act(async () => {
      profile.resolve(Response.json({ user: { id: account } }));
      await reading;
      stale.resolve(
        Response.json({ questions: [question], requests: [request] }),
      );
      expect(await pending).toBe("cancelled");
    });
    expect(client.getQueryData(approvalsKey)).toBeUndefined();
    if (surface === "formulaire") {
      expect(view.queryByRole("button")).toBeNull();
      return;
    }
    // Le tableau déjà remonté reste sur la même page, sans changer de clé.
    await act(async () => {
      await expect(client.fetchQuery(approvalInboxOptions())).rejects.toThrow();
    });
    expect(view.queryByRole("button")).toBeNull();
    unavailable = false;
    await act(async () => {
      await client.fetchQuery(approvalInboxOptions());
    });
    await view.findByText(/Next city/);
    if (surface === "tableau")
      fireEvent.click(view.getByRole("button", { name: "Answer" }));
    const answer = await view.findByRole("textbox");
    expect((answer as HTMLTextAreaElement).value).toBe("");
    await userEvent.type(answer, "Lyon");
    fireEvent.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(writes).toEqual([
        ["Bob", "/api/approvals/questions/q-bob/respond", { response: "Lyon" }],
      ]),
    );
  },
);

test.each(["liste", "tableau"])(
  "#1125 : la question suivante ne reprend ni le texte ni le retour tardif de l'autre (%s)",
  async (surface) => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    });
    const replace = (next: typeof question) =>
      client.setQueryData(approvalsKey, { questions: [next], requests: [] });
    replace(question);
    const writes: unknown[] = [];
    const late = Promise.withResolvers<Response>();
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      if (init?.method === "POST") {
        writes.push([String(input), JSON.parse(String(init.body))]);
        return late.promise;
      }
      return Response.json({ agents: [{ id: "bot", name: "Bot" }] });
    }) as typeof fetch;
    const view = render(
      <QueryClientProvider client={client}>
        {surface === "liste" ? <WaitingForYou /> : <Board />}
      </QueryClientProvider>,
    );
    const open = async () => {
      if (surface === "tableau")
        fireEvent.click(await view.findByRole("button", { name: "Answer" }));
      return (await view.findByRole("textbox")) as HTMLTextAreaElement;
    };
    const field = await open();
    await userEvent.type(field, "Paris");
    const submit = view.getByRole("button", { name: "Send answer" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(writes).toHaveLength(1));
    act(() => {
      replace({ ...question, id: "q2", question: "Who?" });
    });
    await view.findByText(/Who/);
    const second = await open();
    expect(second.value).toBe("");
    await userEvent.type(second, "Ada");
    await act(async () => {
      late.resolve(Response.json({ error: "Trop tard" }, { status: 409 }));
      await late.promise;
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(second.value).toBe("Ada");
    expect(view.queryByText("Trop tard")).toBeNull();
    expect(writes).toEqual([
      ["/api/approvals/questions/q/respond", { response: "Paris" }],
    ]);
  },
);
