import { afterAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { Observable, type Subscriber } from "rxjs";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import {
  createLocalThreadLock,
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { runnerSansBase } from "./support/runner-local";

/**
 * Un tour headless (une routine, un relais entre Bots) que son hôte arrête, sur le runner local
 * d'Escouade : le run s'arrête, le tour dit qu'il a été annulé, et la conversation est rendue, si
 * bien qu'un tour suivant peut la reprendre.
 *
 * Jusqu'au retrait d'Intelligence (#9), ce fichier vérifiait aussi qu'un arrêt était enregistré
 * chez CopilotKit Intelligence avant l'événement final du run. Ce mode n'existe plus : un arrêt ne
 * s'enregistre nulle part ailleurs que dans le runtime. L'expiration d'un verrou non renouvelé est
 * couverte par `local-thread-platform.test.ts`.
 */

const OWNER = "user_owner";
const AGENT = "bot_helper";

const runner = runnerSansBase();
const platform = createLocalThreadPlatform(runner);

afterAll(() => {
  runner.dispose();
});

/** Un Bot qui démarre puis travaille jusqu'à ce qu'on l'arrête. */
class WorkingAgent extends AbstractAgent {
  static started = 0;
  private working: Subscriber<BaseEvent> | undefined;
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.working = subscriber;
      WorkingAgent.started += 1;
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

/** Un Bot qui répond et finit. */
class AnsweringAgent extends AbstractAgent {
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const ids = { threadId: input.threadId, runId: input.runId };
      for (const event of [
        { type: EventType.RUN_STARTED, ...ids },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: `reply-${input.runId}`,
          role: "assistant",
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: `reply-${input.runId}`,
          delta: "Done.",
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: `reply-${input.runId}` },
        { type: EventType.RUN_FINISHED, ...ids },
      ])
        subscriber.next(event as BaseEvent);
      subscriber.complete();
    });
  }
}

function headlessTurn(agent: () => AbstractAgent) {
  return createTurnRunner({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: platform,
    runner: serverRunnerView(runner),
    buildAgentFor: async () => agent(),
    heartbeatMs: 60_000,
  });
}

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** La conversation est rendue : aucun verrou ne la tient et aucun run n'y tourne. */
function released(threadId: string): boolean {
  return (
    !runner.locks.blocks(threadId, "a-later-run") &&
    !ɵGLOBAL_STORE.peek(threadId)?.isRunning
  );
}

/** Un tour qui travaille jusqu'à ce que son hôte l'annule, annulé dès qu'il a démarré. */
async function cancelledTurn(threadId: string) {
  const controller = new AbortController();
  const started = WorkingAgent.started;
  const turn = headlessTurn(() => new WorkingAgent())({
    ownerUserId: OWNER,
    routineId: "routine_standup",
    agentId: AGENT,
    threadId,
    runId: `run-${threadId}`,
    instruction: "Post the standup summary.",
    signal: controller.signal,
  });
  await until(() => WorkingAgent.started > started, "the Bot to start");
  controller.abort();
  return turn.then(
    () => "finished",
    (error: unknown) => (error instanceof Error ? error.message : "failed"),
  );
}

test("un tour headless que son hôte arrête est annulé et rend la conversation", async () => {
  expect(await cancelledTurn("thread-cancelled")).toBe(
    "The headless turn was cancelled.",
  );
  await until(() => released("thread-cancelled"), "the thread to be released");

  // La conversation rendue reprend : un tour suivant y répond.
  const { replyText } = await headlessTurn(() => new AnsweringAgent())({
    ownerUserId: OWNER,
    routineId: "routine_standup",
    agentId: AGENT,
    threadId: "thread-cancelled",
    instruction: "Post the standup summary.",
  });
  expect(replyText).toBe("Done.");
});

test("un tour qui finit donne sa réponse et rend la conversation", async () => {
  const { replyText } = await headlessTurn(() => new AnsweringAgent())({
    ownerUserId: OWNER,
    routineId: "routine_standup",
    agentId: AGENT,
    threadId: "thread-finished",
    instruction: "Post the standup summary.",
  });
  expect(replyText).toBe("Done.");
  expect(released("thread-finished")).toBe(true);
});

test("un relais entre Bots mis en pause s'arrête avec la raison de la pause et rend sa conversation", async () => {
  const pause = new AbortController();
  const started = WorkingAgent.started;
  const hop = createHandoffDelivery({
    ecart: async () => null,
    admission: async () => pause.signal,
    agentFor: async () => new WorkingAgent(),
    history: async () => [],
    newRunId: () => "run-paused-hop",
    mintThreadId: () => "thread-paused-hop",
    lock: createLocalThreadLock({ locks: runner.locks }),
    runner: serverRunnerView(runner) as never,
  })
    .deliver({
      work: {
        fromBotId: "assistant",
        toBotId: "researcher",
        actorId: OWNER,
        threadId: "thread-asking",
        runId: "run-asking",
        depth: 1,
        task: "find the outage window",
      },
      message: "m",
      shown: "s",
      assertion: "signed",
    })
    .then(
      () => "delivered",
      (error: unknown) => (error instanceof Error ? error.message : "failed"),
    );
  await until(() => WorkingAgent.started > started, "the Bot to start");
  pause.abort(new Error("The Bot was paused."));
  expect(await hop).toBe("The Bot was paused.");
  await until(
    () => released("thread-paused-hop"),
    "the hop's thread to be released",
  );
});
