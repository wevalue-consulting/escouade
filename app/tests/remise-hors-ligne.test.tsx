// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MAX_QUEUED_TEXT,
  type QueuedMessageWire,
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
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import {
  forgetOfflineOutbox,
  leaveOffline,
  outboxSession,
} from "@/components/channels/composer/offline-outbox";
import type { QueuedMessage } from "@/components/channels/composer/queue";
import { useServerQueue } from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { useStartChannel } from "@/lib/channels/start";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2116) : un message écrit hors ligne n'est jamais perdu sans que la personne le sache, et ne
 * part qu'une fois.
 *
 * La vue et sa file (`useServerQueue`) sont réelles. Le serveur est joué à la frontière HTTP, avec la
 * règle que `server/tests/file-d-attente.integration.test.ts` prouve en base : un identifiant déjà
 * reçu n'ajoute rien, même si son message est parti depuis.
 */

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;
let client: QueryClient;

type Post = { id: string; text: string };
const server = {
  rows: [] as QueuedMessageWire[],
  seen: new Set<string>(),
  /** Les identifiants retirés, même jamais reçus. */
  withdrawn: new Set<string>(),
  /** Les prochains retraits restent sans réponse. */
  removalsDown: 0,
  working: false,
  /** Chaque ajout reçu, dans l'ordre, refusé ou non. */
  posts: [] as Post[],
  removed: [] as string[],
  claims: 0,
  /** Ce que devient la réponse du prochain ajout : perdue, perdue alors que le message
   * est déjà parti au collègue IA, une panne, ou un refus. */
  answer: [] as ("lost" | "gone" | "down" | Response)[],
  /** Le serveur ne connaît pas (encore) la file de cette conversation. */
  noQueue: false,
  /** La file ne se relit pas : seul l'accusé de la remise dit que le message est arrivé. */
  unreadable: false,
  /** Retient la réponse d'un retrait. */
  removal: undefined as Promise<void> | undefined,
};
const refusal = (status: number, code: string) =>
  NativeResponse.json(
    { error: "Refused.", code, params: { limit: 10 } },
    {
      status,
    },
  );

/** Ce que la conversation a fait partir, avec l'identifiant de la prise s'il y en a une. */
let runs: ComposerDraft[] = [];
/** Quand elle est posée, un envoi de la conversation échoue. */
let runsFail = false;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const base = "/api/channels/c1/queue";
      if (!path.startsWith(base) || server.noQueue)
        return NativeResponse.json({}, { status: 404 });
      if (!navigator.onLine) throw new TypeError("Failed to fetch");
      if (init?.method === "DELETE") {
        const id = path.slice(base.length + 1);
        server.removed.push(id);
        await server.removal;
        if (server.removalsDown-- > 0)
          return new NativeResponse("", { status: 502 });
        const waits = server.rows.some((row) => row.id === id);
        const again = server.withdrawn.has(id);
        if (!waits && !again && server.seen.has(id))
          return refusal(409, "queue.already_sent");
        server.withdrawn.add(id);
        if (!waits && !again && !server.seen.has(id)) {
          server.seen.add(id);
          return refusal(404, "queue.not_found");
        }
        server.rows = server.rows.filter((row) => row.id !== id);
        return new NativeResponse(null, { status: 204 });
      }
      if (path === `${base}/claim`) {
        const messages = server.working ? [] : server.rows.splice(0);
        if (messages.length === 0)
          return NativeResponse.json({ claimed: null });
        server.claims += 1;
        return NativeResponse.json({
          claimed: { messageId: `prise-${server.claims}`, messages },
        });
      }
      if (path !== base) return new NativeResponse(null, { status: 204 });
      if (init?.method !== "POST" && server.unreadable)
        return new NativeResponse("", { status: 503 });
      if (init?.method !== "POST")
        return NativeResponse.json({
          messages: server.rows,
          working: server.working,
        });
      const post = JSON.parse(String(init.body)) as Post;
      server.posts.push({ id: post.id, text: post.text });
      const answer = server.answer.shift();
      if (answer === "down") return new NativeResponse("", { status: 502 });
      if (answer instanceof NativeResponse) return answer;
      const known = server.rows.find((row) => row.id === post.id);
      const message: QueuedMessageWire | null = server.seen.has(post.id)
        ? (known ?? null)
        : {
            id: post.id,
            text: post.text,
            commandIds: [],
            attachments: [],
            state: "pending",
            createdAt: "2026-12-24T00:00:00.000Z",
          };
      if (message && !known) server.rows.push(message);
      server.seen.add(post.id);
      if (answer === "gone") server.rows = [];
      if (answer === "lost" || answer === "gone")
        throw new TypeError("Failed to fetch");
      return NativeResponse.json({ message });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
