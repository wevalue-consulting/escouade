// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type ClaimWire,
  type QueuedMessageWire,
  TAB_TURN_HEARTBEAT_MS,
} from "@openbot/shared/file-d-attente";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { toMessageContent } from "@/components/channels/channel-chat";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import {
  forgetOfflineOutbox,
  giveBackFailedSend,
  outboxSession,
} from "@/components/channels/composer/offline-outbox";
import type { QueuedMessage } from "@/components/channels/composer/queue";
import {
  beatTurn,
  queuedAttachment,
  type ServerQueue,
  tabTurnSignals,
  useServerQueue,
} from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { attachmentUrl } from "@/lib/channels/attachments";
import {
  channelKeys,
  channelQueueQueryOptions,
  QUEUE_REREAD_WHILE_WORKING_MS,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#427) : la file des messages écrits pendant un tour est gardée sur le serveur.
 *
 * La vue est réelle, la file du serveur est jouée : ce que le serveur garde, prend et rend est
 * prouvé côté serveur (`server/tests/file-d-attente*.test.ts`). Ici : un message écrit pendant un
 * tour part au serveur et non dans l'onglet, ce qui attend est dessiné d'après le serveur (donc
 * après un rechargement, un changement de conversation, ou depuis un autre appareil), **Retirer**
 * le retire du serveur, et l'onglet prend ce qui attend à la fin du tour, en un seul message, sous
 * l'identifiant de la prise.
 *
 * Et ce qui tient sans l'onglet : son tour bat tant qu'il dure (le serveur oublie un onglet qui se
 * tait), l'écran relit la file tant qu'un tour tourne et au retour de la WebSocket, et après un envoi
 * raté, ce que la personne écrit se met derrière ce qui attend au lieu de partir avant.
 */

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  // La vue ne demande au serveur que ce que le déploiement sait faire ; la file est jouée plus bas.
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
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const FILE = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "note.pdf",
  mimeType: "application/pdf",
  sizeBytes: 3,
};

function fakeQueue(overrides: Partial<ServerQueue> = {}) {
  const calls: { added: ComposerDraft[]; removed: string[]; claims: number } = {
    added: [],
    removed: [],
    claims: 0,
  };
  const finished: [string, boolean][] = [];
  const queue: ServerQueue = {
    messages: [],
    working: false,
    add: async (draft) => {
      calls.added.push(draft);
    },
    remove: async (id) => {
      calls.removed.push(id);
    },
    claim: async () => {
      calls.claims += 1;
      return null;
    },
    finish: async ({ messageId }, settled) => {
      finished.push([messageId, settled]);
    },
    ...overrides,
  };
  return { queue, calls, finished };
}

const waiting = (id: string, text: string): QueuedMessage => ({
  id,
  text,
  commandIds: [],
  attachments: [],
});

async function type(container: HTMLElement, words: string) {
  const user = userEvent.setup({ document: container.ownerDocument });
  const box = container.querySelector('[role="textbox"]') as HTMLElement;
  await user.type(box, words);
  fireEvent.submit(container.querySelector("form") as HTMLFormElement);
}

test("pendant un tour, un message part au serveur, pas dans l'onglet", async () => {
  const { queue, calls } = fakeQueue();
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Et le budget");
  await waitFor(() => expect(calls.added).toHaveLength(1));
  expect(calls.added[0]?.text).toBe("Et le budget");
  // Rien n'attend dans l'onglet : ce qui s'affiche est ce que le serveur garde.
  expect(container.textContent).not.toContain("Et le budget");
});

test("pendant un tour du serveur, sans tour dans l'onglet, il part aussi au serveur", async () => {
  // Un message attend déjà : l'onglet ne le prend pas tant que le serveur travaille.
  const { queue, calls } = fakeQueue({
    working: true,
    messages: [waiting("q0", "Écrit plus tôt")],
  });
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {
        throw new Error("envoyé pendant le tour du serveur");
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Pendant la tâche programmée");
  await waitFor(() => expect(calls.added).toHaveLength(1));
  expect(calls.claims).toBe(0);
});

test("un refus du serveur est dit, et rend les mots à la zone de saisie", async () => {
  const { queue } = fakeQueue({
    add: async () => {
      throw new Error("10 messages attendent déjà.");
    },
  });
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Encore un");
  // Le refus d'abord : avant lui, la zone de saisie peut encore montrer les mots qu'elle vide.
  await waitFor(() =>
    expect(
      Array.from(container.querySelectorAll('[role="alert"]')).map(
        (alert) => alert.textContent,
      ),
    ).toContain("10 messages attendent déjà."),
  );
  await waitFor(() =>
    expect(container.querySelector('[role="textbox"]')?.textContent).toContain(
      "Encore un",
    ),
  );
});

test("un refus tardif de mise en file ne rétablit pas le message après déconnexion", async () => {
  const response = Promise.withResolvers<void>();
  let sent = false;
  const { queue } = fakeQueue({
    add: () => {
      sent = true;
      return response.promise;
    },
  });
  const { container, getByRole } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "privé");
  await waitFor(() => expect(sent).toBe(true));
  forgetOfflineOutbox();
  await act(async () => {
    response.reject(new Error("ancienne erreur"));
    await settleReactWork();
  });
  expect(getByRole("textbox").textContent).not.toContain("privé");
  expect(container.textContent).not.toContain("ancienne erreur");
});

