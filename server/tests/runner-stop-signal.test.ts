// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, spyOn, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { observeDetachedRun } from "@openbot/toolkit/run-stop";
import { Observable, type Subscriber } from "rxjs";
import { runnerSansBase } from "./support/runner-local";

/**
 * L'arrêt demandé au runner local (`PostgresAgentRunner.stop`) est signalé aux observateurs du run
 * juste avant que l'agent ne soit interrompu (#31). Un observateur qui lève une erreur ne doit faire
 * perdre ni l'arrêt, que le runtime lirait comme un échec d'`abortRun` et annulerait, ni le signal
 * aux autres observateurs du même agent. L'erreur est journalisée.
 */

/** Un Bot qui commence à répondre et travaille jusqu'à ce qu'on l'interrompe. */
class WorkingAgent extends AbstractAgent {
  started = false;
  private working: Subscriber<BaseEvent> | undefined;
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.working = subscriber;
      this.started = true;
      subscriber.next({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
    });
  }
  override abortRun(): void {
    this.working?.complete();
    super.abortRun();
  }
}

const runner = runnerSansBase();
afterAll(() => runner.dispose());

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

test("un observateur de l'arrêt qui lève ne fait perdre ni l'arrêt, ni le signal aux autres observateurs", async () => {
  const threadId = "thread-observateur-qui-leve";
  const runId = "run-observateur-qui-leve";
  const agent = new WorkingAgent({ agentId: "bot_helper" });
  agent.threadId = threadId;
  const notified: string[] = [];
  // Le premier posé lève ; le second, posé après, doit être prévenu quand même.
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
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const ended = new Promise<void>((resolve, reject) => {
      runner
        .run({
          threadId,
          agent,
          input: {
            threadId,
            runId,
            state: {},
            messages: [],
            tools: [],
            context: [],
            forwardedProps: {},
          },
        })
        .subscribe({ error: reject, complete: resolve });
    });
    await until(() => agent.started, "the Bot to start");

    expect(await runner.stop({ threadId, runId })).toBe(true);
    // L'agent est interrompu : son run se termine.
    await ended;
    expect(notified).toEqual(["premier", "second"]);
    expect(
      errors.mock.calls.some((call) =>
        String(call[0]).includes("un observateur de l'arrêt a échoué"),
      ),
    ).toBe(true);
  } finally {
    errors.mockRestore();
  }
});
