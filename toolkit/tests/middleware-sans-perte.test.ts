// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { lastValueFrom, Observable, toArray } from "rxjs";
import { MiddlewareSansPerte } from "../src/middleware-sans-perte";

/**
 * Escouade (#322) : un tour en erreur ne perd pas ses derniers événements dans `runNextWithState`.
 *
 * La source rend tout d'un coup, sans rendre la main à la boucle d'événements : deux morceaux de
 * texte, son RUN_ERROR, puis l'erreur. C'est ce que fait le runtime quand le fournisseur envoie ses
 * derniers morceaux et son erreur dans un même paquet. `runNextWithState` d'`@ag-ui/client` 1.0.2
 * laissait passer l'erreur devant les événements encore en file : ici, il ne passait que l'erreur.
 */

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Bonjour ?" }],
  tools: [],
  context: [],
  forwardedProps: {},
};

/** Un agent dont le tour rend `events`, puis finit sur `failure` s'il y en a une. */
class Source extends AbstractAgent {
  constructor(
    private readonly events: BaseEvent[],
    private readonly failure?: Error,
  ) {
    super({ initialMessages: input.messages });
  }
  run() {
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of this.events) subscriber.next(event);
      if (this.failure) subscriber.error(this.failure);
      else subscriber.complete();
    });
  }
}

/** Ce que rend `runNextWithState`, événement par événement, avec l'erreur qui le termine. */
class Relais extends MiddlewareSansPerte {
  run() {
    return new Observable<BaseEvent>();
  }
  suivre(next: AbstractAgent) {
    return this.runNextWithState(input, next);
  }
}

/** Le même, sur le `Middleware` d'`@ag-ui/client` 1.0.2 : ce que rendait un tour avant #322. */
class RelaisDOrigine extends Middleware {
  run() {
    return new Observable<BaseEvent>();
  }
  suivre(next: AbstractAgent) {
    return this.runNextWithState(input, next);
  }
}

const started = {
  type: EventType.RUN_STARTED,
  threadId: input.threadId,
  runId: input.runId,
} as BaseEvent;
const chunk = (delta: string) =>
  ({
    type: EventType.TEXT_MESSAGE_CHUNK,
    messageId: "reponse",
    role: "assistant",
    delta,
  }) as BaseEvent;
const runError = {
  type: EventType.RUN_ERROR,
  message: "Le fournisseur est en difficulté.",
} as BaseEvent;

async function suivi(source: Source) {
  const seen: { event: BaseEvent; messages: Message[] }[] = [];
  let failure: unknown;
  await new Promise<void>((resolve) => {
    new Relais().suivre(source).subscribe({
      next: (item) => seen.push(item),
      error: (error: unknown) => {
        failure = error;
        resolve();
      },
      complete: resolve,
    });
  });
  return { seen, failure };
}

describe("un middleware sans perte (#322)", () => {
  test("deux morceaux, le RUN_ERROR puis l'erreur, d'un coup : tout passe, puis la même erreur", async () => {
    const failure = new Error("Service surchargé.");
    const { seen, failure: ended } = await suivi(
      new Source([started, chunk("Un "), chunk("deux."), runError], failure),
    );
    expect(seen.map(({ event }) => event.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_ERROR,
    ]);
    expect(
      seen.flatMap(({ event }) =>
        event.type === EventType.TEXT_MESSAGE_CONTENT
          ? [(event as BaseEvent & { delta: string }).delta]
          : [],
      ),
    ).toEqual(["Un ", "deux."]);
    expect(seen.at(-1)?.event).toMatchObject({
      message: "Le fournisseur est en difficulté.",
    });
    // L'erreur rendue est celle de la source, pas une copie : qui lit l'usage qu'elle porte le retrouve.
    expect(ended).toBe(failure);
    // Les messages suivis avec chaque événement restent ceux de la bibliothèque, réponse comprise.
    expect(seen.at(-1)?.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Un deux.",
    });
  });

  test("un tour qui finit sans erreur finit de même, sans erreur ajoutée", async () => {
    const finished = {
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
    } as BaseEvent;
    const events = await lastValueFrom(
      new Relais()
        .suivre(new Source([started, chunk("Fini."), finished]))
        .pipe(toArray()),
    );
    expect(events.map(({ event }) => event.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
  });

  /*
   * Escouade (#344, point 6) : un tour sans erreur sort à l'identique des deux middlewares. La revue
   * de la PR 334 l'avait vérifié à la main, flux SSE par flux SSE ; ce test le tient. Tout ce qui
   * sort est comparé : chaque événement, les messages et l'état suivis avec lui, et la fin du flux.
   */
  test("un tour sans erreur, texte, raisonnement et appel d'outil : la même sortie qu'avec le Middleware d'origine", async () => {
    const source = () =>
      new Source([
        started,
        {
          type: EventType.STATE_SNAPSHOT,
          snapshot: { etape: "recherche" },
        } as BaseEvent,
        { type: EventType.REASONING_START, messageId: "pensee" } as BaseEvent,
        {
          type: EventType.REASONING_MESSAGE_START,
          messageId: "pensee",
          role: "reasoning",
        } as BaseEvent,
        {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: "pensee",
          delta: "Il faut le tableau ",
        } as BaseEvent,
        {
          type: EventType.REASONING_MESSAGE_CONTENT,
          messageId: "pensee",
          delta: "des devis.",
        } as BaseEvent,
        {
          type: EventType.REASONING_MESSAGE_END,
          messageId: "pensee",
        } as BaseEvent,
        { type: EventType.REASONING_END, messageId: "pensee" } as BaseEvent,
        chunk("J'ouvre "),
        chunk("le tableau."),
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "appel",
          toolCallName: "computer_navigate",
          parentMessageId: "reponse",
        } as BaseEvent,
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: "appel",
          delta: '{"url":',
        } as BaseEvent,
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: "appel",
          delta: '"https://devis.exemple.fr"}',
        } as BaseEvent,
        { type: EventType.TOOL_CALL_END, toolCallId: "appel" } as BaseEvent,
        {
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
        } as BaseEvent,
      ]);
    const sansPerte = await lastValueFrom(
      new Relais().suivre(source()).pipe(toArray()),
    );
    const origine = await lastValueFrom(
      new RelaisDOrigine().suivre(source()).pipe(toArray()),
    );
    expect(sansPerte).toEqual(origine);
    // Les deux sorties sont les bonnes, et non deux sorties fausses de la même façon.
    expect(sansPerte.map(({ event }) => event.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.STATE_SNAPSHOT,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.RUN_FINISHED,
    ]);
    const fin = sansPerte.at(-1);
    expect(fin?.state).toEqual({ etape: "recherche" });
    expect(fin?.messages).toMatchObject([
      { id: "q", role: "user" },
      {
        id: "pensee",
        role: "reasoning",
        content: "Il faut le tableau des devis.",
      },
      {
        id: "reponse",
        role: "assistant",
        content: "J'ouvre le tableau.",
        toolCalls: [
          {
            id: "appel",
            function: {
              name: "computer_navigate",
              arguments: '{"url":"https://devis.exemple.fr"}',
            },
          },
        ],
      },
    ]);
  });
});
