import { AsyncLocalStorage } from "node:async_hooks";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable, type Subscription } from "rxjs";
import { withApprovalContext } from "./continuation";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "./headless-tools";
import type { AuditInitiator } from "./initiator";
import { MiddlewareSansPerte } from "./middleware-sans-perte";

export { OPENBOT_WAITING_METADATA };

type NativeRun = {
  input: RunAgentInput;
  messages: Message[];
  state: unknown;
  waiting?: HeadlessToolSuspension;
  pending: Set<Promise<unknown>>;
  abort(): void;
  waitForCall(id: string): Promise<void>;
  suspend(error: HeadlessToolSuspension): Promise<void>;
};
const nativeRuns = new AsyncLocalStorage<NativeRun>();

/**
 * The run a built-in Bot's tools belong to, held by the agent that runs them.
 *
 * THE SCOPE DOES NOT SURVIVE THE MODEL'S STREAM ON BUN. The AI SDK runs a step's tools when the
 * provider's stream ends, from the provider's `flush`, and Bun calls a stream's `flush` with no
 * async context when the end of a fetched body arrives on its own, after the last event: the way a
 * real provider closes its connection a moment after it has finished. So every native tool call in a
 * real conversation ran with no run in scope, and so with no approval context: the gate had no
 * conversation to ask in, and a send to other people was refused outright as "not part of a run
 * that can ask". A fake model that closes its body with its last event keeps the scope, which is how
 * this went unseen.
 *
 * SO THE RUN IS CARRIED BY THE TOOL, NOT LOOKED UP. An agent holds one of these, wraps each of its
 * tools with {@link withinNativeRun}, and hands it to {@link nativeApprovalRun}, which puts the run
 * in it when the run starts. A tool then re-enters exactly that run, however the call reached it.
 * An agent runs one run at a time (a built-in agent refuses a second while one is open), so the run
 * a tool finds is the one that called it by construction. Looking the run up by the call's id
 * instead matched across every person's open runs, and call ids are not unique: two runs numbering
 * their calls alike could fail a call, or ask in another person's conversation.
 */
export type NativeRunScope = { run?: NativeRun };
export const nativeRunScope = (): NativeRunScope => ({});

/** A tool's execute, re-entering the run its agent is in when it is called. */
export function withinNativeRun<A extends unknown[], R>(
  scope: NativeRunScope,
  execute: (...args: A) => R,
): (...args: A) => R {
  return (...args) => {
    const run = scope.run;
    // Only the agent's own run calls its tools, so a call with none has no conversation to ask in.
    if (!run)
      throw new Error(
        "This tool call is not part of a conversation, so it was not run.",
      );
    return nativeRuns.run(run, () => execute(...args));
  };
}

export async function executeNativeApprovalTool<T>(
  name: string,
  args: unknown,
  toolCallId: string | undefined,
  initiator: AuditInitiator | undefined,
  execute: () => Promise<T>,
): Promise<T> {
  const run = nativeRuns.getStore();
  if (!run || !toolCallId) return execute();
  if (run.waiting) throw run.waiting;
  await run.waitForCall(toolCallId);
  if (run.waiting) throw run.waiting;
  const callMessage = run.messages.find(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.id === toolCallId),
  );
  if (!callMessage)
    throw new Error(
      "The native tool call was not captured in its AG-UI conversation.",
    );
  const continuation = {
    runId: run.input.runId,
    threadId: run.input.threadId,
    toolCallId,
    toolName: name,
    args,
    messages: run.messages,
    state: run.state,
    context: run.input.context,
    forwardedProps: run.input.forwardedProps,
    initiator,
  };
  const pending = Promise.resolve().then(() =>
    withApprovalContext(continuation, execute),
  );
  run.pending.add(pending);
  try {
    return await pending;
  } catch (error) {
    if (error instanceof HeadlessToolSuspension && !run.waiting) {
      run.waiting = error;
      await run.suspend(error);
    }
    throw error;
  } finally {
    run.pending.delete(pending);
  }
}

class NativeStream extends AbstractAgent {
  constructor(
    private readonly source: () => Observable<BaseEvent>,
    input: RunAgentInput,
  ) {
    super({ initialMessages: input.messages, initialState: input.state });
  }
  run() {
    return this.source();
  }
}
/**
 * Sans perte (#322) : un tour en erreur rend tous ses événements avant l'erreur, le dernier morceau
 * de texte ou de raisonnement et le RUN_ERROR du runtime compris. Voir {@link MiddlewareSansPerte}.
 */
