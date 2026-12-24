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
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { GroupChat, QueuedAnnouncer } from "@/components/channels/group-chat";
import { Toaster } from "@/components/ui/toast";
import { channelKeys } from "@/lib/channels/queries";
import { type GroupMessage, groupKeys } from "@/lib/groups";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#779) : un message, ou une réponse à une question, envoyé à un groupe hors ligne, dont
 * l'envoi échoue au retour du réseau alors que la personne a quitté le groupe. L'échec lui est dit
 * sur l'écran où elle est, avec ses mots, et le groupe les lui rend quand elle y revient. Jamais au
 * compte suivant (#1098).
 *
 * Joué à la frontière HTTP et par les évènements réseau du navigateur, comme
 * `groupe-hors-ligne.test.tsx` : au-dessus, le vrai `GroupChat`, la vraie file de TanStack Query et
 * le vrai `Toaster` de la racine.
 */

const CHANNEL = "group-left";
const NAME = "Weekend plans";
const OTHER = "group-other";
const ERRANDS = "errand-helper";
const BUDGET = "budget-buddy";
const TEXT = "Which area first on Saturday?";
const ANSWER = "From home.";
const REFUSED = "You are no longer in this group.";
const WAITING = "Waiting for the network";
const INVITATION = /Say something to Errand Helper/;

let messages: GroupMessage[] = [];
let groupSends: { text: string; agentId: string | null }[] = [];
let answers: unknown[] = [];
let questionOpen = false;
/** La question se répond dans sa carte, par morceaux, et non dans la zone de saisie. */
let inParts = false;
let refusing = false;
let refusingAnswers: boolean | undefined;
/** Le groupe est lu, mais en lecture seule. */
let readOnly = false;
let readable = true;
/** La lecture du groupe tombe en panne. */
let down = false;
/** Retenue, la réponse du serveur à un envoi n'est pas encore arrivée au navigateur. */
let held: Promise<void> = Promise.resolve();
let answerHeld: Promise<void> | undefined;
let originalFetch: typeof fetch;

function line(id: string, text: string): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId: null,
    text,
    status: "completed",
    createdAt: new Date().toISOString(),
  };
}

