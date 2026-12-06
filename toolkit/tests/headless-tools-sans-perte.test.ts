// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import { lastValueFrom, Observable, toArray } from "rxjs";
import { HeadlessToolsMiddleware } from "../src/headless-tools";

/**
 * Escouade (#344) : les outils qu'Escouade répond à la place du navigateur ne perdent plus le dernier
 * morceau d'un tour en erreur.
 *
 * `HeadlessToolsMiddleware` se pose sur le tour d'un agent externe à qui le serveur répond des outils
 * (`server/src/copilot.ts`), et sur chaque tour sans navigateur (`run-turn.ts`) : tâche programmée,
 * relais, messagerie. Il passait par `runNextWithState` d'`@ag-ui/client` 1.0.2, qui laisse l'erreur
 * de la source passer devant les événements encore en file (#322). Un agent dont la connexion tombe
 * juste après son dernier morceau, ou un tour qui rend son dernier morceau, son RUN_ERROR et son
 * erreur d'un seul bloc, perdait ce morceau : la personne ne lisait que l'erreur.
 *
 * Chaque flux sort par `verifyEvents`, la vérification que le client AG-UI applique ensuite.
 */

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Quel devis ?" }],
  tools: [],
  context: [],
  forwardedProps: {},
};

/**
 * Un agent qui rend ses événements par paquets. Un paquet arrive d'un coup, sans rendre la main à la
 * boucle d'événements ; entre deux paquets, elle tourne. `failure` termine le dernier paquet.
 */
class Source extends AbstractAgent {
  constructor(
    private readonly packets: BaseEvent[][],
    private readonly failure?: Error,
  ) {
    super({ initialMessages: input.messages });
  }
  run() {
    return new Observable<BaseEvent>((subscriber) => {
      let stopped = false;
      void (async () => {
        for (const [index, packet] of this.packets.entries()) {
          if (index > 0) await new Promise((resolve) => setTimeout(resolve, 5));
          if (stopped) return;
          for (const event of packet) subscriber.next(event);
        }
        if (this.failure) subscriber.error(this.failure);
        else subscriber.complete();
      })();
      return () => {
        stopped = true;
      };
    });
  }
}

/** Un outil qu'Escouade répond pour l'agent, jamais appelé ici. */
const tools = [
  {
    definition: {
      name: "openbot_memory_search",
      description: "Chercher dans la mémoire.",
      parameters: { type: "object", properties: {} },
    },
    execute: async () => "rien",
  },
];

/** Tout ce que le middleware rend, passé par la vérification du client AG-UI. */
function sortie(source: Source) {
  return lastValueFrom(
    new HeadlessToolsMiddleware(tools)
      .run(input, source)
      .pipe(verifyEvents(false), toArray()),
  );
}

const started = {
  type: EventType.RUN_STARTED,
  threadId: input.threadId,
  runId: input.runId,
} as BaseEvent;
const opened = {
  type: EventType.TEXT_MESSAGE_START,
  messageId: "reponse",
  role: "assistant",
} as BaseEvent;
const content = (delta: string) =>
  ({
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: "reponse",
    delta,
  }) as BaseEvent;
const texte = (events: BaseEvent[]) =>
  events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => (event as BaseEvent & { delta: string }).delta)
    .join("");

describe("les outils répondus par Escouade, sans perte (#344)", () => {
  test("agent externe : la connexion tombe juste après le dernier morceau, le morceau sort, puis une seule erreur", async () => {
    const events = await sortie(
      new Source(
        [[started, opened, content("Le devis ")], [content("est prêt.")]],
        new Error("La connexion à l'agent a été coupée."),
      ),
    );
    expect(texte(events)).toBe("Le devis est prêt.");
    const failures = events.filter(
      (event) => event.type === EventType.RUN_ERROR,
    );
    expect(failures).toEqual([
      {
        type: EventType.RUN_ERROR,
        code: "OPENBOT_HEADLESS_TOOL_ERROR",
        message: "La connexion à l'agent a été coupée.",
      } as BaseEvent,
    ]);
    expect(events.at(-1)).toBe(failures[0] as BaseEvent);
  });

  test("tour sans navigateur : le dernier morceau, le RUN_ERROR et l'erreur d'un bloc, le morceau sort, puis ce RUN_ERROR, une fois", async () => {
    // Ce que rend un collègue IA intégré quand le fournisseur envoie son dernier morceau et son erreur
    // d'un bloc : la validation native rend tout, son RUN_ERROR, puis l'erreur (`native-approval.ts`).
    const runError = {
      type: EventType.RUN_ERROR,
      message:
        "Your model provider is having problems right now. Wait a few minutes, then try again.",
    } as BaseEvent;
    const events = await sortie(
      new Source(
        [
          [started, opened, content("Le devis ")],
          [content("est prêt."), runError],
        ],
        new Error("AI SDK stream error"),
      ),
    );
    expect(texte(events)).toBe("Le devis est prêt.");
    const failures = events.filter(
      (event) => event.type === EventType.RUN_ERROR,
    );
    // Celui du tour, qui dit l'erreur dans ses mots, et pas un second fait de l'erreur qui suit.
    expect(failures).toEqual([runError]);
    expect(events.at(-1)).toBe(failures[0] as BaseEvent);
  });

  test("un tour qui finit sans erreur finit de même", async () => {
    const finished = {
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
    } as BaseEvent;
    const events = await sortie(
      new Source([
        [started, opened, content("Le devis ")],
        [
          content("est prêt."),
          {
            type: EventType.TEXT_MESSAGE_END,
            messageId: "reponse",
          } as BaseEvent,
          finished,
        ],
      ]),
    );
    expect(events.map((event) => event.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
    expect(texte(events)).toBe("Le devis est prêt.");
  });
});