class NativeApprovalMiddleware extends MiddlewareSansPerte {
  constructor(private readonly scope?: NativeRunScope) {
    super();
  }
  run(input: RunAgentInput, next: AbstractAgent) {
    return new Observable<BaseEvent>((subscriber) => {
      let subscription: Subscription | undefined;
      const captured = new Set<string>();
      // #1128. AG-UI processes one event at a time. An approval can interrupt a neighbouring
      // call between START and END. A synthetic END could make a downstream tool execute partial
      // arguments. Keep streaming normally until a tool can suspend. While it can, publish
      // overlapping calls together at their last real END, in the order received.
      const open = new Set<string>();
      const held: { id: string; event: BaseEvent }[] = [];
      const heldIds = new Set<string>();
      const flush = (interrupted = false) => {
        for (const { id, event } of held)
          if (!interrupted || !open.has(id)) subscriber.next(event);
        held.length = 0;
        heldIds.clear();
      };
      const awaiting = new Map<
        string,
        {
          resolve(): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();
      const run: NativeRun = {
        input,
        messages: input.messages,
        state: input.state,
        pending: new Set(),
        abort: () => subscriber.complete(),
        waitForCall(id) {
          if (captured.has(id) && !open.size) return Promise.resolve();
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              awaiting.delete(id);
              reject(
                new Error(
                  captured.has(id)
                    ? "A parallel tool call is still open in AG-UI."
                    : "The native tool call was not emitted through AG-UI.",
                ),
              );
            }, 2_000);
            awaiting.set(id, { resolve, reject, timer });
          });
        },
        async suspend(error) {
          // Stop the provider, then let every call it already started settle before ending the run.
          // Unsubscribing alone cannot cancel a database transaction: another call may still be
          // opening an approval. A subagent withdraws those requests after this terminal event.
          subscription?.unsubscribe();
          await Promise.allSettled(run.pending);
          if (subscriber.closed) return;
          flush(true);
          subscriber.next({
            type: EventType.CUSTOM,
            name: "openbot.headless.waiting",
            value: { ...error.waiting, message: error.message },
          });
          subscriber.next({
            type: EventType.RUN_FINISHED,
            runId: input.runId,
            threadId: input.threadId,
            outcome: {
              type: "interrupt",
              interrupts: [
                {
                  id: String(
                    error.waiting.continuation &&
                      typeof error.waiting.continuation === "object" &&
                      "toolCallId" in error.waiting.continuation
                      ? error.waiting.continuation.toolCallId
                      : (error.waiting.requestId ?? "approval"),
                  ),
                  reason: "human_input",
                  message: error.message,
                  // Also on the interrupt: a run relayed through Intelligence arrives without the
                  // CUSTOM event above, and the interrupt is what a headless turn still sees.
                  metadata: {
                    [OPENBOT_WAITING_METADATA]: {
                      ...error.waiting,
                      message: error.message,
                    },
                  },
                },
              ],
            },
          });
          subscriber.complete();
        },
      };
      // Kept after the run ends: a call still arriving belongs to it, and finds it waiting or done.
      if (this.scope) this.scope.run = run;
      subscription = nativeRuns.run(run, () =>
        this.runNextWithState(input, next).subscribe({
          next({ event, messages, state }) {
            if (run.waiting) return;
            run.messages = messages;
            run.state = state;
            const id =
              event.type === EventType.REASONING_ENCRYPTED_VALUE &&
              event.subtype === "tool-call"
                ? event.entityId
                : event.toolCallId;
            if (
              event.type === EventType.TOOL_CALL_START &&
              typeof id === "string"
            ) {
              open.add(id);
              if (run.pending.size || held.length) heldIds.add(id);
            }
            if (
              event.type === EventType.TOOL_CALL_END &&
              typeof id === "string"
            ) {
              open.delete(id);
              captured.add(id);
            }
            // Keep independent events (including earlier results) live. Only an interruption
            // discards incomplete calls. Normal termination still goes through AG-UI checks.
            if (event.type === EventType.RUN_ERROR) flush();
            if (event.type === EventType.RUN_FINISHED)
              flush(
                (event.outcome as { type?: string } | undefined)?.type ===
                  "cancelled",
              );
            if (typeof id === "string" && heldIds.has(id)) {
              held.push({ id, event });
              if (!open.size) flush();
            } else subscriber.next(event);
            // Do not admit a tool while a previously streamed neighbour is still open.
            if (!open.size && event.type === EventType.TOOL_CALL_END) {
              for (const [callId, pending] of awaiting) {
                if (!captured.has(callId)) continue;
                clearTimeout(pending.timer);
                awaiting.delete(callId);
                pending.resolve();
              }
            }
          },
          error: (error) => {
            flush();
            subscriber.error(error);
          },
          complete: () => {
            flush();
            subscriber.complete();
          },
        }),
      );
      return () => {
        subscription?.unsubscribe();
        held.length = 0;
        heldIds.clear();
        for (const pending of awaiting.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("The native tool run was stopped."));
        }
        awaiting.clear();
      };
    });
  }
}
export function nativeApprovalRun(
  input: RunAgentInput,
  source: () => Observable<BaseEvent>,
  /** Where this run is put for the agent's tools to find. See {@link NativeRunScope}. */
  scope?: NativeRunScope,
) {
  return new NativeApprovalMiddleware(scope).run(
    input,
    new NativeStream(source, input),
  );
}