function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (pathname === "/api/agents")
      return Response.json({
        agents: [
          { id: ERRANDS, name: "Errand Helper", avatarSeed: ERRANDS },
          { id: BUDGET, name: "Budget Buddy", avatarSeed: BUDGET },
        ],
      });
    if (
      pathname === `/api/groups/${CHANNEL}` ||
      pathname === `/api/groups/${OTHER}`
    ) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        groupSends.push(body);
        await held;
        if (refusing) return Response.json({ error: REFUSED }, { status: 403 });
        messages = [...messages, line(body.id, body.text)];
        return Response.json({ id: body.id, queued: true }, { status: 202 });
      }
      if (down) return Response.json({ error: "Down" }, { status: 500 });
      if (!readable)
        return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json({
        service: null,
        readOnly,
        bots: [
          { id: ERRANDS, name: "Errand Helper" },
          { id: BUDGET, name: "Budget Buddy" },
        ],
        people: [],
        messages,
      });
    }
    if (pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: questionOpen
          ? [
              {
                id: "q-1",
                botId: ERRANDS,
                conversationBotId: ERRANDS,
                threadId: "errand-thread",
                channelId: CHANNEL,
                question: "Where are you starting from?",
                ...(inParts
                  ? { parts: [{ header: "Start", question: "From where?" }] }
                  : {}),
                createdAt: "2026-12-08T09:00:00.000Z",
              },
            ]
          : [],
      });
    if (pathname === "/api/approvals/questions/q-1/respond") {
      const refused = refusingAnswers ?? refusing;
      answers.push(JSON.parse(String(init?.body)));
      // Comme le serveur : la réponse est dans le groupe avant que sa réponse HTTP n'arrive.
      if (!refused)
        messages = [...messages, line("person-response:q-1", ANSWER)];
      await (answerHeld ?? held);
      if (refused) return Response.json({ error: REFUSED }, { status: 403 });
      return Response.json({ id: "q-1", queued: true });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
beforeEach(() => {
  messages = [];
  groupSends = [];
  answers = [];
  questionOpen = false;
  inParts = false;
  refusing = false;
  refusingAnswers = undefined;
  readOnly = false;
  readable = true;
  down = false;
  held = Promise.resolve();
  answerHeld = undefined;
});
afterEach(() => {
  act(() => network(true));
  onlineManager.setOnline(true);
  // Vide aussi les avis et les mots gardés, comme une déconnexion.
  act(forgetOfflineOutbox);
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** L'application : l'écran ouvert, et les avis à la racine, quel que soit l'écran. */
function app() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(channelKeys.detail(CHANNEL), {
    id: CHANNEL,
    name: NAME,
  });
  const draw = (group: boolean, id = CHANNEL) => (
    <QueryClientProvider client={queryClient}>
      {group ? <GroupChat channelId={id} key={id} /> : <p>Somewhere else</p>}
      <Toaster />
    </QueryClientProvider>
  );
  const view = render(draw(true));
  return {
    queryClient,
    view,
    user: userEvent.setup({ document }),
    leave: () => view.rerender(draw(false)),
    reopen: async () => {
      view.rerender(draw(true));
      return view.findByRole("textbox", { name: "Message" });
    },
    openOther: () => view.rerender(draw(true, OTHER)),
    openAgain: () => view.rerender(draw(true)),
  };
}

const toasts = () => [...document.querySelectorAll('[data-slot="toast"]')];
const said = () => toasts().map((toast) => toast.textContent ?? "");

/** Pose la puce d'un collègue IA dans la zone de saisie. */
async function mention(
  { view, user }: ReturnType<typeof app>,
  box: HTMLElement,
  name: RegExp,
) {
  // Le menu de `@` a besoin d'une boîte au curseur, que happy-dom ne mesure pas (`group-question`).
  const rect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
  try {
    await user.click(box);
    await user.keyboard("@");
    await view.findByRole("listbox", { name: "@ suggestions" });
    await user.click(await view.findByRole("option", { name }));
  } finally {
    Range.prototype.getBoundingClientRect = rect;
  }
}

/** Répond dans la carte de la question. */
async function answerInCard({ view, user }: ReturnType<typeof app>) {
  await user.type(
    await view.findByRole("textbox", { name: /in your own words/ }),
    ANSWER,
  );
  await user.click(view.getByRole("button", { name: "Send answer" }));
}

/** Écrit et envoie hors ligne, puis quitte le groupe. */
async function sendOfflineAndLeave(
  { view, user, leave }: ReturnType<typeof app>,
  words: string,
) {
  const box = await view.findByRole("textbox", { name: "Message" });
  act(() => network(false));
  await user.type(box, words);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);
  leave();
}

test("un message refusé au retour du réseau est dit sur l'autre écran, et le groupe rend les mots", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  expect(toasts()).toHaveLength(0);

  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  expect(opened.view.getByText("Somewhere else")).toBeTruthy();
  expect(said()[0]).toContain(
    `Your message to the group “${NAME}” did not go through.`,
  );
  expect(said()[0]).toContain(REFUSED);
  expect(said()[0]).toContain(TEXT);

  const box = await opened.reopen();
  await waitFor(() => expect(box.textContent).toBe(TEXT));
  // Une seule fois, et rien ne se renvoie tout seul.
  await settleReactWork();
  expect(groupSends).toHaveLength(1);
  opened.leave();
  expect((await opened.reopen()).textContent).toBe("");
});

test("renvoyés avec succès, les mots rendus emportent leur avis", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  const box = await opened.reopen();
  await waitFor(() => expect(box.textContent).toBe(TEXT));
  refusing = false;
  await opened.user.click(
    opened.view.getByRole("button", { name: "Send message" }),
  );
  await waitFor(() => expect(groupSends).toHaveLength(2));
  await waitFor(() => expect(toasts()).toHaveLength(0));
});

