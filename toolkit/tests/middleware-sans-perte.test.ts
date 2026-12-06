// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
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
});
