// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
  type RunFinishedEvent,
} from "@ag-ui/client";
import {
  NOT_RUN_AFTER_STOP,
  NOT_RUN_AFTER_TURN_STOPPED,
} from "@openbot/shared/approval-outcomes";
import { lastValueFrom, Observable, toArray } from "rxjs";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "../src/headless-tools";

/**
 * Escouade (#603) : le middleware des outils du tour, une fois l'arrêt demandé, ne rappelle pas le
 * modèle et ne lance plus aucun outil. La sonde par le vrai runner et le vrai lanceur de tour est
 * `server/tests/arret-entre-deux-pas.test.ts` ; ici, le middleware seul, et les outils lancés à côté
 * des autres (`concurrent`), qu'aucun tour sans navigateur n'a aujourd'hui.
 */

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Lis les deux, puis réponds." }],
  tools: [],
  context: [],
  forwardedProps: {},
};

/** Un pas du modèle qui demande ces outils ; `auTerminal` est appelé juste avant sa fin. */
class Pas extends AbstractAgent {
  pas = 0;
  outcome?: RunFinishedEvent["outcome"];
  partiel?: string;
  reprises: RunAgentInput["resume"][] = [];
  constructor(
    private readonly appels: string[],
    private readonly auTerminal: () => void = () => {},
  ) {
    super({ initialMessages: input.messages });
  }
  run(request: RunAgentInput) {
    return new Observable<BaseEvent>((subscriber) => {
      this.pas += 1;
      if (this.pas > 1) this.reprises.push(request.resume);
      const emit = (event: Record<string, unknown>) =>
        subscriber.next(event as unknown as BaseEvent);
      emit({
        type: EventType.RUN_STARTED,
        threadId: "conversation",
        runId: "tour",
      });
      if (this.pas === 1)
        for (const nom of this.appels) {
          emit({
            type: EventType.TOOL_CALL_START,
            toolCallId: nom,
            toolCallName: nom,
            parentMessageId: "a1",
          });
          emit({
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: nom,
            delta: nom === this.partiel ? '{"texte":' : "{}",
          });
          if (nom !== this.partiel)
            emit({ type: EventType.TOOL_CALL_END, toolCallId: nom });
        }
      this.auTerminal();
      emit({
        type: EventType.RUN_FINISHED,
        ...(this.pas === 1 && this.outcome ? { outcome: this.outcome } : {}),
        threadId: "conversation",
        runId: "tour",
      });
      subscriber.complete();
    });
  }
}

const outil = (
  nom: string,
  faits: string[],
  options: { concurrent?: boolean; pendant?: () => void } = {},
): HeadlessTool => ({
  definition: { name: nom, description: "", parameters: {} },
  ...(options.concurrent ? { concurrent: true } : {}),
  execute: async () => {
    options.pendant?.();
    faits.push(nom);
    return '{"ok":true}';
  },
});

const reponses = (events: BaseEvent[]) =>
  events
    .filter((event) => event.type === EventType.TOOL_CALL_RESULT)
    .map((event) => {
      const { toolCallId, content } = event as {
        toolCallId?: string;
        content?: string;
      };
      return [toolCallId, content];
    });

test("le Stop d'une personne pendant un outil : il finit, l'outil suivant du pas ne part pas, et le modèle n'est pas rappelé", async () => {
  let arret = false;
  const faits: string[] = [];
  const pas = new Pas(["computer_click", "computer_type"]);
  const middleware = new HeadlessToolsMiddleware(
    [
      outil("computer_click", faits, {
        pendant: () => {
          arret = true;
        },
      }),
      outil("computer_type", faits),
    ],
    undefined,
    () => arret,
    // Une personne a arrêté le tour : l'étape pas lancée ne se refait que si elle la redemande.
    () => arret,
  );

  const events = await lastValueFrom(
    middleware.run(input, pas).pipe(toArray()),
  );

  expect(faits).toEqual(["computer_click"]);
  expect(pas.pas).toBe(1);
  expect(reponses(events)).toEqual([
    ["computer_click", '{"ok":true}'],
    ["computer_type", NOT_RUN_AFTER_STOP],
  ]);
  // Le flux finit sans événement terminal : le runner clôt le run arrêté.
  expect(
    events.some(
      (event) =>
        event.type === EventType.RUN_FINISHED ||
        event.type === EventType.RUN_ERROR,
    ),
  ).toBe(false);
});

test("un arrêt du tour lui-même tombé avant la fin du pas : les outils lancés à côté des autres ne partent pas non plus", async () => {
  let arret = false;
  const faits: string[] = [];
  const pas = new Pas(["lire_a", "lire_b"], () => {
    arret = true;
  });
  const middleware = new HeadlessToolsMiddleware(
    [
      outil("lire_a", faits, { concurrent: true }),
      outil("lire_b", faits, { concurrent: true }),
    ],
    undefined,
    () => arret,
  );

  const events = await lastValueFrom(
    middleware.run(input, pas).pipe(toArray()),
  );

  expect(faits).toEqual([]);
  expect(pas.pas).toBe(1);
  // Personne n'a demandé l'arrêt (son délai, une pause) : la voix commune des « Not run ».
  expect(reponses(events)).toEqual([
    ["lire_a", NOT_RUN_AFTER_TURN_STOPPED],
    ["lire_b", NOT_RUN_AFTER_TURN_STOPPED],
  ]);
});

test("sans arrêt, rien ne change : les outils, puis le pas suivant", async () => {
  const faits: string[] = [];
  const pas = new Pas(["computer_click", "lire_a"]);
  const middleware = new HeadlessToolsMiddleware([
    outil("computer_click", faits),
    outil("lire_a", faits, { concurrent: true }),
  ]);

  const events = await lastValueFrom(
    middleware.run(input, pas).pipe(toArray()),
  );

  expect(faits.toSorted()).toEqual(["computer_click", "lire_a"]);
  expect(pas.pas).toBe(2);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

for (const appels of [
  [],
  ["computer_click"],
  ["computer_click", "lire_a"],
  ["computer_type"],
  ["computer_click", "lire_a", "computer_type"],
]) {
  test(`annulation distante sans Stop local (#1157) : ${appels.join(", ") || "sans outil"}`, async () => {
    const faits: string[] = [];
    const pas = new Pas(appels);
    pas.partiel = "computer_type";
    pas.outcome = { type: "cancelled" };
    const middleware = new HeadlessToolsMiddleware([
      outil("computer_click", faits),
      outil("lire_a", faits, { concurrent: true }),
      outil("computer_type", faits),
    ]);

    const events = await lastValueFrom(
      middleware.run(input, pas).pipe(toArray()),
    );

    expect(faits).toEqual([]);
    expect(pas.pas).toBe(1);
    expect(reponses(events)).toEqual([]);
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toEqual([
      {
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
        outcome: { type: "cancelled" },
      },
    ]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });
}

test("une interruption tool_call est résolue une seule fois (#1157)", async () => {
  const faits: string[] = [];
  const pas = new Pas(["lire_a"]);
  pas.outcome = {
    type: "interrupt",
    interrupts: [{ id: "demande", reason: "tool_call", toolCallId: "lire_a" }],
  };
  const middleware = new HeadlessToolsMiddleware([outil("lire_a", faits)]);

  const events = await lastValueFrom(
    middleware.run(input, pas).pipe(toArray()),
  );

  expect(faits).toEqual(["lire_a"]);
  expect(pas.reprises).toEqual([
    [{ interruptId: "demande", status: "resolved", payload: '{"ok":true}' }],
  ]);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});