beforeEach(() => {
  forgetOfflineOutbox();
  Object.assign(server, {
    rows: [],
    seen: new Set(),
    withdrawn: new Set(),
    removalsDown: 0,
    working: false,
    posts: [],
    removed: [],
    claims: 0,
    answer: [],
    noQueue: false,
    unreadable: false,
    removal: undefined,
  });
  runs = [];
  runsFail = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  forgetOfflineOutbox();
  client.clear();
  network(true);
  // Sans abonné, TanStack Query n'entend pas `online` : il le resterait pour les fichiers suivants.
  onlineManager.setOnline(true);
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Le réseau tombe ou revient, comme le navigateur le dit. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function Fil({ questionId }: { questionId?: string }) {
  const queue = useServerQueue("c1", "fil", true);
  return (
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={async (draft) => {
        runs.push(draft);
        if (runsFail) throw new Error("Indisponible");
      }}
      questionId={questionId}
      queueWhileBusy
      {...(queue ? { serverQueue: queue } : {})}
    />
  );
}
const page = (screen: React.ReactNode) => (
  <QueryClientProvider client={client}>{screen}</QueryClientProvider>
);

/** Ouvre la conversation, et attend qu'elle ait lu la file du serveur. */
async function open() {
  const view = render(page(<Fil />));
  await waitFor(() =>
    expect(client.getQueryCache().getAll()[0]?.state.status).toBe("success"),
  );
  await settleReactWork();
  return view;
}
type View = ReturnType<typeof render>;

async function write(view: View, words: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(view.getByRole("textbox", { name: "Message" }), words);
  fireEvent.submit(view.container.querySelector("form") as HTMLFormElement);
  await settleReactWork();
}
async function writeOffline(view: View, words: string) {
  act(() => network(false));
  await write(view, words);
  await view.findByText(words);
}

/** Recharger ou fermer la page : pose-t-elle la question ? */
function asksBeforeLeaving() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
const states = (view: View) =>
  view.queryAllByText(/^(Not sent yet|Queued)/).map((each) => each.textContent);
const BANNER = /Your messages haven't been sent yet/;

test("réseau revenu en plein tour : remis au serveur tout de suite, puis envoyé une seule fois à la fin du tour", async () => {
  server.working = true;
  const view = await open();
  expect(asksBeforeLeaving()).toBe(false);
  await writeOffline(view, "Note du comité");
  expect(states(view)).toEqual(["Not sent yet"]);
  expect(asksBeforeLeaving()).toBe(true);
  expect(server.posts).toHaveLength(0);

  await act(async () => network(true));
  await waitFor(() => expect(states(view)).toEqual(["Queued"]));
  expect(server.posts).toHaveLength(1);
  expect(server.rows.map((row) => row.id)).toEqual([server.posts[0]?.id]);
  expect(view.queryByText(BANNER)).toBeNull();
  // Il est au serveur : recharger ne perd plus rien, et rien n'est demandé.
  expect(asksBeforeLeaving()).toBe(false);
  expect(runs).toHaveLength(0);

  server.working = false;
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.text).toBe("Note du comité");
  expect(runs[0]?.messageId).toBe("prise-1");
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(server.posts).toHaveLength(1);
});

test("conversation libre : il passe aussi par le serveur, et part une fois, comme un message ordinaire", async () => {
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.messageId).toBe("prise-1");
  // #1125 : une question arrivée pendant la coupure ne reçoit pas ce message pour réponse.
  expect(runs[0]?.ordinaryLocalMessage).toBe(true);
  await settleReactWork();
  expect(states(view)).toEqual([]);
  expect(runs).toHaveLength(1);
});

