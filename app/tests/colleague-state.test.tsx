// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  type ColleagueSignals,
  conversationTurn,
  DONE_MS,
  doneUntilAfter,
  newlyWaiting,
  shownState,
  toolCallOpen,
  useColleagueState,
  waitingIn,
  waitingKey,
  waitingKeys,
  workingInRow,
} from "@/lib/agents/colleague-state";
import type { ApprovalInboxData } from "@/lib/approvals";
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

test("au travail, dans la barre latérale : le drapeau busy, ou une entrée de work qui nomme le collègue", () => {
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
  expect(workingInRow({ busy: true, agentIds: ["courrier"] })).toBe(true);
  expect(workingInRow({ work: [routine], agentIds: ["courrier"] })).toBe(true);
  expect(
    workingInRow({ work: [asked("courrier")], agentIds: ["courrier"] }),
  ).toBe(true);
  // Un relais vers un autre collègue ne dit rien de celui de la ligne.
  expect(
    workingInRow({ work: [asked("veille")], agentIds: ["courrier"] }),
  ).toBe(false);
  expect(workingInRow({ busy: false, work: [], agentIds: ["courrier"] })).toBe(
    false,
  );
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

test("l'ordre : attend une validation, puis au travail, puis a fini", () => {
  const now = 1_000;
  const later = now + 10;
  expect(shownState({ waiting: true, working: true }, later, now)).toBe(
    "waiting",
  );
  expect(shownState({ waiting: false, working: true }, later, now)).toBe(
    "working",
  );
  expect(
    shownState({ waiting: false, working: true, thinking: true }, later, now),
  ).toBe("thinking");
  expect(shownState(REST, later, now)).toBe("done");
  expect(shownState(REST, null, now)).toBe("idle");
});

test("a fini : 30 secondes après le dernier signal « au travail », puis au repos", () => {
  expect(DONE_MS).toBe(30_000);
  const now = 50_000;
  const until = doneUntilAfter(
    { waiting: false, working: true },
    REST,
    null,
    now,
  );
  expect(until).toBe(now + 30_000);
  expect(shownState(REST, until, now + 29_999)).toBe("done");
  expect(shownState(REST, until, now + 30_000)).toBe("idle");
});

test("pas de « a fini » quand une carte arrête le travail, ni sans travail juste avant", () => {
  const now = 50_000;
  // Le tour s'arrête sur une validation : il attend, il n'a pas fini.
  expect(
    doneUntilAfter(
      { waiting: false, working: true },
      { waiting: true, working: false },
      null,
      now,
    ),
  ).toBeNull();
  // La carte est validée sans que le travail reprenne : rien n'a fini.
  expect(
    doneUntilAfter({ waiting: true, working: false }, REST, null, now),
  ).toBeNull();
  // Il se remet au travail : « a fini » s'efface.
  expect(
    doneUntilAfter(REST, { waiting: false, working: true }, now + 5, now),
  ).toBeNull();
});

function Face({
  signals,
  doneMs,
}: {
  signals: ColleagueSignals;
  doneMs: number;
}) {
  return <output>{useColleagueState(signals, doneMs)}</output>;
}

test("la tête passe d'au travail à a fini sans image au repos, puis revient au repos", async () => {
  const view = render(
    <Face doneMs={40} signals={{ waiting: false, working: true }} />,
  );
  const shown = () => view.container.querySelector("output")?.textContent;
  expect(shown()).toBe("working");
  view.rerender(<Face doneMs={40} signals={REST} />);
  // Au même rendu : le changement est lu pendant le rendu, pas après.
  expect(shown()).toBe("done");
  await waitFor(() => expect(shown()).toBe("idle"));
});

test("après un rechargement, le collègue est au repos : « a fini » ne se garde pas", () => {
  const view = render(<Face doneMs={DONE_MS} signals={REST} />);
  expect(view.container.querySelector("output")?.textContent).toBe("idle");
});
