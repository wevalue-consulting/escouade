import { AsyncLocalStorage } from "node:async_hooks";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable, type Subscription, tap } from "rxjs";
import { withApprovalContext } from "./continuation";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "./headless-tools";
import type { AuditInitiator } from "./initiator";
import { MiddlewareSansPerte } from "./middleware-sans-perte";

export { OPENBOT_WAITING_METADATA };

type Assistant = Extract<Message, { role: "assistant" }>;
type PendingStep = {
  /** Escouade (#1463) : l'appel que ce pas a admis. */
  toolCallId: string;
  messages: Message[];
  peers: Set<string>;
  collecting: boolean;
};

function stepOf(messages: Message[], id: string) {
  return messages.find(
    (message): message is Assistant =>
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.id === id) === true,
  );
}

const orderOf = (messages: Message[]) =>
  new Map(messages.map((message, index) => [message.id, index]));

const inOrder =
  (rank: ReadonlyMap<string, number>) => (a: Message, b: Message) =>
    (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size);

// The runtime can change parent when streaming text, or omit it. Restore only
// the newly completed call, in its original message and in publication order.
function includeCompletedCall(
  step: PendingStep,
  current: Message[],
  id: string,
) {
  const owner = stepOf(current, id);
  if (!owner) return;
  const prior = step.messages.find((message) => message.id === owner.id);
  if (prior?.role === "assistant") {
    const ids = new Set(prior.toolCalls?.map((call) => call.id));
    ids.add(id);
    prior.toolCalls = owner.toolCalls?.filter((call) => ids.has(call.id));
  } else if (!prior) {
    // The parent may have acquired text in a later step while this call was
    // open. Text from our own step already has a message in the snapshot.
    step.messages.push({
      id: owner.id,
      role: owner.role,
      ...(owner.subagentRunId !== undefined && {
        subagentRunId: owner.subagentRunId,
      }),
      toolCalls: owner.toolCalls?.filter((call) => call.id === id),
    });
    step.messages.sort(inOrder(orderOf(current)));
  }
}

// A tool may reach its gate before CopilotKit has streamed the text of the
// same step. Keep just that assistant text in the snapshot. Its parent can
// also own unfinished calls, which only includeCompletedCall may admit.
function includePublishedText(
  step: PendingStep,
  text: Assistant,
  reorder?: ReadonlyMap<string, number>,
) {
  const prior = step.messages.find((message) => message.id === text.id);
  if (prior?.role === "assistant") {
    prior.content = text.content;
  } else if (!prior) {
    step.messages.push({ ...text, toolCalls: undefined });
  }
  // A published text can overtake a call held behind a slower neighbour.
  if (reorder) step.messages.sort(inOrder(reorder));
}