test("un message écrit en ligne, pris dans la file du serveur, peut toujours répondre à une question", async () => {
  server.rows.push({
    id: "en-ligne",
    text: "Mardi",
    commandIds: [],
    attachments: [],
    state: "pending",
    createdAt: "2026-12-24T00:00:00.000Z",
  });
  await open();
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs.map((run) => run.ordinaryLocalMessage)).toEqual([undefined]);
});

test("l'accusé de réception se perd : redemandé sous le même identifiant, il ne part qu'une fois", async () => {
  server.working = true;
  server.answer = ["lost"];
  const view = await open();
  server.unreadable = true;
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  // Personne ne sait encore s'il est arrivé.
  expect(states(view)).toEqual(["Not sent yet"]);
  expect(asksBeforeLeaving()).toBe(true);
  await waitFor(() => expect(states(view)).toEqual(["Queued"]), {
    timeout: 4000,
  });
  expect(new Set(server.posts.map((post) => post.id)).size).toBe(1);
  expect(server.posts).toHaveLength(2);
  expect(server.rows).toHaveLength(1);
  server.working = false;
  server.unreadable = false;
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(runs).toHaveLength(1));
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("l'accusé se perd et le serveur l'a déjà fait partir : il quitte l'écran sans repartir", async () => {
  server.answer = ["gone"];
  server.working = true;
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  await waitFor(() => expect(server.posts).toHaveLength(2), { timeout: 4000 });
  await settleReactWork();
  expect(states(view)).toEqual([]);
  expect(asksBeforeLeaving()).toBe(false);
  expect(server.rows).toHaveLength(0);
  expect(runs).toHaveLength(0);
});

test("vu dans la file du serveur, il est accepté sans attendre l'accusé perdu, et n'a qu'une bulle", async () => {
  server.answer = ["lost"];
  server.working = true;
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  await act(async () => {
    await client.invalidateQueries();
  });
  expect(states(view)).toEqual(["Queued"]);
  expect(view.getAllByText("Note du comité")).toHaveLength(1);
  expect(asksBeforeLeaving()).toBe(false);
});

test("réseau revenu, serveur muet : le bandeau reste, et la page demande avant de partir", async () => {
  // Une panne, puis un intermédiaire qui répond à sa place : ni l'une ni l'autre n'est son accord.
  server.answer = ["down", NativeResponse.json({ ok: true })];
  server.working = true;
  const view = await open();
  await writeOffline(view, "Note du comité");
  expect(view.getByText(/You're offline/)).toBeTruthy();
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  expect(view.getByText(BANNER).closest('[role="status"]')).toBeTruthy();
  expect(asksBeforeLeaving()).toBe(true);
  await settleReactWork();
  // Pas de rafale contre un serveur en panne.
  expect(server.posts).toHaveLength(1);
  // Le réseau qui revient encore n'attend pas la fin du délai.
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(2), { timeout: 500 });
  await waitFor(() => expect(server.rows).toHaveLength(1), { timeout: 4000 });
  await waitFor(() => expect(view.queryByText(BANNER)).toBeNull());
});

test("deux messages hors ligne et un troisième écrit pendant la remise partent dans l'ordre, en une fois", async () => {
  server.answer = ["down"];
  const view = await open();
  await writeOffline(view, "Un");
  await writeOffline(view, "Deux");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  await write(view, "Trois");
  expect(runs).toHaveLength(0);
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 4000 });
  expect(runs[0]?.text).toBe("Un\nDeux\nTrois");
  expect(server.posts.map((post) => post.text)).toEqual([
    "Un",
    "Un",
    "Deux",
    "Trois",
  ]);
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("conversation quittée : la page demande encore, et le message part une fois au retour du réseau", async () => {
  const view = await open();
  await writeOffline(view, "Note du comité");
  view.rerender(page(<p>Ailleurs</p>));
  await settleReactWork();
  expect(asksBeforeLeaving()).toBe(true);
  server.answer = ["lost"];
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  expect(asksBeforeLeaving()).toBe(true);
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 4000 });
  expect(asksBeforeLeaving()).toBe(false);
  expect(new Set(server.posts.map((post) => post.id)).size).toBe(1);
  await settleReactWork();
  expect(runs).toHaveLength(1);
});

