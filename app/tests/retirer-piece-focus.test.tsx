// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  type RenderResult,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1712) : retirer une pièce jointe au clavier enlève le bouton « Retirer » qui avait le
 * focus. Le focus ne retombe pas en haut de la page : il passe au bouton « Retirer » de la pièce
 * suivante, à défaut de la précédente, et à la zone de saisie quand c'était la dernière.
 *
 * Le runtime est joué à la frontière HTTP, comme dans `reessayer-champ.test.tsx` : le fournisseur
 * CopilotKit, `ChannelChat`, la vue et la zone de saisie sont les vrais. Les pièces arrivent par le
 * champ de fichier, comme après **Joindre un fichier**.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "remove-chip-channel",
  name: "Remove chip",
  agentIds: ["remove-chip-bot"],
  threadId: "remove-chip-thread",
  active: true,
  lastMessageAt: "2026-12-16T00:00:00.000Z",
};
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
  name: "Courrier",
  roleDescription: "Rédige les courriers.",
  systemOwned: false,
  title: "Courrier",
  visibility: "private",
  id: "remove-chip-bot",
  runsOnOpenBotModel: false,
};

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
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
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method === "DELETE") return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [bot] });
      if (url.pathname === "/api/plugins/for/remove-chip-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/remove-chip-bot")
        return NativeResponse.json({
          agent: {
            id: "remove-chip-bot",
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === "/api/components/for-agent/remove-chip-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "remove-chip-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse("", {
          headers: { "content-type": "text/event-stream" },
        });
      if (/\/api\/channels\/[^/]+\/attachments$/.test(url.pathname)) {
        const body = init?.body as FormData;
        const file = body.get("file") as File;
        return NativeResponse.json(
          { id: `stored-${file.name}`, name: file.name, mimeType: file.type },
          { status: 201 },
        );
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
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
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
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
            createdAt: "2026-12-16T00:00:00.000Z",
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
        <ChannelChat channel={channel} runtimeAgentId="remove-chip-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Joint ces fichiers par le champ de **Joindre un fichier**, et attend leurs boutons « Retirer ». */
async function attach(view: RenderResult, names: string[]) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByRole("textbox", { name: "Message" });
  const input = view.getByLabelText("Fichier à joindre") as HTMLInputElement;
  await user.upload(
    input,
    names.map((name) => new File([name], name, { type: "text/plain" })),
  );
  for (const name of names)
    await view.findByRole("button", { name: `Retirer ${name}` });
  await settleReactWork();
  return user;
}

/** Ce qui a le focus, par son nom accessible. */
function focused(view: RenderResult) {
  const active = view.container.ownerDocument.activeElement;
  return active?.getAttribute("aria-label") ?? active?.tagName ?? null;
}

/** Les pièces encore jointes, par le nom de leur bouton « Retirer ». */
function chips(view: RenderResult) {
  return view
    .queryAllByRole("button", { name: /^Retirer / })
    .map((button) => button.getAttribute("aria-label"));
}

test("retirer une pièce au clavier met le focus sur la suivante, puis sur la zone de saisie après la dernière", async () => {
  const view = open();
  const user = await attach(view, ["note.txt", "budget.txt"]);

  view.getByRole("button", { name: "Retirer note.txt" }).focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(chips(view)).toEqual(["Retirer budget.txt"]));
  expect(focused(view)).toBe("Retirer budget.txt");

  await user.keyboard(" ");
  await waitFor(() => expect(chips(view)).toEqual([]));
  expect(focused(view)).toBe("Message");
});

test("retirer la dernière pièce de la rangée met le focus sur la précédente", async () => {
  const view = open();
  const user = await attach(view, ["note.txt", "budget.txt", "annexe.txt"]);

  view.getByRole("button", { name: "Retirer annexe.txt" }).focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(chips(view)).toEqual(["Retirer note.txt", "Retirer budget.txt"]),
  );
  expect(focused(view)).toBe("Retirer budget.txt");
});

test("un clic qui ne donne pas le focus au bouton retire la pièce sans déplacer le focus", async () => {
  const view = open();
  await attach(view, ["note.txt", "budget.txt"]);
  const box = view.getByRole("textbox", { name: "Message" });
  box.focus();

  // Safari ne donne pas le focus à un bouton cliqué : le focus reste où il était.
  fireEvent.click(view.getByRole("button", { name: "Retirer note.txt" }));
  await waitFor(() => expect(chips(view)).toEqual(["Retirer budget.txt"]));
  expect(focused(view)).toBe("Message");
});
