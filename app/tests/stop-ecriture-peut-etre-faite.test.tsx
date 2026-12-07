// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { UNANSWERED } from "@/lib/copilot/repair-history";
import { queryClient } from "@/query-client";

/*
 * #423 : après un Stop, une écriture partie chez le fournisseur n'est pas dite « non exécutée » au
 * collègue IA.
 *
 * Le Stop arrête le tour pendant qu'un appel d'application est parti : une invitation, un brouillon,
 * un dépôt. L'écriture va à son terme chez le fournisseur (PR 417), mais sa réponse n'est ni émise ni
 * gardée dans le fil : l'appel reste sans réponse. Au message suivant, le navigateur lui en donnait
 * une, « Not run: … Run it again if you still need it », et le collègue IA refaisait l'invitation :
 * deux invitations chez le fournisseur.
 *
 * La vraie conversation, son lecteur d'historique et le cœur de CopilotKit, contre un runtime qui
 * répond comme le vrai en SSE. Seule la frontière HTTP est simulée, comme dans
 * `parallel-answers-send.test.tsx`.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const BOT = "agenda-bot";
const channel: AgentChannel = {
  id: "agenda-channel",
  name: "Agenda",
  agentIds: [BOT],
  threadId: "agenda-thread",
  active: true,
  lastMessageAt: "2026-12-07T00:00:00.000Z",
};

/** L'invitation, partie chez le fournisseur quand la personne a appuyé sur Stop. */
const ECRITURE = {
  id: "toolu_423Invitation",
  name: "mcp__agenda__create_event",
  args: '{"title":"Point lundi"}',
};
/** La lecture de l'agenda, partie au même pas. */
const LECTURE = {
  id: "toolu_423Lecture",
  name: "mcp__agenda__list_events",
  args: '{"day":"lundi"}',
};

/** Le tour tel que le fil le garde après le Stop : les deux appels, aucune réponse. */
const arrete = [
  {
    id: "u1",
    role: "user",
    content: "Pose le point de lundi, et dis-moi ce qu'il y a déjà ce jour-là.",
  },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [ECRITURE, LECTURE].map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.args },
    })),
  },
];

/**
 * Les outils du collègue IA, tels que les rend `GET /api/plugins/for/:id` : `read` y est la réponse
 * de `classifyTool`, la règle qui décide aussi de la carte de validation.
 */
const outil = (name: string, read: boolean) => ({
  ref: name.replace(/^mcp__/, "").replace("__", "/"),
  toolName: name,
  description: "",
  inputSchema: {},
  destructive: false,
  read,
});

let runs: RunAgentInput[] = [];
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register();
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
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === `/api/plugins/for/${BOT}`)
        return NativeResponse.json({
          skills: [],
          tools: [outil(ECRITURE.name, false), outil(LECTURE.name, true)],
        });
      if (url.pathname === `/api/agents/${BOT}`)
        return NativeResponse.json({
          agent: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === `/api/components/for-agent/${BOT}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // Rejoindre la conversation rejoue le tour arrêté.
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: arrete },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      // Le fil n'a pas plus de réponses que l'écran : le Stop les a perdues des deux côtés.
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: arrete });
      throw new Error(`Requête imprévue : ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("preconnect imprévu");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  runs = [];
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function opened() {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: BOT,
    lastMessageAt: channel.lastMessageAt,
    createdAt: "2026-12-07T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** La réponse envoyée pour chaque appel, par appel. */
function answersSent(messages: Message[]): Map<string, string> {
  return new Map(
    messages.flatMap((message) =>
      message.role === "tool"
        ? [[message.toolCallId, String(message.content)] as const]
        : [],
    ),
  );
}

test("après un Stop, l'écriture restée sans réponse est dite peut-être faite, la lecture non exécutée", async () => {
  const view = opened();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Alors, c'est fait ?");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1));

  const answers = answersSent(runs[0]?.messages ?? []);
  const ecriture = answers.get(ECRITURE.id) ?? "";
  // Jamais « non exécuté » : l'invitation a pu partir, et refaite elle serait en double.
  expect(ecriture).not.toBe(UNANSWERED);
  expect(ecriture.startsWith("Not run")).toBe(false);
  expect(ecriture).toContain("may have been carried out");
  expect(ecriture).toContain(
    "Check whether it happened before running it again",
  );
  expect(ecriture).toBe(MAYBE_RUN);
  // Une lecture refaite ne fait rien deux fois : elle garde « non exécuté ».
  expect(answers.get(LECTURE.id)).toBe(UNANSWERED);
});
