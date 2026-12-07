// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { NOT_RUN_AFTER_STOP } from "@openbot/shared/approval-outcomes";
import type { Observable } from "rxjs";
import { runnerSansBase } from "./support/runner-local";
import {
  type Journal,
  nouveauJournal,
  tourSonde,
  until,
} from "./support/sonde-arret";

/**
 * Escouade (#603) : un arrêt qui tombe pendant qu'un outil du tour s'exécute, entre deux pas du
 * modèle, empêche le pas suivant. Le modèle n'est pas rappelé, et l'action qu'il aurait demandée (un
 * courriel) ne part pas.
 *
 * La sonde de la revue de la PR 574, reprise telle quelle (`support/sonde-arret.ts`) : le vrai
 * runner (`PostgresAgentRunner`, sans base), le vrai lanceur de tour, le vrai `RunBuiltAgent` et un
 * faux modèle. Au premier pas, le modèle demande un clic, lent ; au pas suivant, il envoie un
 * courriel, comme le ferait une application reliée que l'agent exécute lui-même.
 *
 * Avant #603, l'arrêt n'atteignait que le pas en cours (`RunBuiltAgent.abortRun`), et le middleware
 * des outils du tour rappelait le modèle une fois le clic fini : le courriel partait après le Stop
 * d'une personne, et après le délai, alors que le filet avait déjà rendu le verrou.
 */

const OWNER = "owner_arret_entre_deux_pas";
const AGENT = "bot_arret_entre_deux_pas";
const runner = runnerSansBase();

afterAll(() => {
  runner.dispose();
});

function tour(journal: Journal, options: Parameters<typeof tourSonde>[3] = {}) {
  return tourSonde(runner, AGENT, journal, options);
}

/** Un autre run tient la conversation : le verrou du tour. */
const verrouTenu = (threadId: string) =>
  runner.locks.blocks(threadId, "un-run-suivant");

/** Le run est clos : aucun run n'y tourne ni ne s'arrête. */
function runClos(threadId: string): boolean {
  const store = ɵGLOBAL_STORE.peek(threadId);
  return !store?.isRunning && !store?.stopRequested;
}

type Lu = {
  id?: string;
  role?: string;
  toolCallId?: string;
  content?: unknown;
  toolCalls?: { id: string; function: { name: string } }[];
};

/** Un onglet qui ouvre la conversation : il la rejoue par ses événements (`connectAgent`). */
class Onglet extends AbstractAgent {
  constructor(private readonly events: Observable<BaseEvent>) {
    super();
  }
  run(): Observable<BaseEvent> {
    throw new Error("Un onglet qui ouvre la conversation ne lance pas de run.");
  }
  protected override connect(): Observable<BaseEvent> {
    return this.events;
  }
}

/** L'instantané, le rejeu d'un onglet, et les réponses « arrêté » du runtime, une fois tout rendu. */
async function lectures(threadId: string) {
  await until(
    () => runClos(threadId) && !verrouTenu(threadId),
    "the thread to be released",
  );
  const instantane = runner.getThreadMessages(threadId, {
    ownerId: OWNER,
  }) as Lu[];
  const onglet = new Onglet(
    runner.connect({ threadId, ownerId: OWNER } as never) as never,
  );
  await onglet.connectAgent();
  const evenements = (ɵGLOBAL_STORE.peek(threadId)?.historicRuns ?? []).flatMap(
    (run) => run.events,
  ) as { type: string; toolCallId?: string; content?: unknown }[];
  return {
    instantane,
    onglet: onglet.messages as Lu[],
    reponsesDuRuntime: evenements.filter(
      (event) =>
        event.type === EventType.TOOL_CALL_RESULT &&
        typeof event.content === "string" &&
        event.content.includes("stop_requested"),
    ),
  };
}

/** Les appels demandés, par leur nom. */
const appels = (messages: Lu[]) =>
  messages.flatMap((message) =>
    (message.toolCalls ?? []).map((call) => call.function.name),
  );

/** Les réponses aux appels, comme `[toolCallId, contenu]`. */
const reponses = (messages: Lu[]) =>
  messages
    .filter((message) => message.role === "tool")
    .map((message) => [message.toolCallId, message.content]);

const lancer = (turn: ReturnType<typeof tour>, threadId: string) =>
  turn({
    ownerUserId: OWNER,
    routineId: "routine_arret_entre_deux_pas",
    agentId: AGENT,
    threadId,
    runId: `run-${threadId}`,
    instruction: "Clique, puis préviens l'équipe par courriel.",
    userMessage: {
      id: randomUUID(),
      role: "user",
      content: "Clique, puis préviens l'équipe par courriel.",
    } as Message,
  }).then(
    () => "fini",
    (error: unknown) => (error instanceof Error ? error.name : "échec"),
  );

