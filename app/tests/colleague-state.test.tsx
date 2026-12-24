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
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  askingKeys,
  asksInSubjects,
  attendSaReponse,
  type ColleagueMemory,
  type ColleagueSignals,
  conversationTurn,
  DONE_MS,
  etatDevantSaQuestion,
  freshMemory,
  newlyWaiting,
  nextMemory,
  SETTLE_MS,
  shownState,
  toolCallOpen,
  useColleagueState,
  waitingIn,
  waitingKey,
  waitingKeys,
  workingInRow,
} from "@/lib/agents/colleague-state";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import type { ChannelWork } from "@/lib/channels/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#86, spec 07, §2) : la table « état ← signal », ligne par ligne, sans écran. Les écrans
 * qui la branchent ont leurs tests dans `visages-surfaces.test.tsx`.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const REST: ColleagueSignals = { waiting: false, working: false };

/** Une boîte des validations, une demande par entrée. */
function inbox(
  requests: { botId: string; threadId: string; status: string }[],
): ApprovalInboxData {
  return {
    enabled: true,
    requests: requests.map(({ botId, threadId, status }, index) => ({
      id: `request-${index}`,
      status,
      createdAt: "2026-12-05T10:00:00.000Z",
      action: {
        botId,
        toolRef: "gmail.send",
        effect: "send",
        scope: "external",
        threadId,
        args: {},
        target: null,
      },
    })),
    questions: [],
  } as unknown as ApprovalInboxData;
}

// Attend une validation.

test("attend une validation : une carte en attente avec le botId du collègue et le threadId de la conversation", () => {
  const keys = waitingKeys(
    inbox([
      { botId: "courrier", threadId: "fil-1", status: "pending" },
      { botId: "veille", threadId: "fil-2", status: "approved" },
    ]),
  );
  expect(keys).toEqual([waitingKey("fil-1", "courrier")]);
  expect(waitingIn(keys, "fil-1", ["courrier"])).toBe(true);
  // La même carte n'arrête pas le collègue dans une autre conversation.
  expect(waitingIn(keys, "fil-9", ["courrier"])).toBe(false);
  // Ni un autre collègue de la même conversation.
  expect(waitingIn(keys, "fil-1", ["veille"])).toBe(false);
  // Une carte décidée n'attend plus.
  expect(waitingIn(keys, "fil-2", ["veille"])).toBe(false);
  expect(waitingKeys(undefined)).toEqual([]);
});

test("les clés restent les mêmes tant que les cartes en attente ne changent pas", () => {
  const first = waitingKeys(
    inbox([
      { botId: "b", threadId: "t", status: "pending" },
      { botId: "a", threadId: "t", status: "pending" },
    ]),
  );
  const again = waitingKeys(
    inbox([
      { botId: "a", threadId: "t", status: "pending" },
      { botId: "b", threadId: "t", status: "pending" },
      { botId: "a", threadId: "t", status: "pending" },
    ]),
  );
  // Triées et sans doublon : deux lectures égales donnent deux tableaux égaux.
  expect(again).toEqual(first);
});

test("le passage à « attend votre validation » : les collègues d'une clé nouvelle, une fois chacun", () => {
  const before = [waitingKey("t1", "courrier")];
  const after = [
    waitingKey("t1", "courrier"),
    waitingKey("t2", "courrier"),
    waitingKey("t3", "veille"),
    waitingKey("t4", "veille"),
  ];
  expect(newlyWaiting(before, after)).toEqual(["courrier", "veille"]);
  expect(newlyWaiting(after, after)).toEqual([]);
  expect(newlyWaiting(after, before)).toEqual([]);
});

// Au travail.

test("au travail, dans la barre latérale : le drapeau busy, ou du work dans la conversation", () => {
  const asked = (botId: string): ChannelWork => ({
    kind: "handoff",
    key: `hop-${botId}`,
    botId,
    botName: null,
    since: "2026-12-05T10:00:00.000Z",
  });
  const routine: ChannelWork = {
    kind: "routine",
    key: "run-1",
    routineId: "routine-1",
    botId: "courrier",
    botName: null,
    since: "2026-12-05T10:00:00.000Z",
  };
  expect(workingInRow({ busy: true })).toBe(true);
  expect(workingInRow({ work: [routine] })).toBe(true);
  // Un relais nomme le collègue interrogé : celui de la conversation attend sa réponse, au
  // travail lui aussi, comme la ligne le dit « En cours » à côté.
  expect(workingInRow({ busy: false, work: [asked("veille")] })).toBe(true);
  expect(workingInRow({ busy: false, work: [] })).toBe(false);
  expect(workingInRow({})).toBe(false);
});