test("la mention d'un collègue IA revient avec les mots", async () => {
  refusing = true;
  const opened = app();
  const { view, user } = opened;
  const box = await view.findByRole("textbox", { name: "Message" });
  await mention(opened, box, /Errand Helper/);
  act(() => network(false));
  await user.keyboard("alone");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText(WAITING);
  opened.leave();
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  await opened.reopen();
  await waitFor(() =>
    expect(
      view
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(groupSends).toHaveLength(2));
  expect(groupSends.map(({ agentId }) => agentId)).toEqual([ERRANDS, ERRANDS]);
  expect(groupSends[1]?.text).toBe(groupSends[0]?.text);
});

test("une réponse à la question du groupe refusée après le départ est dite et rendue de même", async () => {
  questionOpen = true;
  refusing = true;
  const opened = app();
  await opened.view.findByRole("region", { name: /waiting on your answer/ });
  await sendOfflineAndLeave(opened, ANSWER);
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  expect(said()[0]).toContain(REFUSED);
  expect(said()[0]).toContain(ANSWER);
  const box = await opened.reopen();
  // Dans le brouillon de sa question, et non mis de côté.
  await waitFor(() => expect(box.textContent).toBe(ANSWER));
  expect(opened.view.queryByText(/The question changed/)).toBeNull();
  expect(answers).toEqual([{ response: ANSWER }]);
  expect(groupSends).toEqual([]);
});

test("un message rendu ne devient pas la réponse à une question posée depuis", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  questionOpen = true;
  // Déjà connue à l'ouverture du groupe, comme la boîte la relit partout toutes les 10 secondes.
  await act(() => opened.queryClient.invalidateQueries({ refetchType: "all" }));
  await opened.reopen();
  await opened.view.findByRole("region", { name: /waiting on your answer/ });
  // Mis de côté, lisible, et le champ de la réponse est vide.
  const aside = await opened.view.findByText(/The question changed/);
  expect(aside.closest("details")?.textContent).toContain(TEXT);
  expect(
    opened.view.getByRole("textbox", { name: "Message" }).textContent,
  ).toBe("");
});

test("le groupe rouvert avant l'échec : l'échec est dit, et les mots passent devant la suite", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  const box = await opened.reopen();
  await opened.view.findByText(WAITING);
  await opened.user.type(box, "And Sunday?");
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  await waitFor(() => expect(box.textContent).toBe(`${TEXT} And Sunday?`));
  expect(groupSends).toHaveLength(1);
});

test("retirée du groupe, la personne garde ses mots dans l'avis et peut les copier", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  readable = false;
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  opened.openAgain();
  await opened.view.findByText("This group is unavailable.");
  expect(opened.view.queryByRole("textbox")).toBeNull();
  expect(said()[0]).toContain(TEXT);
  await opened.user.click(opened.view.getByRole("button", { name: "Copy" }));
  await opened.view.findByRole("button", { name: "Copied" });
  expect(await navigator.clipboard.readText()).toBe(TEXT);
});

for (const [what, status] of [
  ["retirée du groupe", "refused"],
  ["la relecture du groupe en panne", "down"],
] as const)
  test(`${what} sans avoir quitté l'écran, l'échec est dit et les mots restent dans l'avis`, async () => {
    refusing = true;
    const opened = app();
    const { view, user } = opened;
    const box = await view.findByRole("textbox", { name: "Message" });
    act(() => network(false));
    await user.type(box, TEXT);
    await user.keyboard("{Enter}");
    await view.findByText(WAITING);
    if (status === "refused") readable = false;
    else down = true;
    act(() => network(true));
    // Le fil et la zone de saisie ne sont plus à l'écran : seul l'avis peut le dire.
    await view.findByRole("button", { name: "Reload conversation" });
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(view.queryByRole("textbox")).toBeNull();
    expect(said()[0]).toContain(REFUSED);
    expect(said()[0]).toContain(TEXT);
    expect(view.getByRole("button", { name: "Copy" })).toBeTruthy();

    // De nouveau lisible : le champ a gardé les mots, une seule fois.
    readable = true;
    down = false;
    await user.click(view.getByRole("button", { name: "Reload conversation" }));
    const again = await view.findByRole("textbox", { name: "Message" });
    expect(again.textContent).toBe(TEXT);
    opened.leave();
    expect(said()[0]).toContain(TEXT);
    expect((await opened.reopen()).textContent).toBe("");
  });

