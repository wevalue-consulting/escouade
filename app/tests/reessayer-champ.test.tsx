// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  type RenderResult,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { AgentProfile } from "@/lib/agents/queries";
import { attachmentUrl } from "@/lib/channels/attachments";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import type { ModelCatalogue } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1626) : après un tour échoué, l'échec remet les mots de la demande dans le champ, et
 * « Réessayer » relance cette même demande, restée dans le fil. Le champ qui contient encore ces
 * mots tels quels est vidé par la relance : sinon Envoyer fait partir la demande une seconde fois.
 * Des mots changés depuis restent, et rien n'est vidé tant que la personne n'a pas réessayé.
 *
 * Le runtime est joué à la frontière HTTP, comme dans `reessayer-panne-modele.test.tsx` : tout ce
 * qui est au-dessus est réel, le fournisseur CopilotKit, `ChannelChat`, la vue, le fil et le champ.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "retry-box-channel",
  name: "Retry box",
  agentIds: ["retry-box-bot"],
  threadId: "retry-box-thread",
  active: true,
  lastMessageAt: "2026-12-15T00:00:00.000Z",
};
const PROVIDER_DOWN =
  "Your model provider is having problems right now. Wait a few minutes, then try again.";
const ANSWER = "Voici la note pour le comité.";

/** What each `/run` does, in order: the network drops, the provider fails, or the Bot answers. */
type RunPlan = "offline" | "fails" | "answers";

let originalFetch: typeof fetch;
let plans: RunPlan[] = [];
/** What each `/run` received, in order, the dropped ones included. */
let runs: RunAgentInput[] = [];
/** The thread the server has stored, or null when it cannot be read. */
let stored: unknown[] | null = [];
/** Every `DELETE` the screen sent, by path. */
let deletes: string[] = [];
/** Held until the test lets the model's save answer, so a send waits on it. */
let modelSaved: Promise<void> = Promise.resolve();

