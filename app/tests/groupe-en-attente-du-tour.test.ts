// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import {
  type GroupMessage,
  groupQueryOptions,
  waitingForTurn,
} from "@/lib/groups";

/**
 * Escouade (#425) : quels messages d'un groupe attendent leur tour, lus sur la conversation telle que
 * le serveur la rend. Le tour d'un message commence quand la première ligne d'un collègue IA qui lui
 * répond paraît, sous `<message>:<collègue IA>` (`server/src/channels/group.ts`, `runBot`).
 */

function person(id: string, ownerUserId = "me"): GroupMessage {
  return {
    id,
    channelId: "g",
    ownerUserId,
    agentId: null,
    text: id,
    status: "completed",
    createdAt: "2026-12-08T09:00:00.000Z",
  };
}
function bot(
  id: string,
  agentId: string,
  status: GroupMessage["status"] = "completed",
): GroupMessage {
  return { ...person(id), agentId, status };
}

test("nothing waits while no Bot works, even a message no turn has answered", () => {
  expect([
    ...waitingForTurn([person("m-1"), bot("m-1:a", "a"), person("m-2")]),
  ]).toEqual([]);
  // A Bot waiting on an approval is not at work: the queue has moved on past it.
  expect([
    ...waitingForTurn([
      person("m-1"),
      bot("m-1:a", "a", "waiting"),
      person("m-2"),
    ]),
  ]).toEqual([]);
});

test("while a Bot works, the messages after the last turn that started wait", () => {
  const waiting = waitingForTurn([
    person("m-1"),
    bot("m-1:a", "a", "running"),
    person("m-2"),
    person("m-3", "teammate"),
  ]);
  expect([...waiting]).toEqual(["m-3", "m-2"]);
});

test("another Bot's line on the turn before does not take a message out of the queue", () => {
  // m-2 was written while a answered m-1; b answering m-1 next is still m-1's turn, not m-2's.
  const waiting = waitingForTurn([
    person("m-1"),
    bot("m-1:a", "a"),
    person("m-2"),
    bot("m-1:b", "b", "running"),
  ]);
  expect([...waiting]).toEqual(["m-2"]);
});

test("a message whose own turn has started no longer waits, nor anything before it", () => {
  const waiting = waitingForTurn([
    person("m-0"),
    person("m-1"),
    bot("m-1:a", "a"),
    person("m-2"),
    bot("m-2:a", "a", "running"),
    person("m-3"),
  ]);
  // m-0 had no Bot line of its own: its turn came before m-1's, in the queue's order.
  expect([...waiting]).toEqual(["m-3"]);
});

test("an answer to a question waits under the id the server gives it, until its own turn", () => {
  const lines = [
    person("m-1"),
    bot("m-1:a", "a", "running"),
    person("person-response:q-1"),
  ];
  expect([...waitingForTurn(lines)]).toEqual(["person-response:q-1"]);
  expect([
    ...waitingForTurn([...lines, bot("person-response:q-1:b", "b", "running")]),
  ]).toEqual([]);
});

/*
 * Escouade (#1873) : une ligne en attente apprend du serveur que l'action est faite, sans qu'aucun
 * tour ne tourne : la conversation est relue, au rythme de la boîte des validations.
 */
test.each([
  ["waiting", 10_000],
  ["running", 1_500],
  ["completed", false],
] as const)(
  "a group with a %s line is read again every %s",
  (status, every) => {
    const { refetchInterval } = groupQueryOptions("group-1");
    if (typeof refetchInterval !== "function") throw new Error("No interval.");
    const data = {
      bots: [],
      people: [],
      messages: [person("m-1"), bot("m-1:a", "a", status)],
    };
    expect(refetchInterval({ state: { data } } as never)).toBe(every);
  },
);