test("la relecture du canal en panne masque aussi l'erreur du groupe : l'échec est dit par l'avis", async () => {
  refusing = true;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let channelDown = false;
  // Comme la route du groupe, qui lit le canal et le passe au groupe.
  function Screen() {
    const channel = useQuery({
      queryKey: channelKeys.detail(CHANNEL),
      queryFn: async () => {
        if (channelDown) throw new Error("Channel down");
        return { id: CHANNEL, name: NAME };
      },
    });
    return (
      <>
        <h1>{channel.isSuccess ? channel.data.name : "Group"}</h1>
        <GroupChat channelId={CHANNEL} channel={channel} />
      </>
    );
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Screen />
      <Toaster />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  await user.type(await view.findByRole("textbox", { name: "Message" }), TEXT);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(groupSends).toHaveLength(1));
  channelDown = true;
  await act(() =>
    queryClient.invalidateQueries({ queryKey: channelKeys.detail(CHANNEL) }),
  );
  await view.findByText("Channel down");
  pending.resolve();
  await waitFor(() => expect(toasts()).toHaveLength(1));
  expect(said()[0]).toContain(TEXT);
});

for (const why of ["plus accessible", "en lecture seule"])
  test(`une réponse donnée dans la carte, groupe ${why} à l'échec : dite, et rendue ensuite`, async () => {
    questionOpen = true;
    inParts = true;
    refusing = true;
    const opened = app();
    await opened.view.findByRole("region", { name: /waiting on your answer/ });
    act(() => network(false));
    await answerInCard(opened);
    await opened.view.findByText(WAITING);
    if (why === "plus accessible") readable = false;
    else readOnly = true;
    act(() => network(true));
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(said()[0]).toContain(ANSWER);
    // La carte a disparu, et la zone de saisie n'a jamais eu ces mots : le groupe les rendra.
    opened.leave();
    readable = true;
    readOnly = false;
    const box = await opened.reopen();
    await waitFor(() => expect(box.textContent).toContain(ANSWER));
  });

test("le groupe rouvert puis fermé à la personne : les mots attendent une zone de saisie visible", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  const box = await opened.reopen();
  await opened.user.type(box, "And Sunday?");
  readable = false;
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  await opened.view.findByText("This group is unavailable.");
  opened.leave();
  readable = true;
  const again = await opened.reopen();
  await waitFor(() => expect(again.textContent).toBe(TEXT));
});

test("un envoi pris par un autre groupe laisse l'avis du premier", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  // Les mots sont repris par leur zone de saisie, puis la personne va écrire ailleurs.
  await waitFor(async () =>
    expect((await opened.reopen()).textContent).toBe(TEXT),
  );
  refusing = false;
  opened.openOther();
  const box = await opened.view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe(""));
  await opened.user.type(box, "Hello");
  await opened.user.keyboard("{Enter}");
  await waitFor(() => expect(groupSends).toHaveLength(2));
  await waitFor(() => expect(opened.queryClient.isMutating()).toBe(0));
  await settleReactWork();
  expect(said()).toHaveLength(1);
  expect(said()[0]).toContain(TEXT);
});

/** Un message à un autre collègue IA, puis la réponse dans la carte, envoyés hors ligne ; puis le départ. */
async function messageAndAnswerThenLeave() {
  questionOpen = true;
  inParts = true;
  refusing = true;
  const opened = app();
  const { view, user } = opened;
  await view.findByRole("region", { name: /waiting on your answer/ });
  const box = await view.findByRole("textbox", { name: "Message" });
  await mention(opened, box, /Budget Buddy/);
  act(() => network(false));
  await user.keyboard("what is left?");
  await user.keyboard("{Enter}");
  await view.findByText(WAITING);
  await answerInCard(opened);
  await waitFor(() => expect(view.getAllByText(WAITING)).toHaveLength(2));
  opened.leave();
  return opened;
}

test("un message et une réponse refusés reviennent dans l'ordre, dans le brouillon de leur question", async () => {
  const opened = await messageAndAnswerThenLeave();
  const pending = Promise.withResolvers<void>();
  answerHeld = pending.promise;
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  pending.resolve();
  await waitFor(() => expect(toasts()).toHaveLength(2));
  await opened.reopen();
  await opened.view.findByRole("region", { name: /waiting on your answer/ });
  await waitFor(() =>
    expect(
      opened.view.getByRole("textbox", { name: "Message" }).textContent,
    ).toMatch(/Budget Buddy what is left\? Start: From home\.$/),
  );
  expect(opened.view.queryByText(/The question changed/)).toBeNull();
});

