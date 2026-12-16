// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type ConnectPrompt,
  connectAppRefusal,
} from "@openbot/shared/connect-prompt";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { AppAccess } from "@/lib/app-access/queries";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { carryOnMessage } from "@/lib/copilot/carry-on";
import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";
import { queryClient } from "@/query-client";
import { appAccess } from "./app-access-fixture";
import { settleReactWork } from "./settle-react-work";

/*
 * #1046, troisième critère du « Terminé quand » : après le retour de connexion, la demande reprend
 * une seule fois, dans le bon sujet, sans rien ressaisir.
 *
 * La personne a demandé la liste de ses documents Docs. Le collègue IA a lancé deux lectures en
 * parallèle (la liste et une recherche), toutes deux refusées faute de compte Docs connecté : deux
 * cartes « Connecter » pour la même application, dans le même tour. Pendant qu'elle se connecte dans
 * l'autre onglet, la personne commence à écrire autre chose. Docs devient prêt.
 *
 * Ce qui doit se passer : UN SEUL tour repart (les deux cartes voient Docs prêt au même rendu, et
 * chacune a son propre appel), dans le fil de la conversation, avec la demande d'origine derrière lui
 * et la phrase de reprise comme seul nouveau message. Le brouillon reste dans la boîte, et ne part pas.
 *
 * Les cartes seules (`app-access-card.test.tsx`) comptent les envois d'un `ask` enregistreur, qui
 * n'a pas de tour : deux cartes y enverraient deux fois. Ici, la vraie conversation, son
 * historique et le cœur de CopilotKit, contre un environnement qui répond comme le vrai en SSE.
 * Seule la frontière HTTP est simulée.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const BOT = "docs-bot";
const DOCS = "lasuite-docs";
const channel: AgentChannel = {
  id: "docs-channel",
  name: "Mes documents",
  agentIds: [BOT],
  threadId: "docs-thread",
  active: true,
  lastMessageAt: "2026-12-16T09:00:00.000Z",
};

const REQUEST = "Liste mes documents récents dans Docs.";
const DRAFT = "Et ajoute ceux du comité";

const refusal = (toolCallId: string) =>
  ({
    id: `${toolCallId}-result`,
    role: "tool",
    toolCallId,
    content: `${REFUSAL_MARKER} ${connectAppRefusal({
      serverId: DOCS,
      title: "Docs",
      message:
        "You have not connected your Docs account. Connect it and ask again.",
      agentId: BOT,
      at: "2026-12-16T09:00:00.000Z",
    } satisfies ConnectPrompt)}`,
  }) satisfies Message;

/** Le tour d'avant la connexion, tel que le fil l'a gardé. */
const STORED: Message[] = [
  { id: "request", role: "user", content: REQUEST },
  {
    id: "reads",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-docs-list",
        type: "function",
        function: {
          name: `mcp__${DOCS}__list_recent_documents`,
          arguments: "{}",
        },
      },
      {
        id: "call-docs-search",
        type: "function",
        function: {
          name: `mcp__${DOCS}__search_documents`,
          arguments: '{"query":"comité"}',
        },
      },
    ],
  },
  refusal("call-docs-list"),
  refusal("call-docs-search"),
  {
    id: "connect-first",
    role: "assistant",
    content: "Connectez Docs, et je reprends votre demande.",
  },
];

/** Ce que le serveur répond de Docs pour cette personne sur ce collègue IA, maintenant. */
let live: AppAccess;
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
      if (url.pathname === `/api/plugins/for/${BOT}/apps/${DOCS}`)
        return NativeResponse.json({ app: live });
      if (url.pathname === `/api/plugins/for/${BOT}`)
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === `/api/agents/${BOT}`)
        return NativeResponse.json({
          agent: {
            id: BOT,
            name: "Assistant",
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === `/api/components/for-agent/${BOT}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === "/api/plugins/connections")
        return NativeResponse.json({ connections: [], redirectUri: null });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // Ouvrir la conversation rejoint son fil : le tour d'avant, fini sur les deux cartes.
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: STORED },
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
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: STORED });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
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
  runs = [];
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function opened() {
  live = appAccess({
    key: DOCS,
    displayName: "Docs",
    provider: "catalogue",
    connect: "oauth",
    state: "not_connected",
    needsConnect: true,
  });
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: "Connectez Docs, et je reprends votre demande.",
    lastMessageAgentId: BOT,
    lastMessageAt: channel.lastMessageAt,
    createdAt: "2026-12-16T09:00:00.000Z",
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

const cards = (view: ReturnType<typeof opened>) =>
  view.container.querySelectorAll(`[data-app-access="${DOCS}"]`);

test("Docs prêt : un seul tour repart, dans le fil, avec la demande derrière lui, et le brouillon reste", async () => {
  const view = opened();
  const user = userEvent.setup({ document: view.container.ownerDocument });

  // Les deux lectures refusées, deux cartes « Connecter » à Docs.
  await waitFor(() => {
    const drawn = [...cards(view)];
    expect(drawn.map((card) => card.getAttribute("data-state"))).toEqual([
      "not_connected",
      "not_connected",
    ]);
  });

  // Pendant la connexion dans l'autre onglet, la personne commence autre chose, sans l'envoyer.
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, DRAFT);

  // La connexion aboutit : la personne revient, et l'état de Docs est relu.
  live = { ...live, state: "ready", needsConnect: false };
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(runs).toHaveLength(1));

  const [run] = runs;
  // Le bon sujet : le fil de la conversation où la demande a été faite.
  expect(run?.threadId).toBe(channel.threadId);
  const sent = run?.messages ?? [];
  // La demande d'origine est derrière la reprise, telle qu'elle a été faite : rien à ressaisir.
  expect(sent.filter((message) => message.role === "user")).toEqual([
    expect.objectContaining({ id: "request", content: REQUEST }),
    expect.objectContaining({ content: carryOnMessage("Docs") }),
  ]);
  expect(sent.at(-1)).toMatchObject({
    role: "user",
    content: carryOnMessage("Docs"),
  });
  // Les deux refus sont là, que le collègue IA relira pour reprendre là où il s'était arrêté.
  expect(
    sent
      .filter((message) => message.role === "tool")
      .map((message) => message.toolCallId),
  ).toEqual(["call-docs-list", "call-docs-search"]);
  // Le brouillon n'est pas parti dans la reprise, et il est toujours dans la boîte.
  expect(JSON.stringify(sent)).not.toContain(DRAFT);
  expect(box.textContent).toBe(DRAFT);

  // Relu de nouveau, et dessiné de nouveau : toujours un seul tour.
  await act(() => queryClient.invalidateQueries());
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
});
