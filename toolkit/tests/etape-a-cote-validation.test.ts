// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { lastValueFrom, Observable, toArray } from "rxjs";
import { HeadlessToolsMiddleware } from "../src/headless-tools";

/**
 * Escouade (#535, point 2) : une action d'ordinateur demandée dans le même pas qu'un appel natif qui
 * s'arrête pour attendre la personne. Le pas de l'agent finit sur une interruption (la validation
 * native) ; le middleware des outils du tour exécute quand même l'action d'ordinateur, qu'il possède,
 * avant de transmettre l'interruption. Sa réponse entre dans la conversation, mais pas dans
 * l'instantané de la reprise, pris quand l'appel natif a commencé : la reprise doit la relire dans
 * la conversation enregistrée (`notRunBeside`), et non lui répondre « Not run ».
 */

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Envoie, puis clique." }],
  tools: [{ name: "computer_click", description: "", parameters: {} }],
  context: [],
  forwardedProps: {},
};

/** Le pas d'un collègue IA intégré dont l'envoi attend la personne (`NativeApprovalMiddleware`). */
class PasInterrompu extends AbstractAgent {
  run() {
    return new Observable<BaseEvent>((subscriber) => {
      const events = [
        {
          type: EventType.RUN_STARTED,
          threadId: "conversation",
          runId: "tour",
        },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "envoi",
          toolCallName: "mcp__mail__send",
          parentMessageId: "a1",
        },
        { type: EventType.TOOL_CALL_ARGS, toolCallId: "envoi", delta: "{}" },
        { type: EventType.TOOL_CALL_END, toolCallId: "envoi" },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "clic",
          toolCallName: "computer_click",
          parentMessageId: "a1",
        },
        { type: EventType.TOOL_CALL_ARGS, toolCallId: "clic", delta: "{}" },
        { type: EventType.TOOL_CALL_END, toolCallId: "clic" },
        {
          type: EventType.CUSTOM,
          name: "openbot.headless.waiting",
          value: { kind: "approval", message: "Waiting." },
        },
        {
          type: EventType.RUN_FINISHED,
          threadId: "conversation",
          runId: "tour",
          outcome: {
            type: "interrupt",
            interrupts: [
              { id: "envoi", toolCallId: "envoi", reason: "human_input" },
            ],
          },
        },
      ];
      for (const event of events) subscriber.next(event as BaseEvent);
      subscriber.complete();
    });
  }
}

test("le clic demandé à côté d'un envoi qui attend part quand même, et sa réponse entre dans la conversation (#535)", async () => {
  const clics: string[] = [];
  const middleware = new HeadlessToolsMiddleware([
    {
      definition: { name: "computer_click", description: "", parameters: {} },
      execute: async (_args, { toolCallId }) => {
        clics.push(toolCallId);
        return '{"ok":true}';
      },
    },
  ]);
  const events = await lastValueFrom(
    middleware.run(input, new PasInterrompu()).pipe(toArray()),
  );
  expect(clics).toEqual(["clic"]);
  expect(
    events
      .filter((event) => event.type === EventType.TOOL_CALL_RESULT)
      .map((event) => (event as { toolCallId?: string }).toolCallId),
  ).toEqual(["clic"]);
  // Puis l'interruption de l'envoi, qui attend toujours la personne.
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_FINISHED,
    outcome: { type: "interrupt" },
  });
});
