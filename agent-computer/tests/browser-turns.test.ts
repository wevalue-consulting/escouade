// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { createBrowserTurns } from "../src/browser-turns";

/**
 * Escouade (#849) : une action qui a perdu son tour sans avoir fini court encore à côté de la suivante, et celle-ci
 * peut le savoir. Avec un vrai navigateur : `parallel-actions-computer.test.ts`.
 */
test("une action finie avant la suivante ne court plus", async () => {
  const turns = createBrowserTurns({ limitMs: 1_000 });
  const first = await turns.hold();
  expect(turns.overtaking()).toBe(false);
  const next = turns.hold();
  first();
  const second = await next;
  expect(turns.overtaking()).toBe(false);
  second();
});

test("une action qui dépasse son plafond court encore, jusqu'à ce qu'elle finisse", async () => {
  const overruns: number[] = [];
  const turns = createBrowserTurns({
    limitMs: 20,
    onOverrun: (limit) => overruns.push(limit),
  });
  const stuck = await turns.hold();
  const second = await turns.hold();
  expect(overruns).toEqual([20]);
  expect(turns.overtaking()).toBe(true);
  second();
  const third = await turns.hold();
  expect(turns.overtaking()).toBe(true);
  stuck();
  // Rendre deux fois ne compte qu'une fois.
  stuck();
  third();
  const last = await turns.hold();
  expect(turns.overtaking()).toBe(false);
  last();
});

test("une action dont l'appelant est parti rend son tour tout de suite, et court encore", async () => {
  const turns = createBrowserTurns({ limitMs: 10_000 });
  const stop = new AbortController();
  const stopped = await turns.hold(stop.signal);
  stop.abort();
  const second = await turns.hold();
  expect(turns.overtaking()).toBe(true);
  stopped();
  second();
  const last = await turns.hold();
  expect(turns.overtaking()).toBe(false);
  last();
});

test("une action arrêtée dans la file n'a jamais couru", async () => {
  const turns = createBrowserTurns({ limitMs: 10_000 });
  const first = await turns.hold();
  const stop = new AbortController();
  const waiting = turns.hold(stop.signal);
  stop.abort();
  await expect(waiting).rejects.toThrow();
  first();
  const next = await turns.hold();
  expect(turns.overtaking()).toBe(false);
  next();
});