type NativeRun = {
  input: RunAgentInput;
  messages(): Message[];
  state: unknown;
  waiting?: HeadlessToolSuspension;
  stopped?: Error;
  open: ReadonlySet<string>;
  pending: Map<Promise<unknown>, PendingStep>;
  /** Escouade (#2100) : les appels complets chez le fournisseur, annoncés dans le fil ou non. */
  complete: Set<string>;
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
  if (!run) return execute();
  if (run.stopped) throw run.stopped;
  if (!toolCallId) return execute();
  if (run.waiting) throw run.waiting;
  run.complete.add(toolCallId);
  await run.waitForCall(toolCallId);
  await completeCallsCaptured(run);
  if (run.stopped) throw run.stopped;
  if (run.waiting) throw run.waiting;
  const messages = run.messages();
  const callMessage = stepOf(messages, toolCallId);
  if (!callMessage)
    throw new Error(
      "The native tool call was not captured in its AG-UI conversation.",
    );
  // Keep the admission snapshot. Calls still open, even under a different parent,
  // can join it at their END. Results that come later stay out of this snapshot.
  const step: PendingStep = {
    toolCallId,
    messages: messages.map((message) =>
      message.role === "assistant"
        ? { ...message, toolCalls: message.toolCalls?.slice() }
        : message,
    ),
    peers: new Set(run.open),
    collecting: true,
  };
  const continuation = {
    runId: run.input.runId,
    threadId: run.input.threadId,
    toolCallId,
    toolName: name,
    args,
    messages: step.messages,
    state: run.state,
    context: run.input.context,
    forwardedProps: run.input.forwardedProps,
    initiator,
  };
  const pending = Promise.resolve().then(() => {
    // Stop can land after capture, while this callback is still queued.
    if (run.stopped) throw run.stopped;
    return withApprovalContext(continuation, execute);
  });
  run.pending.set(pending, step);
  try {
    return await pending;
  } catch (error) {
    if (
      error instanceof HeadlessToolSuspension &&
      !run.waiting &&
      !run.stopped
    ) {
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
    // Capture the run here, synchronously inside nativeRuns.run. The provider may lose
    // async context. Stop admitting tools at the source, before runNextWithState queues
    // the terminal event, while still letting AG-UI drain every event already emitted.
    const run = nativeRuns.getStore();
    if (!run) throw new Error("Missing native tool run.");
    const stop = () => {
      run.stopped ??= new Error("The native tool run was stopped.");
    };
    return this.source().pipe(
      tap({
        next(event) {
          if (event.type === EventType.TOOL_CALL_END)
            run.complete.add(String(event.toolCallId));
          if (
            event.type === EventType.RUN_FINISHED ||
            event.type === EventType.RUN_ERROR
          )
            stop();
        },
        error: stop,
        complete: stop,
      }),
    );
  }
}

/**
 * Escouade (#2100) : attend que chaque appel complet du pas soit dans la conversation.
 *
 * Le fournisseur lance tous les outils d'un pas d'un coup, quand il a fini de répondre ; leurs
 * événements arrivent encore, un par un. Une carte ouverte par le premier s'enregistrait avec les
 * appels annoncés jusque-là : sur vingt, la fin de la liste manquait à la reprise, même faite.
 *
 * Complet : lancé, ou dont la fin est sortie du fournisseur (`NativeStream`). La seconde voie compte un
 * appel qui ne passe jamais ici : ses arguments sont refusés, ou l'outil est celui de la surface.
 *
 * Jamais un appel seulement commencé : un fournisseur peut attendre un outil pour finir d'en décrire un
 * autre (#1128). Un appel lancé que rien n'annonce échoue de son côté (`waitForCall`) et sort de la
 * liste : il ne retient les autres qu'une fois.
 */
async function completeCallsCaptured(run: NativeRun): Promise<void> {
  const awaited = new Set<string>();
  let fresh: string[];
  do {
    // Un tour de boucle : le fournisseur lance le reste du même pas.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fresh = [...run.complete].filter((id) => !awaited.has(id));
    for (const id of fresh) awaited.add(id);
    await Promise.allSettled(fresh.map((id) => run.waitForCall(id)));
  } while (fresh.length && !run.waiting && !run.stopped);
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
      // #1128. An approval can interrupt a neighbouring call between START and END.
      // Even the first START can belong to the slower call. Publish overlapping calls
      // together in START order (click before typing), without delaying execution of a
      // native tool past its own END. Never invent an END for incomplete arguments.
      let messages = input.messages;
      const open = new Set<string>();
      let held: { id: string; event: BaseEvent }[] = [];
      const heldIds = new Set<string>();
      // Text keeps streaming even when it overtakes a held tool call. Use the same
      // message order for a continuation as the client sees when it applies our events.
      let published = orderOf(input.messages);
      let interleaved = false;
      // #1154. Track only what the client saw, including START without a delta.
      const openTexts = new Set<string>();
      const publish = (event: BaseEvent) => {
        if (typeof event.messageId === "string") {
          if (event.type === EventType.TEXT_MESSAGE_START)
            openTexts.add(event.messageId);
          if (event.type === EventType.TEXT_MESSAGE_END)
            openTexts.delete(event.messageId);
        }
        if (event.type === EventType.MESSAGES_SNAPSHOT) {
          published = orderOf(messages);
          interleaved = false;
        }
        const id =
          event.type === EventType.TOOL_CALL_START
            ? (event.parentMessageId ?? event.toolCallId)
            : event.messageId;
        if (typeof id === "string" && !published.has(id)) {
          if (held.length) interleaved = true;
          published.set(id, published.size);
        }
        if (
          run.pending.size &&
          (event.type === EventType.TEXT_MESSAGE_START ||
            event.type === EventType.TEXT_MESSAGE_CONTENT)
        ) {
          const text = messages.find(
            (message) => message.id === event.messageId,
          );
          if (text?.role === "assistant") {
            const reorder =
              interleaved && event.type === EventType.TEXT_MESSAGE_START
                ? published
                : undefined;
            for (const step of run.pending.values())
              if (step.collecting) includePublishedText(step, text, reorder);
          }
        }
        subscriber.next(event);
      };
      const flush = () => {
        const parts = held;
        held = [];
        heldIds.clear();
        for (const { id, event } of parts) if (!open.has(id)) publish(event);
      };
      const interrupt = () => {
        flush();
        // An interrupted text ends at its last published fragment. An incomplete
        // tool call, by contrast, must never be made executable by an invented END.
        for (const messageId of openTexts)
          publish({ type: EventType.TEXT_MESSAGE_END, messageId });
      };
      const awaiting = new Map<
        string,
        {
          promise: Promise<void>;
          resolve(): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();
      const run: NativeRun = {
        input,
        messages() {
          // A continuation must not retain an unfinished call that an interruption drops.
          const ordered = interleaved
            ? messages.toSorted(inOrder(published))
            : messages;
          if (!open.size) return ordered;
          return ordered.flatMap((message): Message[] => {
            if (message.role !== "assistant" || !message.toolCalls?.length)
              return [message];
            const toolCalls = message.toolCalls.filter(
              (call) => !open.has(call.id),
            );
            if (toolCalls.length === message.toolCalls.length) return [message];
            if (!toolCalls.length && !message.content) return [];
            return [{ ...message, toolCalls }];
          });
        },
        state: input.state,
        open,
        pending: new Map(),
        complete: new Set(),
        abort() {
          run.stopped = new Error("The native tool run was stopped.");
          interrupt();
          subscriber.complete();
        },
        waitForCall(id) {
          if (captured.has(id)) return Promise.resolve();
          const already = awaiting.get(id);
          if (already) return already.promise;
          const { promise, resolve, reject } = Promise.withResolvers<void>();
          const timer = setTimeout(() => {
            awaiting.delete(id);
            run.complete.delete(id);
            reject(
              new Error("The native tool call was not emitted through AG-UI."),
            );
          }, 2_000);
          awaiting.set(id, { promise, resolve, reject, timer });
          return promise;
        },
        async suspend(error) {
          // Stop the provider, then let every call it already started settle before ending the run.
          // Unsubscribing alone cannot cancel a database transaction: another call may still be
          // opening an approval. A subagent withdraws those requests after this terminal event.
          subscription?.unsubscribe();
          const started = [...run.pending.entries()];
          const settled = await Promise.allSettled(
            started.map(([pending]) => pending),
          );
          if (subscriber.closed) return;
          interrupt();
          /*
           * Escouade (#1463) : LA RÉPONSE D'UN VOISIN TERMINÉ ENTRE DANS LA CONVERSATION. Arrêter le
           * fournisseur fait tomber le signal de tous les appels du pas (le démontage de l'agent
           * intégré) : une création dans Docs encore dans sa lecture d'avant la carte est alors
           * refusée, sans carte, et rien n'est écrit. Sa réponse revenait ici, mais le fournisseur,
           * désabonné, ne la publiait plus : le fil, puis la reprise (`notRunBeside`), la disaient
           * « peut-être exécutée ». Elle est publiée comme l'agent intégré l'aurait fait
           * (`JSON.stringify` de ce que l'outil rend), avant l'attente et la fin du tour.
           *
           * Seulement un appel dont la fin est publiée, qui n'est pas celui qui attend, et dont
           * l'outil a rendu une réponse. Un voisin en échec, ou qui attend lui aussi sa carte, reste
           * sans réponse, comme avant.
           */
          const waitingId =
            error.waiting.continuation &&
            typeof error.waiting.continuation === "object" &&
            "toolCallId" in error.waiting.continuation
              ? error.waiting.continuation.toolCallId
              : undefined;
          settled.forEach((outcome, index) => {
            const step = started[index]?.[1];
            if (
              !step ||
              outcome.status !== "fulfilled" ||
              step.toolCallId === waitingId ||
              !captured.has(step.toolCallId) ||
              open.has(step.toolCallId)
            )
              return;
            let content: string | undefined;
            try {
              content = JSON.stringify(outcome.value);
            } catch {
              content = `[Unserializable tool result from ${step.toolCallId}]`;
            }
            if (content === undefined) return;
            publish({
              type: EventType.TOOL_CALL_RESULT,
              role: "tool",
              messageId: crypto.randomUUID(),
              toolCallId: step.toolCallId,
              content,
            });
          });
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
          next({ event, messages: updated, state }) {
            if (run.waiting) return;
            messages = updated;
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
              heldIds.add(id);
              for (const step of run.pending.values())
                if (step.collecting) step.peers.add(id);
            }
            // CopilotKit does not forward the model's step markers. A result closes
            // the list of neighbours, but calls already open may still finish.
            if (
              event.type === EventType.TOOL_CALL_RESULT ||
              event.type === EventType.STEP_FINISHED ||
              event.type === EventType.STEP_STARTED ||
              (event.type === EventType.TEXT_MESSAGE_START &&
                event.role === "user")
            )
              for (const step of run.pending.values()) step.collecting = false;
            const ended =
              event.type === EventType.TOOL_CALL_END && typeof id === "string";
            if (ended) open.delete(id);
            // Non-tool events still pass immediately. A malformed successful finish must
            // fail here, before a headless client could dispatch an incomplete call.
            if (
              event.type === EventType.RUN_ERROR ||
              event.type === EventType.RUN_FINISHED
            ) {
              const outcome = (event.outcome as { type?: string } | undefined)
                ?.type;
              const cancelled = outcome === "cancelled";
              if (
                event.type === EventType.RUN_ERROR ||
                cancelled ||
                outcome === "interrupt"
              )
                interrupt();
              else {
                flush();
                // Leave malformed success to AG-UI verification. EOF must never
                // append an END after RUN_FINISHED.
                openTexts.clear();
              }
              if (
                open.size &&
                event.type === EventType.RUN_FINISHED &&
                !cancelled
              ) {
                subscriber.error(
                  new Error(
                    `Cannot send 'RUN_FINISHED' while tool calls are still active: ${[...open].join(", ")}`,
                  ),
                );
                return;
              }
            }
            if (typeof id === "string" && heldIds.has(id)) {
              held.push({ id, event });
              if (!open.size) flush();
            } else publish(event);
            if (ended) {
              // #535: a parallel write may now run before the gate saves its continuation.
              // Include its call in that step, never a partial call or a later result.
              for (const step of run.pending.values())
                if (step.peers.delete(id))
                  includeCompletedCall(step, run.messages(), id);
              captured.add(id);
              const pending = awaiting.get(id);
              if (pending) {
                clearTimeout(pending.timer);
                awaiting.delete(id);
                pending.resolve();
              }
            }
          },
          error: (error) => {
            interrupt();
            subscriber.error(error);
          },
          complete: () => {
            interrupt();
            subscriber.complete();
          },
        }),
      );
      return () => {
        // Unsubscribe, failure or EOF may arrive without any terminal AG-UI event.
        run.stopped ??= new Error("The native tool run was stopped.");
        subscription?.unsubscribe();
        held.length = 0;
        heldIds.clear();
        for (const pending of awaiting.values()) {
          clearTimeout(pending.timer);
          pending.reject(run.stopped);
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