test("ce qui attend est dessiné d'après le serveur : après un rechargement, d'un autre appareil", async () => {
  const { queue, calls } = fakeQueue({
    messages: [
      waiting("q1", "Écrit sur le téléphone"),
      waiting("q2", "Et ici"),
    ],
  });
  // Une vue neuve, sans rien en mémoire : comme un onglet rechargé ou une conversation rouverte.
  const { container, getAllByRole } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  expect(container.textContent).toContain("Écrit sur le téléphone");
  expect(container.textContent).toContain("Et ici");
  // Retirer : le serveur le retire, l'onglet n'a rien à oublier.
  const [first] = getAllByRole("button", { name: /Retirer|Remove/ });
  fireEvent.click(first as HTMLElement);
  expect(calls.removed).toEqual(["q1"]);
});

test("à la fin du tour, l'onglet prend ce qui attend et l'envoie en un seul message, sous l'identifiant de la prise", async () => {
  const claim: ClaimWire = {
    messageId: "prise-1",
    messages: [
      {
        id: "q1",
        text: "Premier",
        commandIds: ["resumer"],
        attachments: [FILE],
        state: "sent",
        createdAt: "2026-12-08T10:00:00.000Z",
      },
      {
        id: "q2",
        text: "Second",
        commandIds: [],
        attachments: [],
        state: "sent",
        createdAt: "2026-12-08T10:00:01.000Z",
      },
    ],
  };
  let claims = 0;
  const { queue, finished } = fakeQueue({
    messages: [waiting("q1", "Premier"), waiting("q2", "Second")],
    claim: async () => {
      claims += 1;
      return claims === 1 ? claim : null;
    },
  });
  const sent: ComposerDraft[] = [];
  const view = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  // Pas pendant le tour.
  expect(claims).toBe(0);
  view.rerender(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await waitFor(() => expect(finished).toEqual([["prise-1", true]]));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    text: "Premier\nSecond",
    commandIds: ["resumer"],
    messageId: "prise-1",
  });
  expect(sent[0]?.attachments.map((file) => file.metadata)).toEqual([
    { attachmentId: FILE.id, filename: FILE.name },
  ]);
});

test.each([true, false])(
  "ne pas envoyer ni confirmer une prise d'une session fermée (prise déjà reçue : %s)",
  async (received) => {
    const claim = Promise.withResolvers<ClaimWire>();
    const sent = Promise.withResolvers<void>();
    let starts = 0;
    let claims = 0;
    const { queue, finished } = fakeQueue({
      messages: [waiting("q1", "privé")],
      claim: () => {
        claims++;
        return claim.promise;
      },
    });
    const view = (pending: boolean) => (
      <ConversationView
        channelId="c1"
        messages={[]}
        onSubmit={() => {
          starts++;
          return sent.promise;
        }}
        pending={pending}
        queueWhileBusy
        serverQueue={queue}
      />
    );
    const { rerender } = render(view(false));
    await waitFor(() => expect(claims).toBe(1));
    if (!received) forgetOfflineOutbox();
    await act(async () => {
      claim.resolve({
        messageId: "prise",
        messages: [],
      });
      await settleReactWork();
    });
    expect(starts).toBe(received ? 1 : 0);
    if (received) forgetOfflineOutbox();
    await act(async () => {
      sent.resolve();
      await settleReactWork();
    });
    rerender(view(true));
    rerender(view(false));
    expect(finished).toEqual([]);
    expect(claims).toBe(1);
  },
);

test.each([true, false])(
  "#1113 : une reprise manuelle ne change pas de session (déconnexion avant le clic : %s)",
  async (beforeClick) => {
    const claim = Promise.withResolvers<ClaimWire>();
    const claims: (string | undefined)[] = [];
    const { queue, finished } = fakeQueue({
      messages: [waiting("q1", "Mardi")],
      confirmation: "q1",
      claim: (confirmation) => {
        claims.push(confirmation);
        return claim.promise;
      },
    });
    let starts = 0;
    const { getByRole } = render(
      <ConversationView
        channelId="c1"
        messages={[]}
        onSubmit={async () => {
          starts++;
        }}
        queueWhileBusy
        serverQueue={queue}
      />,
    );
    const confirm = getByRole("button", { name: "Send waiting messages" });
    expect(claims).toEqual([]);
    if (beforeClick) forgetOfflineOutbox();
    fireEvent.click(confirm);
    if (!beforeClick) forgetOfflineOutbox();
    await act(async () => {
      claim.resolve({ messageId: "prise", messages: [] });
      await settleReactWork();
    });
    expect(claims).toEqual(beforeClick ? [] : ["q1"]);
    expect(starts).toBe(0);
    expect(finished).toEqual([]);
  },
);

// #1103 : le premier message avec pièce arrive dans la file. Aucun évènement
// WebSocket ici : l'onglet doit tenir compte de sa propre prise.
const premier: QueuedMessageWire = {
  id: "ligne-1",
  text: "Vérifier trois citations",
  commandIds: [],
  attachments: [
    { ...FILE, name: "comite-accueil.srt", mimeType: "application/x-subrip" },
  ],
  state: "pending",
  createdAt: "2026-12-08T10:00:00.000Z",
};

