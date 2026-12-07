// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  observeDetachedRun,
  signalRunnerStop,
  suivreLesArrets,
} from "../src/run-stop";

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

/**
 * Escouade (#622) : l'arrêt d'un run, tel que le suit un middleware posé sur l'agent lui-même (le
 * collègue IA externe, copilot.ts). Comme le runner local : le signal, puis `abortRun`.
 */
function agentArretable() {
  const interruptions: string[] = [];
  const agent = {
    abortRun() {
      interruptions.push("abortRun");
    },
  };
  const stopDuRunner = () => {
    signalRunnerStop(agent);
    agent.abortRun();
  };
  return { agent, interruptions, stopDuRunner };
}

test("le Stop d'une personne, par le runner : l'arrêt est demandé, par une personne, et l'agent est interrompu", () => {
  const { agent, interruptions, stopDuRunner } = agentArretable();
  const arret = suivreLesArrets(agent)();
  expect([arret.demande(), arret.parUnePersonne()]).toEqual([false, false]);
  stopDuRunner();
  expect([arret.demande(), arret.parUnePersonne()]).toEqual([true, true]);
  expect(interruptions).toEqual(["abortRun"]);
});

test("le tour qui s'arrête lui-même (abortRun, puis le runner) : l'arrêt est demandé, pas par une personne", () => {
  const { agent, interruptions, stopDuRunner } = agentArretable();
  const arret = suivreLesArrets(agent)();
  // `stopTurn` (run-turn.ts) : l'agent d'abord, puis l'arrêt demandé au runner.
  agent.abortRun();
  stopDuRunner();
  expect([arret.demande(), arret.parUnePersonne()]).toEqual([true, false]);
  expect(interruptions).toEqual(["abortRun", "abortRun"]);
});

test("un run neuf ne lit pas l'arrêt du run d'avant", () => {
  const { agent, stopDuRunner } = agentArretable();
  const nouveauRun = suivreLesArrets(agent);
  const avant = nouveauRun();
  stopDuRunner();
  avant.fini();
  const apres = nouveauRun();
  expect(avant.demande()).toBe(true);
  expect([apres.demande(), apres.parUnePersonne()]).toEqual([false, false]);
});

test("un arrêt demandé avant que le run ne commence compte pour lui (#665)", () => {
  const { agent } = agentArretable();
  const nouveauRun = suivreLesArrets(agent);
  // `stopTurn` (run-turn.ts) : une pause pendant que le runner lance le run.
  agent.abortRun();
  const arret = nouveauRun();
  expect([arret.demande(), arret.parUnePersonne()]).toEqual([true, false]);
});

test("un arrêt demandé entre deux runs compte pour le suivant, et un run fini une seconde fois n'efface rien (#665)", () => {
  const { agent } = agentArretable();
  const nouveauRun = suivreLesArrets(agent);
  const premier = nouveauRun();
  premier.fini();
  agent.abortRun();
  premier.fini();
  expect(nouveauRun().demande()).toBe(true);
});