const said = (text: string): Message =>
  ({ id: `a-${text}`, role: "assistant", content: text }) as Message;
const asks = (callId: string): Message =>
  ({
    id: `a-${callId}`,
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: callId,
        type: "function",
        function: { name: "search", arguments: "{}" },
      },
    ],
  }) as Message;
const answer = (callId: string): Message =>
  ({
    id: `t-${callId}`,
    role: "tool",
    toolCallId: callId,
    content: "ok",
  }) as Message;
const person = (text: string): Message =>
  ({ id: `u-${text}`, role: "user", content: text }) as Message;

test("au travail, dans la conversation : le tour en cours ou repris par le serveur après une validation", () => {
  const messages = [person("Bonjour")];
  expect(
    conversationTurn({ turnsInFlight: 1, carryingOn: false, messages }).working,
  ).toBe(true);
  expect(
    conversationTurn({ turnsInFlight: 0, carryingOn: true, messages }).working,
  ).toBe(true);
  expect(
    conversationTurn({ turnsInFlight: 0, carryingOn: false, messages }),
  ).toEqual({ working: false, thinking: false });
});

// Réfléchit.

test("réfléchit tant qu'aucun appel d'outil n'attend son résultat, au travail pendant un appel", () => {
  const turn = (messages: Message[]) =>
    conversationTurn({ turnsInFlight: 1, carryingOn: false, messages });
  expect(turn([person("Cherche"), said("Je regarde")])).toEqual({
    working: true,
    thinking: true,
  });
  expect(turn([person("Cherche"), asks("c1")])).toEqual({
    working: true,
    thinking: false,
  });
  expect(turn([person("Cherche"), asks("c1"), answer("c1")])).toEqual({
    working: true,
    thinking: true,
  });
});

test("un appel resté sans réponse dans un tour plus ancien ne fait pas le tour en cours", () => {
  expect(
    toolCallOpen([person("Avant"), asks("vieux"), person("Maintenant")]),
  ).toBe(false);
  expect(toolCallOpen([person("Maintenant"), asks("neuf")])).toBe(true);
  expect(toolCallOpen([])).toBe(false);
});

// L'ordre, et « a fini ».

const AT_WORK: ColleagueSignals = { waiting: false, working: true };

/** La mémoire après une suite de signaux, chacun à son instant. */
function after(steps: [ColleagueSignals, number][]): ColleagueMemory {
  const [first] = steps;
  if (!first) throw new Error("au moins un pas");
  let memory = freshMemory(first[0]);
  for (const [signals, now] of steps) memory = nextMemory(memory, signals, now);
  return memory;
}

test("l'ordre : attend une validation, puis au travail, puis a fini", () => {
  const now = 1_000;
  const done: ColleagueMemory = {
    waiting: false,
    working: false,
    stoppedAt: null,
    doneUntil: now + 10,
  };
  expect(shownState({ waiting: true, working: true }, done, now)).toBe(
    "waiting",
  );
  expect(shownState(AT_WORK, done, now)).toBe("working");
  expect(shownState({ ...AT_WORK, thinking: true }, done, now)).toBe(
    "thinking",
  );
  expect(shownState(REST, done, now)).toBe("done");
  expect(shownState(REST, freshMemory(REST), now)).toBe("idle");
});

// Attend votre réponse à sa question (#787).

