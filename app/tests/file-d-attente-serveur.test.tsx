// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type QueuedMessageWire,
  TAB_TURN_HEARTBEAT_MS,
} from "@openbot/shared/file-d-attente";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { QueuedMessage } from "@/components/channels/composer/queue";
import {
  beatTurn,
  claimedDraft,
  queuedAttachment,
  type ServerClaim,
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
    finish: async (messageId, settled) => {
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
  const claim: ServerClaim = {
    messageId: "prise-1",
    draft: claimedDraft({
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
    }),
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
      if (path === base) {
        reads.push(messages.map((message) => message.id));
        return NativeResponse.json({ messages, working: false });
      }
      if (!path.startsWith(`${base}/`)) return previous(input, init);
      if (init?.method !== "POST") throw new Error("POST attendu");
      const action = path.slice(base.length + 1);
      posts.push(action);
      if (action === "claim") {
        if (messages.length === 0)
          return NativeResponse.json({ claimed: null });
        messages = [];
        return NativeResponse.json({
          claimed: {
            messageId: "prise-1",
            messages: [{ ...premier, state: "sent" }],
          },
        });
      }
      if (action === "release" && !recorded) messages = [premier];
      return new NativeResponse(null, { status: 204 });
    },
    { preconnect: previous.preconnect },
  ) as typeof fetch;
  return {
    client,
    posts,
    reads,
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
  const { client, observe, restore } = fileDuPremierMessage();
  try {
    const { result } = observe();
    await waitFor(() => expect(result.current?.messages).toHaveLength(1));
    const key = channelQueueQueryOptions("c1").queryKey;
    // Un ajout concurrent est déjà visible à la réception de la prise.
    const autre = { ...premier, id: "ligne-2", attachments: [] };
    const avant = { messages: [premier, autre], working: false };
    const retard = Promise.withResolvers<void>();
    await act(async () => {
      client.setQueryData(key, avant);
      const lecture = client
        .fetchQuery({
          queryKey: key,
          queryFn: async () => {
            await retard.promise;
            return avant;
          },
        })
        .catch(() => undefined);
      await result.current?.claim();
      retard.resolve();
      await lecture;
    });
    await waitFor(() =>
      expect(result.current?.messages.map((m) => m.id)).toEqual([autre.id]),
    );
  } finally {
    restore();
  }
});

for (const recorded of [false, true]) {
  test(`après une coupure, la file est relue si le message ${recorded ? "est" : "n'est pas"} dans l'historique`, async () => {
    const { observe, reads, posts, restore } = fileDuPremierMessage(recorded);
    try {
      const { result } = observe();
      await waitFor(() => expect(result.current?.messages).toHaveLength(1));
      await act(async () => {
        await result.current?.claim();
      });
      await waitFor(() => expect(result.current?.messages).toHaveLength(0));
      await act(async () => {
        await result.current?.finish("prise-1", false);
      });
      await waitFor(() =>
        expect(result.current?.messages).toHaveLength(recorded ? 0 : 1),
      );
      expect(posts).toEqual(["claim", "release"]);
      expect(reads).toEqual([[premier.id], recorded ? [] : [premier.id]]);
    } finally {
      restore();
    }
  });
}

test("un envoi raté rend la prise au serveur, et l'onglet ne la reprend pas avant le tour suivant", async () => {
  const claim: ServerClaim = {
    messageId: "prise-2",
    draft: claimedDraft({ messageId: "prise-2", messages: [] }),
  };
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
      return { messageId, draft: claimedDraft({ messageId, messages: [] }) };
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
});

test("l'écran relit la file tant que le serveur sait un tour en cours, et pas au-delà", () => {
  const interval = channelQueueQueryOptions("c1").refetchInterval;
  if (typeof interval !== "function") throw new Error("relecture fixe");
  const at = (working: boolean | undefined) =>
    interval({
      state: {
        data: working === undefined ? undefined : { messages: [], working },
      },
    } as Parameters<typeof interval>[0]);
  expect(at(true)).toBe(QUEUE_REREAD_WHILE_WORKING_MS);
  // Moins que les 30 secondes après lesquelles le serveur prendrait la file à la place de l'onglet.
  expect(QUEUE_REREAD_WHILE_WORKING_MS).toBeLessThan(30_000);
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
