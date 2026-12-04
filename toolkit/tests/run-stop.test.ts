// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { observeDetachedRun, signalRunnerStop } from "../src/run-stop";

/**
 * Le signal que le runner local envoie quand on lui demande d'arrêter un run (`signalRunnerStop`),
 * tel que les observateurs posés par `observeDetachedRun` le lisent (#31).
 */

test("le signal du runner est lu comme l'arrêt de quelqu'un, sauf quand l'appelant arrête lui-même", () => {
  const agent = {};
  const stops: string[] = [];
  let stoppingHere = false;
  observeDetachedRun(
    agent,
    () => stoppingHere,
    () => stops.push("arrêt"),
  );

  signalRunnerStop(agent);
  expect(stops).toEqual(["arrêt"]);

  stoppingHere = true;
  signalRunnerStop(agent);
  expect(stops).toEqual(["arrêt"]);
});

test("chaque observateur est prévenu, même si un observateur posé avant lui lève", () => {
  const agent = {};
  const notified: string[] = [];
  observeDetachedRun(
    agent,
    () => false,
    () => {
      notified.push("premier");
      throw new Error("observateur cassé");
    },
  );
  observeDetachedRun(
    agent,
    () => false,
    () => notified.push("second"),
  );

  // L'erreur remonte au runner, qui la journalise ; elle n'empêche pas le second d'être prévenu.
  expect(() => signalRunnerStop(agent)).toThrow("observateur cassé");
  expect(notified).toEqual(["premier", "second"]);
});

test("sans observateur, le signal ne fait rien", () => {
  expect(() => signalRunnerStop({})).not.toThrow();
});