test("attend votre réponse : une question ouverte de la boîte, posée dans cette conversation, par lui ou par qui il a passé le relais", () => {
  const boite = {
    ...inbox([]),
    questions: [
      // Courrier pose sa question dans la conversation 1.
      {
        id: "q-1",
        botId: "courrier",
        threadId: "fil-1",
        channelId: "conversation-1",
        question: "Quelle adresse ?",
        createdAt: "2026-12-10T10:00:00.000Z",
      },
      // Veille a passé le relais à Budget, qui pose la question dans la conversation 2, au nom de Veille.
      {
        id: "q-2",
        botId: "budget",
        conversationBotId: "veille",
        threadId: "fil-2",
        channelId: "conversation-2",
        question: "Quel montant ?",
        createdAt: "2026-12-10T10:00:00.000Z",
      },
      // Une question posée hors de toute conversation (une tâche programmée, par exemple).
      {
        id: "q-3",
        botId: "courrier",
        threadId: "fil-3",
        question: "Quel jour ?",
        createdAt: "2026-12-10T10:00:00.000Z",
      },
    ],
  } as ApprovalInboxData;
  expect(attendSaReponse(boite, "conversation-1", ["courrier"])).toBe(true);
  expect(attendSaReponse(boite, "conversation-2", ["veille"])).toBe(true);
  // Celui à qui le relais a été passé n'attend pas dans cette conversation : c'est celui qui l'a passé.
  expect(attendSaReponse(boite, "conversation-2", ["budget"])).toBe(false);
  // La même question n'attend pas dans une autre conversation, ni un autre collègue de la même.
  expect(attendSaReponse(boite, "conversation-9", ["courrier"])).toBe(false);
  expect(attendSaReponse(boite, "conversation-1", ["veille"])).toBe(false);
  // Un groupe passe tous ses collègues : un seul suffit.
  expect(attendSaReponse(boite, "conversation-1", ["veille", "courrier"])).toBe(
    true,
  );
  // Une conversation qui n'existe pas encore, ou une boîte pas encore lue : pas de question.
  expect(attendSaReponse(boite, undefined, ["courrier"])).toBe(false);
  expect(attendSaReponse(undefined, "conversation-1", ["courrier"])).toBe(
    false,
  );
});

test("les questions de la barre latérale : la ligne d'un groupe lit les siennes, celle d'un collègue IA celles de ses sujets (#960)", () => {
  const question = (id: string, more: object) => ({
    id,
    botId: "courrier",
    threadId: `fil-${id}`,
    question: "Quelle adresse ?",
    createdAt: "2026-12-10T10:00:00.000Z",
    ...more,
  });
  const keys = askingKeys({
    ...inbox([]),
    questions: [
      question("q-1", { channelId: "sujet-1" }),
      // Budget demande au nom de Veille, qui lui a passé le relais, dans un groupe.
      question("q-2", {
        botId: "budget",
        conversationBotId: "veille",
        channelId: "groupe-1",
      }),
      // Hors de toute conversation : aucune ligne ne la porte.
      question("q-3", { botId: "budget" }),
    ],
  } as ApprovalInboxData);
  expect(waitingIn(keys, "groupe-1", ["courrier", "veille"])).toBe(true);
  expect(waitingIn(keys, "groupe-2", ["courrier", "veille"])).toBe(false);
  expect(asksInSubjects(keys, "courrier", ["groupe-1"])).toBe(true);
  expect(asksInSubjects(keys, "veille", ["groupe-1"])).toBe(false);
  expect(asksInSubjects(keys, "budget", ["groupe-1"])).toBe(false);
  expect(askingKeys(undefined)).toEqual([]);
});

test("devant sa question, « a fini » devient « au repos » ; au travail ou devant une validation, il le reste", () => {
  expect(etatDevantSaQuestion("done", true)).toBe("idle");
  expect(etatDevantSaQuestion("done", false)).toBe("done");
  for (const state of ["idle", "working", "thinking", "waiting"] as const) {
    expect(etatDevantSaQuestion(state, true)).toBe(state);
    expect(etatDevantSaQuestion(state, false)).toBe(state);
  }
});