function fileDuPremierMessage(recorded = false) {
  const pause: Record<string, Promise<void>> = {};
  const failures = { reads: 0, release: false, gateway: false };
  const releases: string[] = [];
  const duringClaim: QueuedMessageWire[] = [];
  let claims = 0;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const base = "/api/channels/c1/queue";
  const posts: string[] = [];
  const reads: string[][] = [];
  let messages = [premier];
  const previous = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      if (path === attachmentUrl(FILE.id)) return new NativeResponse(null);
      if (path === base && init?.method === "POST") {
        posts.push("add");
        const { text } = JSON.parse(String(init.body));
        const message = { ...premier, id: "ligne-2", text, attachments: [] };
        messages.push(message);
        return NativeResponse.json({ message }, { status: 201 });
      }
      if (path === base) {
        reads.push(messages.map((message) => message.id));
        if (failures.reads > 0) {
          failures.reads--;
          throw new TypeError("Lecture interrompue");
        }
        const result = NativeResponse.json({ messages, working: false });
        await pause.read;
        return result;
      }
      if (!path.startsWith(`${base}/`)) return previous(input, init);
      if (init?.method === "DELETE" && path === `${base}/${premier.id}`) {
        messages = messages.filter((m) => m.id !== premier.id);
        return new NativeResponse(null, { status: 204 });
      }
      if (init?.method !== "POST") throw new Error("POST attendu");
      const action = path.slice(base.length + 1);
      posts.push(action);
      if (action === "claim") {
        if (messages.length === 0)
          return NativeResponse.json({ claimed: null });
        const taken = messages;
        messages = duringClaim.splice(0);
        await pause.claim;
        return NativeResponse.json({
          claimed: {
            messageId: `prise-${++claims}`,
            messages: taken.map((m) => ({ ...m, state: "sent" })),
          },
        });
      }
      if (action === "release") {
        releases.push(JSON.parse(String(init.body)).messageId);
        await pause[releases.length === 1 ? "release" : "retry"];
        if (!recorded) messages.unshift(premier);
        if (failures.gateway) return new NativeResponse(null, { status: 504 });
        if (failures.release) throw new TypeError("Accusé perdu");
      } else await pause[action];
      return new NativeResponse(null, { status: 204 });
    },
    { preconnect: previous.preconnect },
  ) as typeof fetch;
  return {
    client,
    posts,
    reads,
    pause,
    failures,
    releases,
    giveBack: () => messages.unshift(premier),
    duringClaim,
    observe: () =>
      renderHook(() => useServerQueue("c1", "fil", true), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }),
    restore: () => {
      globalThis.fetch = previous;
      client.clear();
    },
  };
}

for (const delayed of [false, true]) {
  test(`premier message avec pièce, réponse ${delayed ? "différée" : "immédiate"} : une seule demande et une seule pièce sans Retirer`, async () => {
    const { client, posts, restore } = fileDuPremierMessage();
    const response = Promise.withResolvers<void>();
    const sent: ComposerDraft[] = [];
    function Fil() {
      const queue = useServerQueue("c1", "fil", true);
      const [history, setHistory] = useState<Message[]>([]);
      return (
        <ConversationView
          channelId="c1"
          messages={history}
          queueWhileBusy
          serverQueue={queue}
          onSubmit={async (draft) => {
            if (!draft.messageId) throw new Error("Prise sans identifiant");
            sent.push(draft);
            setHistory([
              {
                id: draft.messageId,
                role: "user",
                content: toMessageContent(draft.text, draft.attachments),
              },
            ]);
            if (delayed) await response.promise;
            setHistory((previous) => [
              ...previous,
              {
                id: "reponse",
                role: "assistant",
                content: "Citations vérifiées",
              },
            ]);
          }}
        />
      );
    }
    try {
      const view = render(
        <QueryClientProvider client={client}>
          <Fil />
        </QueryClientProvider>,
      );
      const uneSeuleFois = () => {
        expect(view.queryAllByText(premier.text)).toHaveLength(1);
        expect(view.queryAllByTitle("comite-accueil.srt")).toHaveLength(1);
        expect(
          view.queryByRole("button", { name: /Retirer|Remove/ }),
        ).toBeNull();
      };
      if (delayed) {
        await waitFor(() => expect(sent).toHaveLength(1));
        await waitFor(uneSeuleFois);
        await act(async () => response.resolve());
      }
      await view.findByText("Citations vérifiées");
      await waitFor(uneSeuleFois);
      expect(sent.map((draft) => draft.messageId)).toEqual(["prise-1"]);
      expect(posts).toEqual(["claim", "settle"]);
    } finally {
      restore();
    }
  });
}

test("une lecture ancienne ne rétablit pas la prise et un autre message identique reste en file", async () => {
  const { client, observe, restore, duringClaim, pause, reads } =
    fileDuPremierMessage();
  try {
    const { result } = observe();
    await waitFor(() => expect(result.current?.messages).toHaveLength(1));
    const key = channelQueueQueryOptions("c1").queryKey;
    // Un ajout concurrent est déjà visible à la réception de la prise.
    const autre = { ...premier, id: "ligne-2", attachments: [] };
    duringClaim.push(autre);
    const avant = { messages: [premier, autre], working: false };
    const retard = Promise.withResolvers<void>();
    await act(async () => {
      client.setQueryData(key, avant);
      pause.read = retard.promise;
      const lecture = client.invalidateQueries({ queryKey: key });
      await result.current?.claim();
      expect(client.getQueryData(key)?.messages).toEqual([
        { ...premier, state: "sent" },
        autre,
      ]);
      retard.resolve();
      await lecture;
    });
    expect(reads).toEqual([[premier.id], [premier.id], [autre.id]]);
    await waitFor(() =>
      expect(result.current?.messages.map((m) => m.id)).toEqual([autre.id]),
    );
  } finally {
    restore();
  }
});

