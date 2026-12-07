// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
} from "@openbot/shared/approval-outcomes";
import { Observable } from "rxjs";
import { AppelsEnCoursMiddleware } from "../src/appels-en-cours";

/**
 * Escouade (#535) : le middleware par lequel un tour sans navigateur arrêté répond à ses appels en
 * cours, seul, sur un flux écrit à la main. Le chemin entier (le vrai runner, le vrai lanceur de
 * tour, chaque façon d'arrêter un tour) est dans `server/tests/tour-arrete-repond.test.ts`.
 */

const input = (tools: string[] = []): RunAgentInput => ({
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Préviens l'équipe." }],
  tools: tools.map((name) => ({ name, description: "", parameters: {} })),
  context: [],
  forwardedProps: {},
});

/** Un agent dont le flux rend `events`, puis finit, ou échoue sur `failure`. */
class Source extends AbstractAgent {
  constructor(
    private readonly events: BaseEvent[],
    private readonly failure?: Error,
  ) {
    super();
  }
  run() {
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of this.events) subscriber.next(event);
      if (this.failure) subscriber.error(this.failure);
      else subscriber.complete();
    });
  }
}

const appel = (id: string, name: string): BaseEvent[] => [
  {
    type: EventType.TOOL_CALL_START,
    toolCallId: id,
    toolCallName: name,
  } as BaseEvent,
  { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: "{}" } as BaseEvent,
  { type: EventType.TOOL_CALL_END, toolCallId: id } as BaseEvent,
];

const debut = {
  type: EventType.RUN_STARTED,
  threadId: "conversation",
  runId: "tour",
} as BaseEvent;

/** Ce que le middleware laisse sortir : les événements, puis `fin` ou l'erreur. */
function sortie(
  middleware: AppelsEnCoursMiddleware,
  source: AbstractAgent,
  tools: string[] = [],
) {
  return new Promise<{ events: BaseEvent[]; fin: string }>((resolve) => {
    const events: BaseEvent[] = [];
    middleware.run(input(tools), source).subscribe({
      next: (event) => events.push(event),
      error: (error: unknown) =>
        resolve({ events, fin: `erreur: ${(error as Error).message}` }),
      complete: () => resolve({ events, fin: "fin" }),
    });
  });
}

const arrete = (horsAgent: string[] = []) =>
  new AppelsEnCoursMiddleware({
    arretDemande: () => true,
    horsAgent: new Set(horsAgent),
  });

/** Les réponses émises, comme `[toolCallId, messageId, content]`, et le type de chaque événement. */
const lu = (events: BaseEvent[]) => ({
  types: events.map((event) => event.type),
  reponses: events
    .filter((event) => event.type === EventType.TOOL_CALL_RESULT)
    .map((event) => {
      const { toolCallId, messageId, content } = event as {
        toolCallId?: string;
        messageId?: string;
        content?: string;
      };
      return [toolCallId, messageId, content];
    }),
});

describe("AppelsEnCoursMiddleware (#535)", () => {
  test("avant le terminal du flux, jamais après : la vérification d'AG-UI refuse un événement après RUN_ERROR", async () => {
    const { events, fin } = await sortie(
      arrete(),
      new Source([
        debut,
        ...appel("relais", "message_bot"),
        { type: EventType.RUN_ERROR, message: "Arrêté." } as BaseEvent,
      ]),
    );
    expect(fin).toBe("fin");
    expect(lu(events)).toEqual({
      types: [
        EventType.RUN_STARTED,
        EventType.TOOL_CALL_START,
        EventType.TOOL_CALL_ARGS,
        EventType.TOOL_CALL_END,
        EventType.TOOL_CALL_RESULT,
        EventType.RUN_ERROR,
      ],
      reponses: [["relais", "maybe-run:relais", MAYBE_STILL_RUNNING]],
    });
  });

  test("un flux qui échoue après l'arrêt (le fetch coupé d'un collègue IA externe) : les réponses passent avant l'erreur", async () => {
    const { events, fin } = await sortie(
      arrete(),
      new Source(
        [debut, ...appel("envoi", "mcp__mail__send")],
        new Error("The operation was aborted."),
      ),
    );
    expect(fin).toBe("erreur: The operation was aborted.");
    expect(lu(events).reponses).toEqual([
      ["envoi", "maybe-run:envoi", MAYBE_RUN],
    ]);
  });

  test("ni un outil offert dans l'entrée du run, ni un outil du tour : un middleware ne les lance qu'après le pas", async () => {
    const { events } = await sortie(
      arrete(["report_refusal"]),
      new Source([
        debut,
        ...appel("offert", "mcp__notion__create_page"),
        ...appel("du-tour", "report_refusal"),
        ...appel("natif", "mcp__mail__send"),
      ]),
      ["mcp__notion__create_page"],
    );
    expect(lu(events).reponses).toEqual([
      ["natif", "maybe-run:natif", MAYBE_RUN],
    ]);
  });

  test("ni un appel encore ouvert (ses arguments coupés), ni un appel déjà répondu", async () => {
    const { events } = await sortie(
      arrete(),
      new Source([
        debut,
        ...appel("repondu", "mcp__mail__send"),
        {
          type: EventType.TOOL_CALL_RESULT,
          messageId: "r1",
          toolCallId: "repondu",
          content: "Sent.",
        } as BaseEvent,
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "coupe",
          toolCallName: "mcp__mail__send",
        } as BaseEvent,
      ]),
    );
    expect(lu(events).reponses).toEqual([["repondu", "r1", "Sent."]]);
  });

  test("rien pour un flux qui n'a pas été arrêté", async () => {
    const { events } = await sortie(
      new AppelsEnCoursMiddleware({
        arretDemande: () => false,
        horsAgent: new Set(),
      }),
      new Source([debut, ...appel("envoi", "mcp__mail__send")]),
    );
    expect(lu(events).reponses).toEqual([]);
  });

  test("rien pour un run qui s'est arrêté sur une interruption", async () => {
    const { events } = await sortie(
      arrete(),
      new Source([
        debut,
        ...appel("envoi", "mcp__mail__send"),
        {
          type: EventType.RUN_FINISHED,
          threadId: "conversation",
          runId: "tour",
          outcome: {
            type: "interrupt",
            interrupts: [{ id: "envoi", reason: "human_input" }],
          },
        } as BaseEvent,
      ]),
    );
    expect(lu(events).reponses).toEqual([]);
  });

  test("un calcul qui échoue laisse le flux finir tel quel : le tour rend sa conversation comme avant", async () => {
    const { events, fin } = await sortie(
      new AppelsEnCoursMiddleware({
        arretDemande: () => {
          throw new Error("Panne du drapeau.");
        },
        horsAgent: new Set(),
      }),
      new Source([debut, ...appel("envoi", "mcp__mail__send")]),
    );
    expect(fin).toBe("fin");
    expect(lu(events)).toEqual({
      types: [
        EventType.RUN_STARTED,
        EventType.TOOL_CALL_START,
        EventType.TOOL_CALL_ARGS,
        EventType.TOOL_CALL_END,
      ],
      reponses: [],
    });
  });
});