test("a fini : 30 secondes après le dernier signal « au travail », une fois la boîte relue, puis au repos", () => {
  expect(DONE_MS).toBe(30_000);
  const stop = 50_000;
  // Le travail s'arrête : tant que la boîte n'a pas été relue, il reste au travail.
  const stopped = after([
    [{ ...AT_WORK, checkedAt: 40_000 }, 45_000],
    [{ ...REST, checkedAt: 40_000 }, stop],
  ]);
  expect(stopped.stoppedAt).toBe(stop);
  expect(shownState(REST, stopped, stop + 100)).toBe("working");
  // La boîte relue sans carte pour lui : a fini, 30 secondes à partir de là.
  const read = stop + 300;
  const finished = nextMemory(stopped, { ...REST, checkedAt: read }, read);
  expect(finished.doneUntil).toBe(read + 30_000);
  expect(shownState(REST, finished, read + 29_999)).toBe("done");
  const later = nextMemory(
    finished,
    { ...REST, checkedAt: read },
    read + 30_000,
  );
  expect(shownState(REST, later, read + 30_000)).toBe("idle");
});

test("le travail s'arrête, puis la carte arrive à la relecture : il attend, sans « a fini » entre les deux", () => {
  const stop = 50_000;
  const memory = after([
    [{ ...AT_WORK, checkedAt: 40_000 }, 45_000],
    [{ ...REST, checkedAt: 40_000 }, stop],
  ]);
  expect(shownState(REST, memory, stop + 50)).toBe("working");
  const card: ColleagueSignals = {
    waiting: true,
    working: false,
    checkedAt: stop + 300,
  };
  const arrived = nextMemory(memory, card, stop + 300);
  expect(shownState(card, arrived, stop + 300)).toBe("waiting");
  // La carte validée sans reprise : il n'était pas au travail juste avant, rien n'a fini.
  const decided = nextMemory(
    arrived,
    { ...REST, checkedAt: stop + 5_000 },
    stop + 5_000,
  );
  expect(shownState(REST, decided, stop + 5_000)).toBe("idle");
});

test("une boîte qu'on ne relit plus ne laisse pas le collègue au travail pour toujours", () => {
  const stop = 50_000;
  const memory = after([
    [{ ...AT_WORK, checkedAt: 40_000 }, 45_000],
    [{ ...REST, checkedAt: 40_000 }, stop],
  ]);
  const stale = { ...REST, checkedAt: 40_000 };
  expect(
    shownState(stale, nextMemory(memory, stale, stop + SETTLE_MS - 1), stop),
  ).toBe("working");
  const gaveUp = nextMemory(memory, stale, stop + SETTLE_MS);
  expect(shownState(stale, gaveUp, stop + SETTLE_MS)).toBe("done");
});

test("sans heure de relecture, la fin du travail vaut « a fini » tout de suite", () => {
  const memory = after([
    [AT_WORK, 1_000],
    [REST, 2_000],
  ]);
  expect(memory.doneUntil).toBe(2_000 + DONE_MS);
});

test("une liste relue qui perd le busy d'un tour en cours ne fait pas « a fini » : retour au repos", () => {
  // Le socket a écrit `busy: true` ; une relecture de la liste l'omet, le tour continue.
  const lost = after([
    [{ ...AT_WORK, busy: true }, 1_000],
    [REST, 2_000],
  ]);
  expect(shownState(REST, lost, 2_000)).toBe("idle");
  const later = nextMemory(lost, REST, 2_000 + SETTLE_MS);
  expect(shownState(REST, later, 2_000 + SETTLE_MS)).toBe("idle");
  // Le même arrêt dit par le socket, `busy` à faux : a fini.
  const said = after([
    [{ ...AT_WORK, busy: true }, 1_000],
    [{ ...REST, busy: false }, 2_000],
  ]);
  expect(said.doneUntil).toBe(2_000 + DONE_MS);
  // Un relais qui se règle sans que `busy` ait été écrit : a fini.
  expect(
    after([
      [AT_WORK, 1_000],
      [REST, 2_000],
    ]).doneUntil,
  ).toBe(2_000 + DONE_MS);
  // `busy` perdu pendant que le `work` le tient au travail : la fin du `work` est une vraie fin.
  const relayed = after([
    [{ ...AT_WORK, busy: true }, 1_000],
    [AT_WORK, 1_500],
    [REST, 2_000],
  ]);
  expect(relayed.doneUntil).toBe(2_000 + DONE_MS);
});