function ouvrirFil(client: QueryClient, fail: boolean) {
  const sends: string[] = [];
  function Fil() {
    const queue = useServerQueue("c1", "fil", true);
    const [history, setHistory] = useState<Message[]>([]);
    return (
      <ConversationView
        channelId="c1"
        queueWhileBusy
        serverQueue={queue}
        messages={history}
        stopped={fail && history.length > 0 ? "Échec" : undefined}
        onRetry={() => sends.push("Réessayer")}
        onSubmit={async (draft) => {
          sends.push(draft.text);
          if (!draft.messageId) throw new Error("Envoi direct");
          setHistory([
            { id: draft.messageId, role: "user", content: draft.text },
          ]);
          if (fail && sends.length === 1) throw new Error("Coupure");
        }}
      />
    );
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Fil />
    </QueryClientProvider>,
  );
  return {
    ...view,
    sends,
    retry: () => view.queryByRole("button", { name: /Réessayer|Retry/ }),
  };
}

for (const recorded of [false, true]) {
  test(`restitution puis relecture lentes : relance ${recorded ? "proposée pour le message enregistré" : "masquée pour le message rendu à la file"} seulement après réconciliation`, async () => {
    const { client, pause, posts, reads, restore } =
      fileDuPremierMessage(recorded);
    const release = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    pause.release = release.promise;
    try {
      const view = ouvrirFil(client, true);
      await waitFor(() => expect(posts).toEqual(["claim", "release"]));
      expect(view.retry()).toBeNull();
      pause.read = read.promise;
      await act(async () => release.resolve());
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(view.retry()).toBeNull();
      await act(async () => read.resolve());
      if (recorded) await waitFor(() => expect(view.retry()).not.toBeNull());
      else {
        await view.findByRole("button", { name: /Retirer|Remove/ });
        expect(view.retry()).toBeNull();
      }
      expect(view.sends).toEqual([premier.text]);
      expect(posts).toEqual(["claim", "release"]);
      expect(reads).toEqual([[premier.id], recorded ? [] : [premier.id]]);
    } finally {
      release.resolve();
      read.resolve();
      restore();
    }
  });
}

for (const stage of ["claim", "settle", "release", "read"]) {
  test(`sans notification, un ajout pendant ${stage} part dans l'ordre et une fois`, async () => {
    const { client, pause, posts, reads, restore, failures } =
      fileDuPremierMessage();
    failures.release = stage === "release";
    const held = Promise.withResolvers<void>();
    const failed = stage === "release" || stage === "read";
    const step = stage === "read" ? "release" : stage;
    const release = Promise.withResolvers<void>();
    if (stage === "read") pause.release = release.promise;
    else pause[stage] = held.promise;
    try {
      const view = ouvrirFil(client, failed);
      await waitFor(() => expect(posts).toContain(step));
      if (stage === "read") {
        pause.read = held.promise;
        await act(async () => release.resolve());
        await waitFor(() => expect(reads).toHaveLength(2));
      }
      await type(view.container, "Je relance");
      await waitFor(() => expect(posts).toContain("add"));
      expect(view.retry()).toBeNull();
      expect(view.sends).toEqual(stage === "claim" ? [] : [premier.text]);
      await act(async () => held.resolve());
      await waitFor(() =>
        expect(view.sends).toEqual([
          premier.text,
          failed ? `${premier.text}\nJe relance` : "Je relance",
        ]),
      );
      await waitFor(() =>
        expect(posts).toEqual(
          stage === "claim"
            ? ["claim", "add", "settle", "claim", "settle"]
            : [
                "claim",
                failed ? "release" : "settle",
                "add",
                "claim",
                "settle",
              ],
        ),
      );
    } finally {
      release.resolve();
      held.resolve();
      restore();
    }
  });
}

function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
  onlineManager.setOnline(online);
}

