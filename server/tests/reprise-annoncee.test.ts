// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import {
  type LanceurDesReprises,
  repriseAnnoncee,
} from "../src/approvals/person-response-sweep";

/**
 * Escouade (#1901) : une reprise après une validation, une réponse, une connexion ou une aide dit
 * son début et sa fin. Sans la fin, un message écrit pendant la reprise restait « En attente »
 * jusqu'à la relecture périodique de l'onglet, 15 secondes plus tard.
 */
function reprise(lanceur: TurnRunner, options: { signalPerdu?: true } = {}) {
  const vus: string[] = [];
  const tours = new Set<string>();
  const signal = (quoi: string, threadId: string, tour: string) => {
    vus.push(`${quoi} ${threadId}`);
    tours.add(tour);
    if (options.signalPerdu) throw new Error("base injoignable");
  };
  const lancer = repriseAnnoncee(
    (async (input) => {
      vus.push("tour");
      return lanceur(input);
    }) as LanceurDesReprises,
    {
      channels: {
        signalBusy: async (threadId, busy, tour) =>
          signal(busy ? "travaille" : "a fini", threadId, tour),
      },
      forgetTurn: async (threadId, tour) => signal("oublié", threadId, tour),
    },
  );
  return {
    vus,
    tours,
    lancer: () =>
      lancer({
        ownerUserId: "personne",
        routineId: "approval",
        agentId: "bot",
        threadId: "fil",
        instruction: "",
      }),
  };
}

test("une reprise dit « travaille », puis « a fini », sous un seul nom de tour", async () => {
  const { lancer, vus, tours } = reprise(async () => ({ replyText: "Fait." }));
  expect(await lancer()).toEqual({ replyText: "Fait." });
  expect(vus).toEqual(["travaille fil", "tour", "a fini fil"]);
  expect(tours.size).toBe(1);
  await lancer();
  // Deux reprises du même fil ne se retirent pas l'une l'autre.
  expect(tours.size).toBe(2);
});

test("une reprise qui échoue, ou qui s'arrête sur une autre carte, dit aussi « a fini »", async () => {
  for (const erreur of [
    new Error("le modèle est en panne"),
    new HeadlessToolSuspension("Une autre validation vous attend.", {
      kind: "approval",
    }),
  ]) {
    const { lancer, vus } = reprise(async () => {
      throw erreur;
    });
    await expect(lancer()).rejects.toBe(erreur);
    expect(vus).toEqual(["travaille fil", "tour", "a fini fil"]);
  }
});

test("refusée par le verrou, elle retire son tour sans éteindre celui qui tient la conversation", async () => {
  const { lancer, vus, tours } = reprise(async () => {
    throw new ThreadBusyError("fil");
  });
  await expect(lancer()).rejects.toBeInstanceOf(ThreadBusyError);
  expect(vus).toEqual(["travaille fil", "tour", "oublié fil"]);
  expect(tours.size).toBe(1);
});

test("un signal perdu ne fait pas échouer la reprise", async () => {
  const { lancer, vus } = reprise(async () => ({ replyText: "Fait." }), {
    signalPerdu: true,
  });
  expect(await lancer()).toEqual({ replyText: "Fait." });
  expect(vus).toEqual(["travaille fil", "tour", "a fini fil"]);
});

test("le serveur donne le lanceur annoncé aux trois reprises, et le lanceur nu aux tours qui s'annoncent", () => {
  const source = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  // Les validations et les réponses, puis les connexions et les aides.
  expect(
    source.match(/approvalContinuationRunner: lanceurDesReprisesAnnoncees,/g),
  ).toHaveLength(2);
  expect(source.match(/runTurn: lanceurDesReprisesAnnoncees,/g)).toHaveLength(
    1,
  );
  // La réponse à la question d'un objectif.
  expect(source).toMatch(
    /const responsibilityAnswerTurn = [\s\S]{0,1200}?return repriseAnnoncee\(/,
  );
  // La livraison, la file des messages et la tâche annoncent leur tour elles-mêmes.
  expect(
    source.match(/(?:runner|runTurn): approvalContinuationRunner,/g),
  ).toHaveLength(3);
});