const fil = () => `thread-arret-entre-deux-pas-${randomUUID()}`;

describe("un arrêt pendant qu'un outil du tour s'exécute arrête le tour avant le pas suivant (#603)", () => {
  test("sans arrêt : le clic, puis le courriel au pas suivant (le témoin)", async () => {
    const journal = nouveauJournal();
    const threadId = fil();
    expect(await lancer(tour(journal), threadId)).toBe("fini");
    expect(journal).toMatchObject({ pas: 2, clicsFinis: 1, envois: 1 });
  });

  test("par le Stop d'une personne, en plein clic : le modèle n'est pas rappelé, le courriel ne part pas", async () => {
    const journal = nouveauJournal();
    const threadId = fil();
    const fin = lancer(tour(journal), threadId);
    await until(() => journal.clicsCommences > 0, "the click to start");
    // Ce que fait la route `agent/stop` du runtime.
    expect(
      await runner.stop({ threadId, runId: `run-${threadId}`, ownerId: OWNER }),
    ).toBe(true);
    // Le tour arrêté tient la conversation jusqu'à sa vraie fin : la fin du clic.
    expect(verrouTenu(threadId)).toBe(true);
    // Une fin voulue, distincte d'un échec, qu'aucun appelant ne relance.
    expect(await fin).toBe("TurnStoppedError");

    expect(journal.clicsFinis).toBe(1);
    expect(journal.pas).toBe(1);
    expect(journal.envois).toBe(0);

    // Le clic a sa vraie réponse, partout pareil, et le runtime n'y répond pas « arrêté ».
    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const attendu = [[`clic-run-${threadId}`, '{"ok":true,"clicked":true}']];
    expect(appels(instantane)).toEqual(["computer_click"]);
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
    expect(reponsesDuRuntime).toEqual([]);
    // Rien ne repart ensuite.
    await Bun.sleep(50);
    expect(journal).toMatchObject({ pas: 1, envois: 0 });
  });

  test("par le délai, en plein clic : le courriel ne part pas, et le verrou reste tenu tant que le tour n'est pas fini", async () => {
    const journal = nouveauJournal();
    const threadId = fil();
    // L'arrêt à 50 ms, le filet à 150 ms, le clic jusqu'à 1,5 s.
    const resultat = await lancer(
      tour(journal, { turnTimeoutMs: 50, abortGraceMs: 100 }),
      threadId,
    );
    expect(resultat).toBe("TurnTimedOutError");
    // Le filet a dit l'échec du tour, mais le clic n'a pas fini : le verrou n'est pas rendu.
    expect(journal.clicsFinis).toBe(0);
    expect(verrouTenu(threadId)).toBe(true);
    expect(runClos(threadId)).toBe(false);

    await until(() => runClos(threadId), "the stopped run to close");
    expect(journal.clicsFinis).toBe(1);
    expect(journal.pas).toBe(1);
    expect(journal.envois).toBe(0);

    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const attendu = [[`clic-run-${threadId}`, '{"ok":true,"clicked":true}']];
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
    expect(reponsesDuRuntime).toEqual([]);
    await Bun.sleep(50);
    expect(journal).toMatchObject({ pas: 1, envois: 0 });
  });

  test("un appel demandé dans le même pas que le clic, pas encore lancé à l'arrêt, ne part pas : il est répondu « non exécuté »", async () => {
    const journal = nouveauJournal();
    const threadId = fil();
    const fin = lancer(tour(journal, { saisie: true }), threadId);
    await until(() => journal.clicsCommences > 0, "the click to start");
    expect(
      await runner.stop({ threadId, runId: `run-${threadId}`, ownerId: OWNER }),
    ).toBe(true);
    expect(await fin).toBe("TurnStoppedError");

    expect(journal).toMatchObject({
      pas: 1,
      clicsFinis: 1,
      saisies: 0,
      envois: 0,
    });
    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const saisie = `saisie-run-${threadId}`;
    for (const lu of [instantane, onglet]) {
      const reponse = lu.find(
        (message) => message.role === "tool" && message.toolCallId === saisie,
      );
      // Une personne a arrêté le tour : le modèle ne refait l'étape que si elle la redemande.
      expect(reponse?.content).toBe(NOT_RUN_AFTER_STOP);
    }
    expect(reponsesDuRuntime).toEqual([]);
  });
});