for (const offline of [true, false]) {
  for (const add of [true, false]) {
    test(`restitution sans accusé, ${offline ? "lecture suspendue" : "deux lectures en échec"} : ${add ? "la suite passe par la file" : "aucune relance en double, retrait possible"}`, async () => {
      const { client, pause, posts, reads, restore, failures } =
        fileDuPremierMessage();
      client.setDefaultOptions({ queries: { retry: 1, retryDelay: 0 } });
      const key = channelQueueQueryOptions("c1").queryKey;
      const release = Promise.withResolvers<void>();
      const read = Promise.withResolvers<void>();
      pause.release = release.promise;
      failures.release = true;
      try {
        const view = ouvrirFil(client, true);
        await waitFor(() => expect(posts).toEqual(["claim", "release"]));
        // Une lecture pendant le tour ne contient déjà plus la ligne prise.
        await act(async () => client.invalidateQueries({ queryKey: key }));
        expect(reads.at(-1)).toEqual([]);
        pause.read = read.promise;
        if (offline) act(() => network(false));
        else failures.reads = 2;
        await act(async () => release.resolve());
        if (offline) {
          await waitFor(() =>
            expect(client.getQueryState(key)?.fetchStatus).toBe("paused"),
          );
          act(() => network(true));
          await waitFor(() => expect(reads.at(-1)).toEqual([premier.id]));
        } else {
          await waitFor(() =>
            expect(client.getQueryState(key)?.status).toBe("error"),
          );
          expect(failures.reads).toBe(0);
        }
        await settleReactWork();
        expect(view.retry()).toBeNull();
        if (add) {
          await type(view.container, "Je relance");
          await waitFor(() => expect(posts).toContain("add"));
          expect(view.sends).toEqual([premier.text]);
        } else if (!offline) {
          void client.invalidateQueries({ queryKey: key });
        }
        await act(async () => read.resolve());
        if (add) {
          await waitFor(() =>
            expect(posts).toEqual([
              "claim",
              "release",
              "add",
              "claim",
              "settle",
            ]),
          );
          expect(view.sends).toEqual([
            premier.text,
            `${premier.text}\nJe relance`,
          ]);
        } else {
          const remove = await view.findByRole("button", {
            name: /Retirer|Remove/,
          });
          expect(view.retry()).toBeNull();
          fireEvent.click(remove);
          await waitFor(() => expect(view.retry()).not.toBeNull());
          expect(posts).toEqual(["claim", "release"]);
          expect(view.sends).toEqual([premier.text]);
        }
      } finally {
        act(() => network(true));
        release.resolve();
        read.resolve();
        restore();
      }
    });
  }
}

for (const gateway of [true, false]) {
  test(`restitution tardive après ${gateway ? "504" : "coupure"} : une lecture vide ne permet ni relance ni dépassement`, async () => {
    const { client, failures, posts, reads, releases, giveBack, restore } =
      fileDuPremierMessage(true);
    failures.gateway = gateway;
    failures.release = !gateway;
    const key = channelQueueQueryOptions("c1").queryKey;
    try {
      const view = ouvrirFil(client, true);
      await waitFor(() => expect(reads).toEqual([[premier.id], []]));
      await settleReactWork();
      expect(view.retry()).toBeNull();
      await waitFor(() => expect(releases).toEqual(["prise-1", "prise-1"]));
      if (gateway) {
        await type(view.container, "La suite");
        await waitFor(() => expect(posts).toContain("add"));
        await waitFor(() => expect(reads.at(-1)).toEqual(["ligne-2"]));
        await settleReactWork();
        expect(view.sends).toEqual([premier.text]);
      }
      // Même si la restitution déclenche une notification, pas de boucle
      // de restitution quand la passerelle ne livre toujours pas l'accusé.
      await act(async () => client.invalidateQueries({ queryKey: key }));
      await settleReactWork();
      expect(releases).toEqual(["prise-1", "prise-1"]);
      expect(view.retry()).toBeNull();
      giveBack();
      await act(async () => client.invalidateQueries({ queryKey: key }));
      if (gateway) {
        await waitFor(() => expect(posts.at(-1)).toBe("settle"));
        expect(view.sends).toEqual([premier.text, `${premier.text}\nLa suite`]);
      } else {
        await view.findByRole("button", { name: /Retirer|Remove/ });
        expect(view.retry()).toBeNull();
        expect(view.sends).toEqual([premier.text]);
        expect(posts).toEqual(["claim", "release", "release"]);
      }
    } finally {
      restore();
    }
  });
}

test("prise enregistrée : seule une lecture après confirmation de la restitution autorise la relance", async () => {
  const { client, failures, pause, releases, reads, restore } =
    fileDuPremierMessage(true);
  failures.gateway = true;
  const retry = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  pause.retry = retry.promise;
  try {
    const view = ouvrirFil(client, true);
    await waitFor(() => expect(releases).toEqual(["prise-1", "prise-1"]));
    expect(reads).toEqual([[premier.id], []]);
    expect(view.retry()).toBeNull();
    failures.gateway = false;
    pause.read = read.promise;
    await act(async () => retry.resolve());
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(view.retry()).toBeNull();
    await act(async () => read.resolve());
    await waitFor(() => expect(view.retry()).not.toBeNull());
    expect(view.sends).toEqual([premier.text]);
    expect(releases).toEqual(["prise-1", "prise-1"]);
  } finally {
    retry.resolve();
    read.resolve();
    restore();
  }
});

test("une restitution incertaine ne bloque pas la file relue sous le compte suivant", async () => {
  const { client, observe, failures, releases, restore } =
    fileDuPremierMessage(true);
  failures.gateway = true;
  try {
    const { result } = observe();
    await waitFor(() => expect(result.current?.messages).toHaveLength(1));
    const key = channelQueueQueryOptions("c1").queryKey;
    await act(async () => {
      const claim = await result.current?.claim();
      if (!claim) throw new Error("Prise attendue");
      await result.current?.finish(claim, false);
    });
    await waitFor(() => expect(releases).toEqual(["prise-1", "prise-1"]));
    expect(result.current?.reconciling).toBe(true);
    forgetOfflineOutbox();
    await act(async () => client.invalidateQueries({ queryKey: key }));
    await waitFor(() => expect(result.current?.reconciling).toBe(false));
    expect(client.getQueryData(key)?.messages).toEqual([]);
    expect(releases).toEqual(["prise-1", "prise-1"]);
  } finally {
    restore();
  }
});