test("rouverte pendant une remise sans réponse, la conversation ne l'envoie pas par un autre chemin", async () => {
  const view = await open();
  await writeOffline(view, "Note du comité");
  view.rerender(page(<p>Ailleurs</p>));
  await settleReactWork();
  server.answer = ["lost"];
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  // La file du serveur n'est pas encore lue à la réouverture.
  client.clear();
  server.noQueue = true;
  view.rerender(page(<Fil />));
  await view.findByText("Note du comité");
  await settleReactWork();
  expect(runs).toHaveLength(0);
  server.noQueue = false;
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 4000 });
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(new Set(server.posts.map((post) => post.id)).size).toBe(1);
});

test("rouverte puis quittée avant d'avoir relu la file, elle remet encore sous le même identifiant", async () => {
  const view = await open();
  await writeOffline(view, "Note du comité");
  view.rerender(page(<p>Ailleurs</p>));
  server.answer = ["lost", "lost"];
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  client.clear();
  server.noQueue = true;
  view.rerender(page(<Fil />));
  await view.findByText("Note du comité");
  server.noQueue = false;
  view.rerender(page(<p>Ailleurs</p>));
  await act(async () => network(true));
  await waitFor(() => expect(runs).toHaveLength(1), { timeout: 4500 });
  await settleReactWork();
  expect(runs[0]?.messageId).toBe("prise-1");
  expect(runs).toHaveLength(1);
  expect(new Set(server.posts.map((post) => post.id)).size).toBe(1);
});

test("un refus du serveur est dit et n'est pas redemandé : la personne envoie elle-même, une fois", async () => {
  server.answer = [refusal(400, "queue.too_long")];
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await view.findByRole("alert");
  await settleReactWork();
  expect(server.posts).toHaveLength(1);
  expect(states(view)).toEqual(["Not sent yet"]);
  // Le bandeau promet un départ : pas ici.
  expect(view.queryByText(BANNER)).toBeNull();
  expect(asksBeforeLeaving()).toBe(true);
  fireEvent.click(
    await view.findByRole("button", { name: "Send messages from this tab" }),
  );
  await waitFor(() => expect(runs).toHaveLength(1));
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(asksBeforeLeaving()).toBe(false);
});

test("file du serveur pleine : elle part d'abord, puis le message y va", async () => {
  server.rows.push({
    id: "attendait",
    text: "Attendait",
    commandIds: [],
    attachments: [],
    state: "pending",
    createdAt: "2026-12-24T00:00:00.000Z",
  });
  server.working = true;
  server.answer = [refusal(409, "queue.full")];
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  await settleReactWork();
  expect(server.posts).toHaveLength(1);
  server.working = false;
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(runs).toHaveLength(2), { timeout: 4000 });
  expect(runs.map((draft) => draft.text)).toEqual([
    "Attendait",
    "Note du comité",
  ]);
});

const LONG = "a".repeat(MAX_QUEUED_TEXT + 1);
async function pasteOffline(view: View, words: string) {
  act(() => network(false));
  const box = view.getByRole("textbox", { name: "Message" });
  await act(async () => {
    box.textContent = words;
    fireEvent.input(box);
  });
  fireEvent.submit(view.container.querySelector("form") as HTMLFormElement);
  await settleReactWork();
}
/** Le long message par son nom : comparer 16 000 caractères à chaque essai de `waitFor` prend une seconde. */
const sentTexts = () => runs.map((draft) => draft.text.replace(LONG, "LONG"));
const freed = async () => {
  server.working = false;
  await act(async () => {
    await client.invalidateQueries();
  });
};

test("trop long pour la file du serveur, il part comme un envoi ordinaire", async () => {
  const view = await open();
  await pasteOffline(view, LONG);
  expect(states(view)).toEqual(["Not sent yet"]);
  await act(async () => network(true));
  await waitFor(() => expect(sentTexts()).toEqual(["LONG"]));
  expect(server.posts).toHaveLength(0);
});

