// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type MessageReactionWire,
  REACTIONS_DU_COLLEGUE,
  type ReactionDuCollegue,
} from "@openbot/shared/reactions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import type { ServerQueue } from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import {
  reactionLabel,
  useMessageReactions,
} from "@/components/channels/message-reactions";
import { channelKeys } from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#429, spec 14 §4) : la réaction du collègue IA sous la bulle du message de la personne,
 * à côté de 👀, lue par son libellé et son auteur, et mise à jour sans recharger quand la WebSocket
 * des conversations dit qu'une réaction a été posée. Ce que le serveur garde est prouvé côté serveur
 * (`server/tests/reactions.integration.test.ts`) ; ici, ce que l'écran en montre.
 */

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;
/** Ce que le serveur répond à `GET /api/channels/c1/reactions`, et combien de fois il l'a lu. */
const serveur = { reactions: [] as MessageReactionWire[], lectures: 0 };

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
      if (url.pathname === "/api/channels/c1/reactions") {
        serveur.lectures += 1;
        return NativeResponse.json({ reactions: serveur.reactions });
      }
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

function queue(read: readonly string[] = []): ServerQueue {
  return {
    messages: [],
    working: true,
    read,
    add: async () => {},
    remove: async () => {},
    claim: async () => null,
    finish: async () => {},
  };
}

const speaker = { id: "demarches", name: "Démarches", avatarSeed: "demarches" };

const conversation = [
  { id: "q", role: "user" as const, content: "Lis le fichier." },
  { id: "r1", role: "assistant" as const, content: "Je le lis." },
  { id: "m-mars", role: "user" as const, content: "Non, celui de mars." },
  { id: "r2", role: "assistant" as const, content: "Mars, donc." },
];

const LIBELLES: Record<ReactionDuCollegue, [string, string]> = {
  ok: ["D'accord, réaction de Démarches", "👍"],
  done: ["Fait, réaction de Démarches", "✅"],
  thanks: ["Merci, réaction de Démarches", "🙏"],
  on_it: ["Je m'en occupe, réaction de Démarches", "⏳"],
};

/** La bulle du message de la personne qui porte ce texte. */
const bulleDe = (marque: HTMLElement) =>
  marque.closest('[data-slot="bubble"]') as HTMLElement;

test.each(
  REACTIONS_DU_COLLEGUE.map((reaction) => [reaction, ...LIBELLES[reaction]]),
)(
  "%s : sous la bulle du message, une image lue « %s », et rien d'autre",
  (reaction, libelle, emoji) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { getAllByRole } = render(
      <QueryClientProvider client={queryClient}>
        <ConversationView
          channelId="c1"
          messages={conversation}
          onSubmit={() => {}}
          pending
          queueWhileBusy
          serverQueue={queue()}
          speaker={speaker}
          reactions={new Map([["m-mars", reaction as ReactionDuCollegue]])}
        />
      </QueryClientProvider>,
    );
    const marques = getAllByRole("img", { name: libelle as string });
    expect(marques).toHaveLength(1);
    expect(marques[0]?.textContent).toBe(emoji as string);
    const bulle = bulleDe(marques[0] as HTMLElement);
    expect(within(bulle).getByText("Non, celui de mars.")).toBeTruthy();
    expect(bulle.textContent).not.toContain("Lis le fichier.");
  },
);

test("à côté de 👀, dans la même pastille : chacune son libellé ; sans le nom du collègue IA, « du collègue IA »", () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { getByRole, rerender } = render(
    <QueryClientProvider client={queryClient}>
      <ConversationView
        channelId="c1"
        messages={conversation}
        onSubmit={() => {}}
        pending
        queueWhileBusy
        serverQueue={queue(["m-mars"])}
        speaker={speaker}
        reactions={new Map([["m-mars", "ok" as const]])}
      />
    </QueryClientProvider>,
  );
  const lu = getByRole("img", { name: "Lu par Démarches" });
  const reaction = getByRole("img", {
    name: "D'accord, réaction de Démarches",
  });
  expect(lu.parentElement).toBe(reaction.parentElement);
  expect(lu.parentElement?.getAttribute("data-slot")).toBe("bubble-reactions");

  rerender(
    <QueryClientProvider client={queryClient}>
      <ConversationView
        channelId="c1"
        messages={conversation}
        onSubmit={() => {}}
        pending
        queueWhileBusy
        serverQueue={queue()}
        reactions={new Map([["m-mars", "done" as const]])}
      />
    </QueryClientProvider>,
  );
  expect(
    getByRole("img", { name: "Fait, réaction du collègue IA" }).textContent,
  ).toBe("✅");
});