test("une prise reçue après la déconnexion ne touche plus la file de la session suivante", async () => {
  const { client, observe, posts, restore, pause } = fileDuPremierMessage();
  const response = Promise.withResolvers<void>();
  pause.claim = response.promise;
  try {
    const { result } = observe();
    await waitFor(() => expect(result.current?.messages).toHaveLength(1));
    const claim = result.current?.claim();
    await waitFor(() => expect(posts).toEqual(["claim"]));
    forgetOfflineOutbox();
    response.resolve();
    expect(await claim).toBeNull();
    expect(
      client.getQueryData(channelQueueQueryOptions("c1").queryKey)?.messages,
    ).toEqual([premier]);
  } finally {
    response.resolve();
    restore();
  }
});

test("un envoi raté rend la prise au serveur, et l'onglet ne la reprend pas avant le tour suivant", async () => {
  const claim: ClaimWire = { messageId: "prise-2", messages: [] };
  let claims = 0;
  const { queue, finished } = fakeQueue({
    messages: [waiting("q1", "Raté")],
    claim: async () => {
      claims += 1;
      return claim;
    },
  });
  render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={async () => {
        throw new Error("Le serveur ne répond pas.");
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await waitFor(() => expect(finished).toEqual([["prise-2", false]]));
  await act(async () => {
    await settleReactWork();
  });
  expect(claims).toBe(1);
});

test("une pièce jointe gardée reprend la forme que la zone de saisie lui donne", () => {
  expect(queuedAttachment(FILE)).toEqual({
    id: FILE.id,
    type: "document",
    source: {
      type: "url",
      value: attachmentUrl(FILE.id),
      mimeType: "application/pdf",
    },
    filename: "note.pdf",
    size: 3,
    status: "ready",
    metadata: { attachmentId: FILE.id, filename: "note.pdf" },
  });
});

test("après un envoi raté, ce que la personne écrit se met derrière ce qui attend, et tout repart dans l'ordre", async () => {
  let claims = 0;
  let fail = true;
  const sent: ComposerDraft[] = [];
  const { queue, calls, finished } = fakeQueue({
    messages: [waiting("q1", "Raté")],
    claim: async () => {
      claims += 1;
      const messageId = `prise-${claims}`;
      return { messageId, messages: [] };
    },
  });
  const view = (current: ServerQueue) => (
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={async (draft) => {
        if (fail) throw new Error("Le serveur ne répond pas.");
        sent.push(draft);
      }}
      queueWhileBusy
      serverQueue={current}
    />
  );
  const { container, rerender } = render(view(queue));
  await waitFor(() => expect(finished).toEqual([["prise-1", false]]));
  fail = false;
  // Aucun tour : sans la file, ce message partirait seul, avant « Raté ».
  await type(container, "Je relance");
  await waitFor(() => expect(calls.added).toHaveLength(1));
  expect(calls.added[0]?.text).toBe("Je relance");
  expect(sent).toHaveLength(0);
  // Le serveur le garde derrière ; la relecture le montre, et l'onglet reprend tout.
  rerender(
    view({
      ...queue,
      messages: [waiting("q1", "Raté"), waiting("q2", "Je relance")],
    }),
  );
  await waitFor(() =>
    expect(finished).toEqual([
      ["prise-1", false],
      ["prise-2", true],
    ]),
  );
  expect(sent).toHaveLength(1);
});

test("Retirer un message déjà parti : le refus du serveur est dit", async () => {
  const { queue } = fakeQueue({
    working: true,
    messages: [waiting("q1", "Parti entre-temps")],
    remove: async () => {
      throw new Error("Ce message est déjà parti.");
    },
  });
  const { container, getAllByRole } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  const [first] = getAllByRole("button", { name: /Retirer|Remove/ });
  fireEvent.click(first as HTMLElement);
  await waitFor(() =>
    expect(
      Array.from(container.querySelectorAll('[role="alert"]')).map(
        (alert) => alert.textContent,
      ),
    ).toContain("Ce message est déjà parti."),
  );
});

test("un refus dit pendant un tour s'efface quand le tour finit", async () => {
  const { queue } = fakeQueue({
    add: async () => {
      throw new Error("10 messages attendent déjà.");
    },
  });
  const view = (pending: boolean) => (
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending={pending}
      queueWhileBusy
      serverQueue={queue}
    />
  );
  const { container, rerender } = render(view(true));
  await type(container, "Encore un");
  const alerts = () =>
    Array.from(container.querySelectorAll('[role="alert"]')).map(
      (alert) => alert.textContent,
    );
  await waitFor(() =>
    expect(alerts()).toContain("10 messages attendent déjà."),
  );
  rerender(view(false));
  await waitFor(() =>
    expect(alerts()).not.toContain("10 messages attendent déjà."),
  );
});

test("le tour de l'onglet bat toutes les 30 secondes jusqu'à ce qu'on l'arrête", () => {
  const timers: { run?: () => void; ms?: number; stopped: unknown[] } = {
    stopped: [],
  };
  let beats = 0;
  const stop = beatTurn(
    () => {
      beats += 1;
    },
    {
      every: (run, ms) => {
        timers.run = run;
        timers.ms = ms;
        return "minuteur";
      },
      stop: (handle) => {
        timers.stopped.push(handle);
      },
    },
  );
  expect(timers.ms).toBe(TAB_TURN_HEARTBEAT_MS);
  expect(TAB_TURN_HEARTBEAT_MS).toBe(30_000);
  timers.run?.();
  timers.run?.();
  expect(beats).toBe(2);
  expect(timers.stopped).toEqual([]);
  stop();
  expect(timers.stopped).toEqual(["minuteur"]);
});

test("les signaux du tour de l'onglet partent dans l'ordre, sous le nom du tour, un battement en attente à la fois", async () => {
  const sent: string[] = [];
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];
  /** Chaque signal attend sa réponse, que le test donne quand il veut. */
  const held = (said: string) => {
    sent.push(said);
    return new Promise<void>((resolve, reject) =>
      answers.push({ resolve, reject }),
    );
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const answer = async () => {
    answers.shift()?.resolve();
    await flush();
  };
  let beat: (() => void) | undefined;
  let stopped = 0;
  const turns = ["t1", "t2"];
  const signals = tabTurnSignals(
    {
      busy: (channelId, busy, turn) =>
        held(`${channelId} ${busy ? "travaille" : "a fini"} ${turn}`),
      alive: (channelId, turn) => held(`${channelId} bat ${turn}`),
      leave: (channelId, turn) => held(`${channelId} s'en va ${turn}`),
    },
    {
      newTurn: () => turns.shift() as string,
      beat: (run) => {
        beat = run;
        return () => {
          stopped += 1;
        };
      },
    },
  );

  signals.start("c1");
  await flush();
  expect(sent).toEqual(["c1 travaille t1"]);
  // « Travaille » n'a pas encore sa réponse : le battement et « a fini » l'attendent.
  beat?.();
  beat?.();
  signals.end();
  expect(stopped).toBe(1);
  await flush();
  expect(sent).toEqual(["c1 travaille t1"]);
  await answer();
  // Un seul des deux battements part : le second redisait le premier, qui attendait encore.
  expect(sent).toEqual(["c1 travaille t1", "c1 bat t1"]);
  await answer();
  expect(sent).toEqual(["c1 travaille t1", "c1 bat t1", "c1 a fini t1"]);

  // Le tour suivant a son propre nom, et part après la réponse à « a fini » du précédent.
  signals.start("c2");
  await flush();
  expect(sent).toHaveLength(3);
  await answer();
  expect(sent.at(-1)).toBe("c2 travaille t2");
  signals.end();
  // « Travaille » échoue : « a fini » part quand même, après lui.
  answers.shift()?.reject(new Error("réseau"));
  await flush();
  expect(sent.at(-1)).toBe("c2 a fini t2");
  expect(sent).toHaveLength(5);

  // Le prochain tour, son battement et sa fin attendent encore « a fini ».
  turns.push("t3");
  signals.start("c3");
  beat?.();
  signals.end();
  forgetOfflineOutbox();
  await answer();
  expect(sent).toHaveLength(5);
});

test("#1910 : la page qui s'en va en plein tour le dit tout de suite, sans attendre les signaux d'avant", async () => {
  const sent: string[] = [];
  const reponses: (() => void)[] = [];
  const attendre = () => new Promise((resolve) => setTimeout(resolve, 0));
  const signals = tabTurnSignals(
    {
      // Chaque signal attend sa réponse : la file des signaux est bloquée jusque-là.
      busy: (channelId, busy, turn) => {
        sent.push(`${channelId} ${busy ? "travaille" : "a fini"} ${turn}`);
        return new Promise<void>((resolve) => reponses.push(resolve));
      },
      alive: async () => undefined,
      leave: async (channelId, turn) => {
        sent.push(`${channelId} s'en va ${turn}`);
        throw new Error("page fermée");
      },
    },
    { newTurn: () => "t1", beat: () => () => {} },
  );
  const partir = () => window.dispatchEvent(new Event("pagehide"));
  // Hors d'un tour, une page qui s'en va n'a rien à dire.
  partir();
  expect(sent).toEqual([]);
  signals.start("c1");
  await attendre();
  partir();
  expect(sent).toEqual(["c1 travaille t1", "c1 s'en va t1"]);
  // Le tour vient de finir : « a fini » peut encore être coupé par le départ, qui le redit.
  signals.end();
  reponses.shift()?.();
  await attendre();
  partir();
  expect(sent.slice(2)).toEqual(["c1 a fini t1", "c1 s'en va t1"]);
  // « A fini » a sa réponse : l'écoute s'arrête.
  reponses.shift()?.();
  await attendre();
  partir();
  expect(sent).toHaveLength(4);
});

test("l'écran relit la file pendant un tour ou une prise à confirmer, et pas au-delà", () => {
  const interval = channelQueueQueryOptions("c1").refetchInterval;
  if (typeof interval !== "function") throw new Error("relecture fixe");
  const at = (
    working: boolean | undefined,
    messages: QueuedMessageWire[] = [],
  ) =>
    interval({
      state: {
        data: working === undefined ? undefined : { messages, working },
      },
    } as Parameters<typeof interval>[0]);
  expect(at(true)).toBe(QUEUE_REREAD_WHILE_WORKING_MS);
  // Moins que les 30 secondes après lesquelles le serveur prendrait la file à la place de l'onglet.
  expect(QUEUE_REREAD_WHILE_WORKING_MS).toBeLessThan(30_000);
  expect(at(false, [{ ...premier, state: "sent" }])).toBe(
    QUEUE_REREAD_WHILE_WORKING_MS,
  );
  expect(at(false, [premier])).toBe(false);
  expect(at(false)).toBe(false);
  expect(at(undefined)).toBe(false);
});

/** La WebSocket du navigateur, tenue pour que le test parle à la place du serveur. */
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

test("au retour de la WebSocket, et sur une resynchronisation, l'écran relit la file", async () => {
  const originalSocket = globalThis.WebSocket;
  SocketDuServeur.ouvertes = [];
  globalThis.WebSocket = SocketDuServeur as unknown as typeof WebSocket;
  try {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const key = channelKeys.queue("c1");
    const relue = () => queryClient.getQueryState(key)?.isInvalidated;
    queryClient.setQueryData(key, { messages: [], working: true });
    function Page() {
      useChannelEvents();
      return null;
    }
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(SocketDuServeur.ouvertes).toHaveLength(1));
    const socket = SocketDuServeur.ouvertes[0] as SocketDuServeur;
    expect(relue()).toBe(false);
    act(() => socket.onopen?.(new Event("open")));
    expect(relue()).toBe(true);

    queryClient.setQueryData(key, { messages: [], working: true });
    expect(relue()).toBe(false);
    act(() => socket.dit({ resync: true }));
    expect(relue()).toBe(true);
  } finally {
    globalThis.WebSocket = originalSocket;
  }
});

test.each(["protégée", "ordinaire"])(
  "#1127 : reprendre dans cet onglet avant la file serveur %s",
  async (mode) => {
    const protectedQueue = mode === "protégée";
    const claims: (string | undefined)[] = [];
    const { queue } = fakeQueue({
      messages: [waiting("s", "Serveur")],
      ...(protectedQueue && { confirmation: "s" }),
      claim: async (token) => {
        claims.push(token);
        return null;
      },
    });
    const starts: string[] = [];
    try {
      network(false);
      const { container, getByRole, findByRole } = render(
        <ConversationView
          channelId="reprise"
          messages={[]}
          queueWhileBusy
          serverQueue={queue}
          onSubmit={async (draft) => {
            starts.push(draft.text);
            if (starts.length < 3) throw new Error("Indisponible");
          }}
        />,
      );
      await type(container, "Local");
      await act(async () => network(true));
      expect(starts).toEqual(["Local"]);
      expect(claims).toEqual([]);
      const box = getByRole("textbox");
      await act(async () => {
        await userEvent
          .setup({ document: container.ownerDocument })
          .type(box, "Brouillon");
      });
      const retry = () =>
        findByRole("button", { name: "Send messages from this tab" });
      const confirm = () =>
        getByRole("button", { name: "Send waiting messages" });
      if (protectedQueue) fireEvent.click(confirm());
      expect(claims).toEqual([]);
      fireEvent.click(await retry());
      await retry();
      expect(starts).toEqual(["Local", "Local"]);
      expect(claims).toEqual([]);
      expect(container.textContent).toMatch(/Local.*Serveur/);
      await act(async () => {
        fireEvent.click(await retry());
      });
      if (protectedQueue) {
        expect(claims).toEqual([]);
        fireEvent.click(confirm());
      }
      expect(starts).toEqual(["Local", "Local", "Local"]);
      expect(claims).toEqual([protectedQueue ? "s" : undefined]);
      expect(box.textContent).toBe("Brouillon");
    } finally {
      network(true);
      forgetOfflineOutbox();
    }
  },
);

test.each(["même session", "déconnexion", "autre question"])(
  "#1127 : confirmation locale après fermeture de la question (%s)",
  async (mode) => {
    const id = "reprise-question";
    const starts: ComposerDraft[] = [];
    const message = {
      ...waiting("r", "Mardi"),
      questionId: "q",
      questionClosed: true,
    };
    giveBackFailedSend(id, [message], async () => [], outboxSession());
    try {
      const { getByRole, queryByRole } = render(
        <ConversationView
          channelId={id}
          queueWhileBusy
          messages={[]}
          questionId={mode === "autre question" ? "q2" : undefined}
          watchAnswer={() => ({ check: () => {}, unsubscribe: () => {} })}
          onSubmit={async (draft) => {
            starts.push(draft);
          }}
        />,
      );
      expect(starts).toHaveLength(0);
      const button = { name: "Send messages from this tab" };
      if (mode === "autre question") {
        expect(queryByRole("button", button)).toBeNull();
        return;
      }
      const retry = getByRole("button", button);
      if (mode === "déconnexion") forgetOfflineOutbox();
      await act(async () => {
        fireEvent.click(retry);
      });
      if (mode === "déconnexion") expect(starts).toHaveLength(0);
      else {
        expect(starts.map((draft) => draft.text)).toEqual(["Mardi"]);
        expect(starts[0]?.checkConfirmedAnswer).toBeFunction();
      }
    } finally {
      forgetOfflineOutbox();
    }
  },
);