/** A Bot on the deployment's models, so the conversation offers a model picker. */
const bot: AgentProfile = {
  avatarSeed: "seed",
  builtIn: true,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  name: "Retry Bot",
  roleDescription: "Answers on the deployment's model.",
  systemOwned: false,
  title: "Analyst",
  visibility: "private",
  id: "retry-box-bot",
  runsOnOpenBotModel: true,
};
const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ],
};

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function run(input: RunAgentInput): Response {
  runs.push(input);
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  if (plan === "offline") throw new TypeError("Failed to fetch");
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  if (plan === "fails") {
    stored = [...input.messages];
    return sse([
      started,
      { type: "RUN_ERROR", message: PROVIDER_DOWN, code: "agent_error" },
    ]);
  }
  const messageId = `reply-${input.runId}`;
  stored = [
    ...input.messages,
    { id: messageId, role: "assistant", content: ANSWER },
  ];
  return sse([
    started,
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER },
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
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method === "DELETE") {
        deletes.push(url.pathname);
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [bot] });
      if (url.pathname === "/api/models") return NativeResponse.json(catalogue);
      if (/\/api\/channels\/[^/]+\/model$/.test(url.pathname)) {
        // Saving another model fails, once the test lets the answer go.
        if (method === "PUT") {
          await modelSaved;
          return NativeResponse.json(
            { error: "Couldn't save the model" },
            { status: 500 },
          );
        }
        return NativeResponse.json({ model: null, effort: null });
      }
      if (url.pathname === "/api/plugins/for/retry-box-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/retry-box-bot")
        return NativeResponse.json({
          agent: { id: "retry-box-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/retry-box-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "retry-box-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A new conversation: nothing to replay.
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/api\/channels\/[^/]+\/attachments$/.test(url.pathname)) {
        const body = init?.body as FormData;
        const file = body.get("file") as File;
        return NativeResponse.json(
          {
            id: `stored-${file.name}`,
            name: file.name,
            mimeType: "text/plain",
          },
          { status: 201 },
        );
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return stored === null
          ? NativeResponse.json({}, { status: 503 })
          : NativeResponse.json({ messages: stored });
      return NativeResponse.json({}, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  plans = [];
  runs = [];
  stored = [];
  deletes = [];
  modelSaved = Promise.resolve();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function open() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-15T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId="retry-box-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

function box(view: RenderResult) {
  return view.getByRole("textbox", { name: "Message" });
}

/** The words in the box, as the person reads them. */
function words(view: RenderResult) {
  return (box(view).textContent ?? "").trim();
}

async function send(view: RenderResult, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  return user;
}

/** The person's requests a run carried, by their words. */
function requests(input: RunAgentInput | undefined) {
  return (input?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

/** Every attachment chip on the composer's strip, by the name on its Remove button. */
function chips({ container }: RenderResult) {
  return Array.from(container.querySelectorAll("[aria-label^='Remove ']"))
    .map((element) => element.getAttribute("aria-label") ?? "")
    .filter((label) => !label.startsWith("Remove queued message"))
    .map((label) => label.slice("Remove ".length));
}

/** Retry, once the failed turn offers it, then its answer. */
async function retry(view: RenderResult) {
  const button = await view.findByRole("button", { name: "Retry" });
  act(() => button.click());
  await view.findByText(ANSWER);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
}

for (const failure of ["offline", "fails"] as const)
  test(`after Retry, the box no longer holds the request, and Send cannot run it a second time (${failure === "offline" ? "the network dropped" : "the provider failed"})`, async () => {
    plans = [failure, "answers", "answers"];
    const view = open();
    const user = await send(view, "Rédige la note");

    // The failure put the words back, and offers Retry beside the request. After a cut, the server is
    // asked twice first, three seconds apart, whether it has the request (#2117).
    await view.findByRole("button", { name: "Retry" }, { timeout: 10_000 });
    await waitFor(() => expect(words(view)).toBe("Rédige la note"));

    await retry(view);
    expect(requests(runs[1])).toEqual(["Rédige la note"]);
    // The request went once, from the thread: the box is empty, and Send has nothing to send.
    await waitFor(() => expect(words(view)).toBe(""));
    expect(
      (view.getByRole("button", { name: "Send message" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await user.type(box(view), "{Enter}");
    await settleReactWork();
    expect(runs).toHaveLength(2);

    // What the person writes next goes after the request, which is not in it a second time.
    await send(view, "Ajoute le budget");
    await waitFor(() => expect(runs).toHaveLength(3));
    expect(requests(runs[2])).toEqual(["Rédige la note", "Ajoute le budget"]);
  }, 20_000);

test("words changed after the failure stay in the box when Retry runs the request", async () => {
  plans = ["fails", "answers"];
  const view = open();
  const user = await send(view, "Rédige la note");
  await view.findByRole("button", { name: "Retry" });
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));

  // The person edits the words that came back, then retries the request in the thread instead.
  await user.click(box(view));
  await user.type(box(view), " pour jeudi");
  expect(words(view)).toBe("Rédige la note pour jeudi");

  await retry(view);
  expect(requests(runs[1])).toEqual(["Rédige la note"]);
  await settleReactWork();
  expect(words(view)).toBe("Rédige la note pour jeudi");
});

test("without Retry, the words that came back stay in the box", async () => {
  plans = ["fails"];
  const view = open();
  await send(view, "Rédige la note");
  await view.findByRole("button", { name: "Retry" });
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));
  await settleReactWork();
  expect(words(view)).toBe("Rédige la note");
  expect(runs).toHaveLength(1);
});

test("a Retry that is refused before it runs leaves the words in the box", async () => {
  plans = ["fails"];
  const view = open();
  await send(view, "Rédige la note");
  const button = await view.findByRole("button", { name: "Retry" });
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));

  // The stored thread cannot be read, so nothing leaves: the box is then the way to send it again.
  stored = null;
  act(() => button.click());
  await waitFor(() =>
    expect(view.getByTestId("transcript-stopped").textContent).toBe(
      "Couldn't check what the Bot already did, and Retry could do it again. Write to it to carry on.",
    ),
  );
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(words(view)).toBe("Rédige la note");
});

test("after Retry, the files that came back with the words leave the strip too, and their rows stay behind the request", async () => {
  plans = ["fails", "answers"];
  const view = open();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const form = view.container.querySelector("form") as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: {
      files: [new File(["plan"], "plan.txt", { type: "text/plain" })],
      items: [],
      types: ["Files"],
    },
  });
  await waitFor(() => {
    expect(chips(view)).toEqual(["plan.txt"]);
    expect(
      (view.getByRole("button", { name: "Send message" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
  await user.type(box(view), "Résume ce plan");
  await user.click(view.getByRole("button", { name: "Send message" }));

  await view.findByRole("button", { name: "Retry" });
  await waitFor(() => {
    expect(words(view)).toBe("Résume ce plan");
    expect(chips(view)).toEqual(["plan.txt"]);
  });

  await retry(view);
  expect(JSON.stringify(runs[1]?.messages.at(-1)?.content)).toContain(
    attachmentUrl("stored-plan.txt"),
  );
  await waitFor(() => {
    expect(words(view)).toBe("");
    expect(chips(view)).toEqual([]);
  });
  // The request in the thread still points at the file: nothing deleted it from under it.
  await settleReactWork();
  expect(deletes).toEqual([]);
});

/** Drop one text file on the composer, and wait for it to land. */
async function attach(view: RenderResult, name: string) {
  const form = view.container.querySelector("form") as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: {
      files: [new File([name], name, { type: "text/plain" })],
      items: [],
      types: ["Files"],
    },
  });
  await waitFor(() => {
    expect(chips(view)).toEqual([name]);
    expect(
      (view.getByRole("button", { name: "Send message" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
}

for (const file of [undefined, "budget.txt"])
  test(`a send refused before it reached the thread keeps its words when Retry runs the request before it${file ? ", with its file" : ""}`, async () => {
    plans = ["answers", "answers"];
    const view = open();
    const user = await send(view, "Rédige la note");
    await view.findByText(ANSWER);
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );

    // Another model is picked, and its save fails after the next send has started waiting on it.
    let save = () => {};
    modelSaved = new Promise<void>((resolve) => {
      save = resolve;
    });
    await user.click(await view.findByRole("combobox", { name: /^Model: / }));
    await user.click(
      within(await view.findByRole("dialog")).getByRole("option", {
        name: /^GPT-4o/,
      }),
    );
    if (file) await attach(view, file);
    await user.type(box(view), "Ajoute le budget");
    await user.click(view.getByRole("button", { name: "Send message" }));
    save();

    // The send never left: its words came back, with its file, and no run carried them.
    await waitFor(() => expect(words(view)).toBe("Ajoute le budget"));
    if (file) await waitFor(() => expect(chips(view)).toEqual([file]));
    expect(runs).toHaveLength(1);

    // Retry under the answer runs the request before it, which is not what the box holds.
    const actions = await view.findByRole("group", { name: "Answer actions" });
    act(() => within(actions).getByRole("button", { name: "Retry" }).click());
    await waitFor(() => expect(runs).toHaveLength(2));
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );
    expect(requests(runs[1])).toEqual(["Rédige la note"]);
    await settleReactWork();
    expect(words(view)).toBe("Ajoute le budget");
    expect(chips(view)).toEqual(file ? [file] : []);
    expect(deletes).toEqual([]);
  });