class SocketDuServeur {
  static ouvertes: SocketDuServeur[] = [];
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly url: string | URL) {
    SocketDuServeur.ouvertes.push(this);
  }
  close() {}
  send() {}
  dit(event: unknown) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

const posee = (reaction: ReactionDuCollegue): MessageReactionWire => ({
  messageId: "m-mars",
  agentId: "demarches",
  reaction,
  createdAt: "2026-12-09T10:00:00.000Z",
});

const reactionsPosees = {
  channelId: "c1",
  memberIds: ["personne"],
  lastMessage: null,
  lastMessageAt: null,
  lastMessageAgentId: null,
  reactions: true,
};

test("posée pendant que la personne regarde, la réaction paraît sans recharger ; remplacée, elle change ; au retour de la WebSocket, elles sont relues", async () => {
  const originalSocket = globalThis.WebSocket;
  SocketDuServeur.ouvertes = [];
  globalThis.WebSocket = SocketDuServeur as unknown as typeof WebSocket;
  serveur.reactions = [];
  serveur.lectures = 0;
  try {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    function Page() {
      useChannelEvents();
      const reactions = useMessageReactions("c1", true);
      return (
        <ConversationView
          channelId="c1"
          messages={conversation}
          onSubmit={() => {}}
          pending
          queueWhileBusy
          serverQueue={queue()}
          speaker={speaker}
          reactions={reactions}
        />
      );
    }
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const { findByRole, queryAllByRole } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(SocketDuServeur.ouvertes).toHaveLength(1));
    await waitFor(() => expect(serveur.lectures).toBe(1));
    expect(queryAllByRole("img", { name: /réaction de/ })).toHaveLength(0);
    const socket = SocketDuServeur.ouvertes[0] as SocketDuServeur;

    // Le collègue IA réagit : le serveur le dit, l'écran relit et la montre.
    serveur.reactions = [posee("on_it")];
    act(() => socket.dit(reactionsPosees));
    expect(
      (
        await findByRole("img", {
          name: "Je m'en occupe, réaction de Démarches",
        })
      ).textContent,
    ).toBe("⏳");

    // Il la remplace : une seule, la nouvelle.
    serveur.reactions = [posee("done")];
    act(() => socket.dit(reactionsPosees));
    await findByRole("img", { name: "Fait, réaction de Démarches" });
    expect(queryAllByRole("img", { name: /réaction de/ })).toHaveLength(1);

    // Une réaction posée dans une autre conversation ne fait rien relire ici.
    const lues = serveur.lectures;
    act(() => socket.dit({ ...reactionsPosees, channelId: "c2" }));
    await settleReactWork();
    expect(serveur.lectures).toBe(lues);

    // Au retour de la WebSocket, et sur une resynchronisation : relues.
    const relue = () =>
      queryClient.getQueryState(channelKeys.reactions("c1"))?.isInvalidated;
    act(() => socket.onopen?.(new Event("open")));
    await waitFor(() => expect(serveur.lectures).toBe(lues + 1));
    await waitFor(() => expect(relue()).toBe(false));
    act(() => socket.dit({ resync: true }));
    await waitFor(() => expect(serveur.lectures).toBe(lues + 2));
  } finally {
    globalThis.WebSocket = originalSocket;
  }
});

// #760 : « de » s'élide devant le nom du collègue IA qui a réagi (règle de #557).
test("#760 : le libellé d'une réaction élide « de » devant une voyelle, pas devant un h", () => {
  expect(reactionLabel("ok", "Anne")).toBe("D'accord, réaction d'Anne");
  expect(reactionLabel("done", "Élodie")).toBe("Fait, réaction d'Élodie");
  expect(reactionLabel("ok", "Hugo")).toBe("D'accord, réaction de Hugo");
  expect(reactionLabel("ok", "Démarches")).toBe(
    "D'accord, réaction de Démarches",
  );
});