test("un message court puis un trop long : les deux partent, dans l'ordre et sans geste", async () => {
  const view = await open();
  await writeOffline(view, "Court");
  await pasteOffline(view, LONG);
  await act(async () => network(true));
  await waitFor(() => expect(sentTexts()).toEqual(["Court", "LONG"]), {
    timeout: 1500,
  });
  await settleReactWork();
  expect(runs).toHaveLength(2);
  expect(asksBeforeLeaving()).toBe(false);
});

test("le trop long attend son tour, le bandeau le dit, et ce qui s'écrit ensuite reste derrière lui", async () => {
  server.working = true;
  const view = await open();
  await writeOffline(view, "Court");
  await pasteOffline(view, LONG);
  await act(async () => network(true));
  await waitFor(() => expect(server.rows).toHaveLength(1));
  expect(view.getByText(BANNER)).toBeTruthy();
  await write(view, "Ensuite");
  expect(runs).toHaveLength(0);
  expect(server.posts.map((post) => post.text)).toEqual(["Court"]);
  await freed();
  await waitFor(() => expect(sentTexts()).toEqual(["Court", "LONG\nEnsuite"]));
});

test("un message court puis un trop long, conversation quittée : les deux partent aussi, dans l'ordre", async () => {
  server.working = true;
  const view = await open();
  await writeOffline(view, "Court");
  await pasteOffline(view, LONG);
  view.rerender(page(<p>Ailleurs</p>));
  await settleReactWork();
  await act(async () => network(true));
  await waitFor(() => expect(server.rows).toHaveLength(1));
  await settleReactWork();
  expect(runs).toHaveLength(0);
  expect(asksBeforeLeaving()).toBe(true);
  server.working = false;
  await waitFor(() => expect(sentTexts()).toEqual(["Court", "LONG"]), {
    timeout: 4500,
  });
  await settleReactWork();
  expect(runs).toHaveLength(2);
  expect(asksBeforeLeaving()).toBe(false);
});

test("un trop long seul, conversation quittée au travail : il attend la fin du tour, puis part", async () => {
  server.working = true;
  const view = await open();
  await pasteOffline(view, LONG);
  view.rerender(page(<p>Ailleurs</p>));
  await settleReactWork();
  await act(async () => network(true));
  await settleReactWork();
  expect(runs).toHaveLength(0);
  server.working = false;
  await waitFor(() => expect(sentTexts()).toEqual(["LONG"]), {
    timeout: 4500,
  });
});

test("conversation quittée, un envoi qui échoue retient la suite pour la personne", async () => {
  runsFail = true;
  const view = await open();
  await writeOffline(view, "Court");
  await pasteOffline(view, LONG);
  view.rerender(page(<p>Ailleurs</p>));
  await act(async () => network(true));
  await waitFor(() => expect(sentTexts()).toEqual(["Court"]));
  await settleReactWork();
  await act(async () => network(true));
  await settleReactWork();
  expect(sentTexts()).toEqual(["Court"]);
  expect(asksBeforeLeaving()).toBe(true);
});

test("réponse à une question, conversation quittée : elle attend la fin du tour, puis la suite part à son tour", async () => {
  const message = (id: string, extra: Partial<QueuedMessage> = {}) => ({
    id,
    text: id,
    commandIds: [],
    attachments: [],
    ...extra,
  });
  const events: string[] = [];
  let free = false;
  network(false);
  leaveOffline(
    "quittee",
    [message("Mardi", { questionId: "q" }), message("Et le budget")],
    async (messages) => {
      events.push(`direct ${messages[0]?.id}`);
      return messages.slice(1);
    },
    false,
    outboxSession(),
    {
      handOver: async ({ id }) => {
        events.push(`remis ${id}`);
      },
      take: async () => "none",
      state: async () => {
        events.push(free ? "libre" : "au travail");
        return free ? "free" : "busy";
      },
    },
  );
  network(true);
  await settleReactWork();
  expect(events).toEqual(["au travail"]);
  free = true;
  await waitFor(
    () =>
      expect(events).toEqual([
        "au travail",
        "libre",
        "direct Mardi",
        "remis Et le budget",
      ]),
    { timeout: 4500 },
  );
  expect(asksBeforeLeaving()).toBe(false);
});

