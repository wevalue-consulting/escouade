// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { QueuedMessageWire } from "@openbot/shared/file-d-attente";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import {
  ceQueMontreLaFile,
  type ServerQueue,
} from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#428, spec 14 §2) : un message que le collègue IA a lu entre deux pas est dans la
 * conversation, à sa place, et porte 👀, lu « Lu par » suivi du nom du collègue IA. Il n'est plus
 * « En attente », et ne se retire plus. Ce que le serveur pose et rend est prouvé côté serveur
 * (`server/tests/remise-entre-deux-pas*.test.ts`) ; ici, ce que l'écran en montre.
 */

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost/",
      );
      if (url.pathname === "/api/capabilities")
        return NativeResponse.json({
          generativeUi: false,
          localEvaluation: false,
          edition: "team",
        });
      return NativeResponse.json({}, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  setLocale("en");
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wire = (
  id: string,
  text: string,
  state: QueuedMessageWire["state"],
): QueuedMessageWire => ({
  id,
  text,
  commandIds: [],
  attachments: [],
  state,
  createdAt: "2026-12-09T10:00:00.000Z",
});

function queue(overrides: Partial<ServerQueue> = {}): ServerQueue {
  return {
    messages: [],
    working: true,
    add: async () => {},
    remove: async () => {},
    claim: async () => null,
    finish: async () => {},
    ...overrides,
  };
}

const LU = "Lu par Démarches";

const conversation = [
  { id: "q", role: "user" as const, content: "Lis le fichier." },
  { id: "r1", role: "assistant" as const, content: "Je le lis." },
  { id: "m-lu", role: "user" as const, content: "Non, celui de mars." },
  { id: "r2", role: "assistant" as const, content: "Mars, donc." },
];

test("la file montrée : « En attente » ne garde que ce qui attend ; les messages lus sont à part", () => {
  const { messages, read } = ceQueMontreLaFile([
    wire("m-lu", "Non, celui de mars.", "read"),
    wire("m-attend", "Et avril", "pending"),
  ]);
  expect(messages.map((message) => message.text)).toEqual(["Et avril"]);
  expect(read).toEqual(["m-lu"]);
});

test("👀 sur le message lu, nommé « Lu par » suivi du nom du collègue IA, et lui seul", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (lus: readonly string[]) => (
    <QueryClientProvider client={queryClient}>
      <ConversationView
        channelId="c1"
        messages={conversation}
        onSubmit={() => {}}
        pending
        queueWhileBusy
        serverQueue={queue({
          read: lus,
          messages: [
            {
              id: "m-attend",
              text: "Et avril",
              commandIds: [],
              attachments: [],
            },
          ],
        })}
        speaker={{
          id: "demarches",
          name: "Démarches",
          avatarSeed: "demarches",
        }}
      />
    </QueryClientProvider>
  );
  const { container, getAllByRole, queryAllByRole, rerender } = render(
    view(["m-lu"]),
  );
  const marques = getAllByRole("img", { name: LU });
  expect(marques).toHaveLength(1);
  expect(marques[0]?.textContent).toBe("👀");
  // Sur le message lu, dans sa bulle : pas sur la question, ni sur la réponse.
  const bulle = marques[0]?.closest('[data-slot="bubble"]') as HTMLElement;
  expect(within(bulle).getByText("Non, celui de mars.")).toBeTruthy();
  expect(bulle.textContent).not.toContain("Lis le fichier.");
  // Le message lu ne se retire plus ; celui qui attend, si.
  expect(getAllByRole("button", { name: /Retirer/ })).toHaveLength(1);
  expect(container.textContent).toContain("Et avril");

  // Rendu à la file (exécution arrêtée) : 👀 s'enlève, sans recharger.
  rerender(view([]));
  expect(queryAllByRole("img", { name: LU })).toHaveLength(0);
});