test("appliquée deux fois aux mêmes signaux, la règle rend la même mémoire", () => {
  const signals = { ...REST, checkedAt: 40_000 };
  const once = after([
    [{ ...AT_WORK, checkedAt: 40_000 }, 45_000],
    [signals, 50_000],
  ]);
  expect(nextMemory(once, signals, 50_001)).toEqual(once);
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
});
afterEach(() => client.clear());

/** La tête lit la boîte des validations dans le cache, comme dans l'application. */
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Une lecture de la boîte, sans carte, à cet instant. */
function read(at: number) {
  act(() => {
    client.setQueryData(approvalInboxOptions().queryKey, inbox([]), {
      updatedAt: at,
    });
  });
}

function Face({
  signals,
  doneMs,
  settleMs = SETTLE_MS,
}: {
  signals: ColleagueSignals;
  doneMs: number;
  settleMs?: number;
}) {
  return <output>{useColleagueState(signals, { doneMs, settleMs })}</output>;
}

test("la tête passe d'au travail à a fini à la relecture de la boîte, puis revient au repos", async () => {
  const view = render(
    <Face doneMs={40} signals={{ ...AT_WORK, checkedAt: 1 }} />,
    { wrapper },
  );
  const shown = () => view.container.querySelector("output")?.textContent;
  expect(shown()).toBe("working");
  view.rerender(<Face doneMs={40} signals={{ ...REST, checkedAt: 1 }} />);
  // La boîte n'est pas encore relue : toujours au travail, jamais une image au repos.
  expect(shown()).toBe("working");
  view.rerender(
    <Face doneMs={40} signals={{ ...REST, checkedAt: Date.now() + 1_000 }} />,
  );
  expect(shown()).toBe("done");
  await waitFor(() => expect(shown()).toBe("idle"));
});

test("sans relecture, le minuteur d'attente finit par dire « a fini »", async () => {
  const view = render(
    <Face
      doneMs={DONE_MS}
      settleMs={30}
      signals={{ ...AT_WORK, checkedAt: 1 }}
    />,
    { wrapper },
  );
  const shown = () => view.container.querySelector("output")?.textContent;
  view.rerender(
    <Face doneMs={DONE_MS} settleMs={30} signals={{ ...REST, checkedAt: 1 }} />,
  );
  expect(shown()).toBe("working");
  await waitFor(() => expect(shown()).toBe("done"));
});

test("après un rechargement, le collègue est au repos : « a fini » ne se garde pas", () => {
  const view = render(
    <Face doneMs={DONE_MS} signals={{ ...AT_WORK, checkedAt: 1 }} />,
    { wrapper },
  );
  // Relue après l'arrêt du rendu suivant, quelle que soit la milliseconde où il tombe.
  const checked = { ...REST, checkedAt: Date.now() + 1_000 };
  view.rerender(<Face doneMs={DONE_MS} signals={checked} />);
  expect(view.container.querySelector("output")?.textContent).toBe("done");
  view.unmount();
  // Une nouvelle tête, comme après un rechargement : rien de « a fini » ne l'a suivie.
  const again = render(<Face doneMs={DONE_MS} signals={checked} />, {
    wrapper,
  });
  expect(again.container.querySelector("output")?.textContent).toBe("idle");
});

test("la tête lit elle-même dans le cache quand la boîte a été relue", async () => {
  read(1);
  const view = render(<Face doneMs={DONE_MS} signals={AT_WORK} />, {
    wrapper,
  });
  const shown = () => view.container.querySelector("output")?.textContent;
  view.rerender(<Face doneMs={DONE_MS} signals={REST} />);
  // La dernière lecture est d'avant l'arrêt : toujours au travail.
  expect(shown()).toBe("working");
  read(Date.now() + 1_000);
  await waitFor(() => expect(shown()).toBe("done"));
});

test("une tête au repos ne se redessine pas à chaque lecture de la boîte", async () => {
  let renders = 0;
  function Counted() {
    renders += 1;
    return <output>{useColleagueState(REST)}</output>;
  }
  read(1);
  render(<Counted />, { wrapper });
  const before = renders;
  for (const at of [2, 3, 4]) read(Date.now() + at);
  // Le temps que React Query notifie, s'il le faisait.
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(renders).toBe(before);
});