test("Retirer après un accusé perdu : le serveur le retire aussi, et rien ne part", async () => {
  server.answer = ["lost"];
  server.working = true;
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  fireEvent.click(
    view.getByRole("button", {
      name: "Remove queued message: Note du comité",
    }),
  );
  await waitFor(() => expect(view.queryByText("Note du comité")).toBeNull());
  expect(server.removed).toEqual([server.posts[0]?.id as string]);
  expect(server.rows).toHaveLength(0);
  expect(asksBeforeLeaving()).toBe(false);
  server.working = false;
  await act(async () => {
    await client.invalidateQueries();
  });
  await settleReactWork();
  expect(runs).toHaveLength(0);
  expect(server.posts).toHaveLength(1);
});

test("Retirer avant toute remise, ou après une remise jamais arrivée, le retire d'ici", async () => {
  server.working = true;
  const view = await open();
  const remove = (words: string) =>
    fireEvent.click(
      view.getByRole("button", { name: `Remove queued message: ${words}` }),
    );
  await writeOffline(view, "Jamais remis");
  remove("Jamais remis");
  expect(view.queryByText("Jamais remis")).toBeNull();
  expect(server.removed).toEqual([]);
  expect(asksBeforeLeaving()).toBe(false);

  await writeOffline(view, "Jamais arrivé");
  server.answer = ["down"];
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  const removal = Promise.withResolvers<void>();
  server.removal = removal.promise;
  remove("Jamais arrivé");
  // Le retrait est en route : la remise ne repart pas derrière lui.
  await waitFor(() => expect(server.removed).toHaveLength(1));
  await act(async () => network(true));
  await settleReactWork();
  expect(server.posts).toHaveLength(1);
  await act(async () => removal.resolve());
  await waitFor(() => expect(view.queryByText("Jamais arrivé")).toBeNull());
  expect(server.removed).toHaveLength(1);
  expect(view.queryByRole("alert")).toBeNull();
  await settleReactWork();
  expect(server.rows).toHaveLength(0);
});

/** Remet, sans réponse, puis retire. */
async function removeUncertain(view: View, first: "down" | "lost" | "gone") {
  server.answer = [first];
  server.unreadable = true;
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(server.posts).toHaveLength(1));
  const button = view.getByRole("button", {
    name: "Remove queued message: Note du comité",
  });
  return () => fireEvent.click(button);
}
const REMOVING = /Your removal is waiting for the server's answer/;

test.each(["down", "lost"] as const)(
  "Retirer, puis changer d'écran avant la réponse (remise %s) : le retrait se redemande, rien ne part",
  async (first) => {
    server.removalsDown = 1;
    const view = await open();
    (await removeUncertain(view, first))();
    await view.findByText(REMOVING);
    expect(view.queryByText("Note du comité")).toBeNull();
    view.rerender(page(<p>Ailleurs</p>));
    await waitFor(() => expect(server.withdrawn.size).toBe(1), {
      timeout: 4500,
    });
    await act(async () => network(true));
    await settleReactWork();
    expect(server.removed).toHaveLength(2);
    expect(server.rows).toHaveLength(0);
    expect(server.posts).toHaveLength(1);
    expect(runs).toHaveLength(0);
  },
);

test("Retirer hors ligne après une remise sans réponse, puis changer d'écran : au retour, retiré et jamais remis", async () => {
  const view = await open();
  const remove = await removeUncertain(view, "lost");
  act(() => network(false));
  remove();
  await view.findByText(REMOVING);
  expect(server.removed).toHaveLength(0);
  view.rerender(page(<p>Ailleurs</p>));
  await settleReactWork();
  expect(asksBeforeLeaving()).toBe(false);
  await act(async () => network(true));
  await waitFor(() => expect(server.removed).toHaveLength(1));
  await settleReactWork();
  expect(server.rows).toHaveLength(0);
  expect(server.posts).toHaveLength(1);
  expect(runs).toHaveLength(0);
});