test("une réponse prise n'emporte pas l'avis d'un message que personne n'a repris", async () => {
  const opened = await messageAndAnswerThenLeave();
  refusingAnswers = false;
  const pending = Promise.withResolvers<void>();
  answerHeld = pending.promise;
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  pending.resolve();
  await waitFor(() => expect(opened.queryClient.isMutating()).toBe(0));
  await settleReactWork();
  expect(said()).toHaveLength(1);
  expect(said()[0]).toContain("what is left?");
});

test("parti sans encombre, ou refusé sous les yeux de la personne, aucun avis", async () => {
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  await waitFor(() => expect(opened.queryClient.isMutating()).toBe(0));
  await settleReactWork();
  expect(toasts()).toHaveLength(0);

  refusing = true;
  const box = await opened.reopen();
  expect(box.textContent).toBe("");
  await opened.user.type(box, "Again");
  await opened.user.keyboard("{Enter}");
  expect((await opened.view.findByRole("alert")).textContent).toBe(REFUSED);
  await waitFor(() => expect(box.textContent).toBe("Again"));
  expect(toasts()).toHaveLength(0);
});

test("#1098 : la déconnexion vide l'avis et oublie les mots", async () => {
  refusing = true;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(toasts()).toHaveLength(1));
  act(forgetOfflineOutbox);
  // Tout de suite, avis en train de sortir compris.
  expect(document.body.textContent).not.toContain(TEXT);
  await waitFor(() => expect(toasts()).toHaveLength(0));
  expect((await opened.reopen()).textContent).toBe("");
});

test("#1098 : un envoi parti avant la déconnexion et refusé après elle n'est dit à personne", async () => {
  refusing = true;
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  const opened = app();
  await sendOfflineAndLeave(opened, TEXT);
  act(() => network(true));
  await waitFor(() => expect(groupSends).toHaveLength(1));
  act(forgetOfflineOutbox);
  pending.resolve();
  await waitFor(() => expect(opened.queryClient.isMutating()).toBe(0));
  await settleReactWork();
  expect(toasts()).toHaveLength(0);
  expect((await opened.reopen()).textContent).toBe("");
});

test("une réponse déjà dans la conversation n'est pas dessinée deux fois tant que son envoi finit", async () => {
  questionOpen = true;
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  const { view, user, queryClient } = app();
  await view.findByRole("region", { name: /waiting on your answer/ });
  await user.type(view.getByRole("textbox", { name: "Message" }), ANSWER);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(answers).toHaveLength(1));
  messages = [...messages, line("other", "A later line")];
  await act(() =>
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(CHANNEL) }),
  );
  await view.findByText("A later line");
  expect(queryClient.isMutating()).toBe(1);
  expect(view.getAllByText(ANSWER)).toHaveLength(1);
  pending.resolve();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
});

test("l'invitation à écrire s'efface dès qu'un message attend dans un groupe vide", async () => {
  const { view, user } = app();
  const box = await view.findByRole("textbox", { name: "Message" });
  expect(view.getByText(INVITATION)).toBeTruthy();
  act(() => network(false));
  await user.type(box, TEXT);
  await user.keyboard("{Enter}");
  await view.findByText(WAITING);
  expect(view.queryByText(INVITATION)).toBeNull();
});

test("un message qui attend le réseau est annoncé une fois, par la région déjà dans la page", async () => {
  const { view, user } = app();
  const box = await view.findByRole("textbox", { name: "Message" });
  const region = view.container.querySelector('[data-slot="queued-announcer"]');
  expect(region?.getAttribute("aria-live")).toBe("polite");
  expect(region?.textContent).toBe("");
  act(() => network(false));
  await user.type(box, TEXT);
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(region?.textContent).toBe(
      "Your message is waiting for the network. It will go once you're back online.",
    ),
  );
});

test("l'annonce suit ce qu'attend le message : le réseau, puis son tour", () => {
  const view = render(<QueuedAnnouncer ids={[]} />);
  view.rerender(<QueuedAnnouncer ids={[]} offlineIds={["m-1"]} />);
  expect(view.container.textContent).toContain("waiting for the network");
  view.rerender(<QueuedAnnouncer ids={["m-1"]} />);
  expect(view.container.textContent).toContain("read in turn");
});