test("Retirer un message que le serveur montre déjà, puis changer d'écran sans réponse : retiré quand même", async () => {
  server.working = true;
  const view = await open();
  await writeOffline(view, "Note du comité");
  await act(async () => network(true));
  await waitFor(() => expect(states(view)).toEqual(["Queued"]));
  server.removalsDown = 1;
  fireEvent.click(
    view.getByRole("button", {
      name: "Remove queued message: Note du comité",
    }),
  );
  await view.findByText(REMOVING);
  view.rerender(page(<p>Ailleurs</p>));
  await waitFor(() => expect(server.rows).toHaveLength(0), { timeout: 4500 });
  await settleReactWork();
  expect(runs).toHaveLength(0);
});

test("tant que le retrait n'a pas de réponse, l'onglet ne prend pas la file du serveur", async () => {
  server.working = true;
  const removal = Promise.withResolvers<void>();
  server.removal = removal.promise;
  const view = await open();
  (await removeUncertain(view, "lost"))();
  await waitFor(() => expect(server.removed).toHaveLength(1));
  server.unreadable = false;
  await freed();
  // Le temps que la vue reçoive la file relue, où le message est encore.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(server.claims).toBe(0);
  expect(view.queryByText("Note du comité")).toBeNull();
  await act(async () => removal.resolve());
  await settleReactWork();
  expect(runs).toHaveLength(0);
});

test.each(["ouverte", "quittée"])(
  "Retirer un message déjà parti le dit, conversation %s",
  async (where) => {
    const view = await open();
    const remove = await removeUncertain(view, "gone");
    server.removalsDown = where === "quittée" ? 1 : 0;
    remove();
    if (where === "quittée") {
      await view.findByText(REMOVING);
      view.rerender(page(<p>Ailleurs</p>));
      await waitFor(() => expect(server.removed).toHaveLength(2), {
        timeout: 4500,
      });
      await settleReactWork();
      view.rerender(page(<Fil />));
    }
    expect((await view.findByRole("alert")).textContent).toContain(
      "already gone to the Bot",
    );
    expect(runs).toHaveLength(0);
  },
);

test("à la déconnexion, la page ne demande plus rien et rien n'est remis", async () => {
  const view = await open();
  await writeOffline(view, "Note du comité");
  expect(asksBeforeLeaving()).toBe(true);
  act(() => forgetOfflineOutbox());
  expect(asksBeforeLeaving()).toBe(false);
  await act(async () => network(true));
  await settleReactWork();
  expect(server.posts).toHaveLength(0);
  expect(runs).toHaveLength(0);
});

test("rien n'est écrit dans le stockage du navigateur (#1098)", async () => {
  const words = "Note confidentielle";
  server.working = true;
  const view = await open();
  await writeOffline(view, words);
  const stored = () =>
    [localStorage, sessionStorage]
      .flatMap((storage) =>
        Array.from({ length: storage.length }, (_, at) => {
          const key = storage.key(at) ?? "";
          return `${key}=${storage.getItem(key)}`;
        }),
      )
      .join("\n");
  expect(stored()).not.toContain(words);
  view.rerender(page(<p>Ailleurs</p>));
  expect(stored()).not.toContain(words);
  await act(async () => network(true));
  await waitFor(() => expect(server.rows).toHaveLength(1));
  expect(stored()).not.toContain(words);
});

test("premier message d'un nouveau sujet, écrit hors ligne : la page demande jusqu'à ce qu'il parte", async () => {
  let start: ReturnType<typeof useStartChannel> | undefined;
  function Nouveau() {
    start = useStartChannel();
    return null;
  }
  const root = createRootRoute({ component: Nouveau });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(page(<RouterProvider router={router as never} />));
  await waitFor(() => expect(start).toBeDefined());
  expect(asksBeforeLeaving()).toBe(false);
  act(() => network(false));
  onlineManager.setOnline(false);
  const sent = start?.start("bot", "Note du comité").catch(() => "échec");
  await settleReactWork();
  expect(asksBeforeLeaving()).toBe(true);
  // Le serveur refuse la création : les mots reviennent à la zone de saisie, qui les garde.
  await act(async () => {
    network(true);
    onlineManager.setOnline(true);
    expect(await sent).toBe("échec");
  });
  expect(asksBeforeLeaving()).toBe(false);
});
