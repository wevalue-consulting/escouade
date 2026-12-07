/**
 * The one filter that keeps a broken conversation from being replayed at a model provider for ever.
 *
 * IT LIVES HERE BECAUSE BOTH TURN PATHS NEED IT. A routine's headless turn seeds history itself
 * (`toolkit/run-turn.ts`) and a chat turn is handed history by the browser (`copilot.ts`). Both
 * hand that history to a `BuiltInAgent`, which converts it and lets the model provider validate the
 * call/result pairing. A module of its own, in the toolkit, so the chat path can use it without
 * importing the headless turn runner.
 */
import type { Message, ToolCall } from "@ag-ui/client";
import {
  COMPUTER_MAYBE_IN_FLIGHT,
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
} from "@openbot/shared/approval-outcomes";
import {
  computerActionMayHaveRun,
  MAY_STILL_RUN,
  mayHaveWritten,
} from "@openbot/shared/unanswered-calls";

/** Whether a message said nothing at all — no text, no parts, nothing to show a person. */
function isSilent(message: Message): boolean {
  const content = (message as { content?: unknown }).content;
  if (content === undefined || content === null) return true;
  if (typeof content === "string") return content.length === 0;
  if (Array.isArray(content)) return content.length === 0;
  return false;
}

/**
 * Refuse to re-present a conversation the model API will reject.
 *
 * FOUND IN PRODUCTION, TWICE, ON BOTH PATHS. First on routines: two firings of one routine, fifteen
 * minutes apart, both failed with `Tool result is missing for tool call
 * call_TTbiXzJVNifQt8ioU1JJmj4S.` — the SAME call id both times, so it did not come from the live
 * turn: the channel's Intelligence thread held an assistant message carrying a tool call whose
 * result message never landed, because an earlier CHAT turn was interrupted mid-call. Then on chat
 * itself: `AI_MissingToolResultsError: Tool result is missing for tool call
 * chatcmpl-tool-8dd56dc7497c5ea9`, thrown three times in a row on one person's next three attempts
 * to say anything. There the damaged message was not even durable: a frontend tool handler was torn
 * down mid-run, so the live agent's messages in the browser held the call, the store did not, and
 * every retry sent the same unanswerable call back up as `input.messages`.
 *
 * A model provider validates call/result pairing, so one historical dangle poisons EVERY later turn
 * that replays it: on routines until the fatigue rule disables the routine, and on chat until the
 * person works out for themselves that the conversation is dead and starts another one. A permanent
 * failure grown out of transient damage, and nothing the person did wrong.
 *
 * WHY DROPPING IS THE RIGHT ANSWER, and not repair. History here is CONTEXT for a turn, not a
 * transaction to resume. A dangling call is already permanently unanswerable — the tool run that
 * would have answered it ended when that turn did, and there is no result to invent. The only two
 * options are to seed a conversation the API refuses, or to seed the same conversation minus a call
 * that never completed. The second one loses a fragment of an interrupted exchange; the first one
 * takes the conversation away.
 *
 * Escouade (#454) : SAUF POUR UN APPEL QUI A PU ÉCRIRE. Après un Stop, ou le délai d'un tour, un
 * appel déjà parti va à son terme (une écriture d'application, PR 417 ; une commande, un fichier
 * écrit, un relais), mais sa réponse n'est pas gardée. Retiré, il ne laissait aucune trace au
 * collègue IA, qui pouvait le refaire. Il est gardé, et répondu par `MAYBE_RUN` : rien n'est
 * inventé, la réponse dit ce qu'on sait, qu'il a peut-être eu lieu, et demande de vérifier avant de
 * le refaire. La règle est celle du navigateur (`shared/unanswered-calls.ts`) ; ici, aucune liste ne
 * dit quels outils d'application ne font que lire, et tout appel d'application a pu écrire. Tout
 * autre appel sans réponse est retiré, comme avant.
 *
 * WHAT THIS DOES NOT DO. It does not DELETE anything from the platform. The thread still holds every
 * row and the person still sees the interrupted exchange in their channel. This is a read-side
 * filter on one turn's input and nothing more.
 *
 * IDS ARE NEVER CHANGED, which is what keeps `persistedInputMessages`' id-subtraction in
 * `run-turn.ts` correct: a message this pass stripped a tool call from keeps its id and is still
 * subtracted out as historic, and a message it dropped was never a candidate to persist. So
 * sanitizing cannot turn a firing into one that re-persists the transcript. Escouade (#454) : la
 * réponse « peut-être exécuté » ajoutée est nouvelle, et un tour sans navigateur l'écrit donc dans
 * le fil, une fois, comme le navigateur écrit sa réparation. Son identifiant est tiré de l'appel
 * (`maybeRunAnswerId`) : le tour suivant la trouve en place et n'en ajoute pas d'autre, et une suite
 * du serveur qui apporte le vrai résultat la remplace (`resultRank`, rang provisoire).
 *
 * The rules, in order:
 *  1. A tool call is ANSWERED if a later message carries it as `toolCallId` before the next user
 *     message, or if the caller says it is answered elsewhere. Later, not merely present: a result
 *     ahead of its call is not a pairing any provider accepts either. And before the next user
 *     message, because that is where the model API stops looking: see `boundaryAfter` below.
 *  2. An assistant message keeps only its answered calls, and (#454) its unanswered calls that may
 *     have written, each answered by `MAYBE_RUN` right after it. If that leaves it with no calls and
 *     nothing said, the message is dropped — an empty assistant husk is itself invalid for some
 *     providers, so stripping the call is not enough.
 *  3. A tool result survives only as THE answer to a surviving call: the first one after the call
 *     and before the boundary. Everything else carrying a `toolCallId` is dropped — a result whose
 *     call is gone (the mirror-image dangle an interruption leaves in the other order), a result that
 *     sits ahead of its own call even when a real answer follows later, and a second answer to a
 *     call already answered. The browser's `repair-history.ts` calls those shapes misplaced and
 *     relocates them; here they are dropped, because the real answer is already in place.
 *
 * Order is preserved, the input array is not mutated, and a message the pass does not change is
 * returned as the same object — a healthy thread, which is nearly all of them, goes through
 * untouched rather than through a re-normalization that could quietly differ.
 *
 * @param answeredElsewhere Call ids that are about to be answered by something this history cannot
 * see, and so must survive. That is the interrupt resume: `BuiltInAgent.run` appends a tool result
 * per `input.resume` entry, keyed by `interruptId`, AFTER converting the messages
 * (`@copilotkit/runtime/dist/agent/index.mjs`, the `resumeEntries` block in `run`). Dropping the
 * call that the resume answers would turn a resumable interrupt into an orphaned result, which is
 * the same error seen from the other side.
 *
 * @param options.serverRunsComputer Escouade (#454) : dans ce tour, c'est le serveur qui exécute les
 * actions d'ordinateur (un tour sans navigateur, `run-turn.ts`). Une action restée sans réponse, qui
 * n'est pas un regard, a pu avoir lieu (`computerActionMayHaveRun`) : elle est gardée et répondue
 * « peut-être exécuté », comme une écriture. Sur les chemins du navigateur, c'est lui qui exécute
 * l'ordinateur et qui répare ses étapes avant d'envoyer la conversation : l'option n'y est pas.
 * Escouade (#516) : malgré son nom, l'option dit un tour sans navigateur, où personne n'est là pour
 * redemander l'action dans le même tour. Elle y donne aussi la consigne de ne pas refaire dans ce
 * tour un relais ou un sous-agent resté sans réponse (`MAY_STILL_RUN`) ; dans le navigateur, la
 * personne est là et peut le redemander, et ils gardent « vérifie avant de refaire ».
 */
/**
 * Escouade (#454) : l'identifiant de la réponse « peut-être exécuté » d'un appel, tiré de l'appel :
 * relu d'un fil qui la garde déjà, l'appel est répondu, et rien n'est ajouté deux fois.
 */
export function maybeRunAnswerId(toolCallId: string): string {
  return `maybe-run:${toolCallId}`;
}

/** Escouade (#454) : le nom d'un appel, `function.name` ou, dans un fil relu, `name`. */
function callName(call: ToolCall): string {
  const name =
    call.function?.name ?? (call as unknown as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/**
 * Escouade (#454) : si un appel resté sans réponse a pu avoir un effet. Écrit une fois pour les
 * trois endroits du serveur qui en répondent : la relecture d'un fil (`sanitizeSeededHistory`), le
 * tour arrêté qui répond à ses appels en cours (`AppelsEnCoursMiddleware`, #535) et la reprise
 * d'une étape demandée à côté d'une validation (`notRunBeside` de `run-turn.ts`, #535).
 */
export function unansweredCallMayHaveActed(
  name: string,
  { serverRunsComputer = false }: { serverRunsComputer?: boolean } = {},
): boolean {
  return (
    mayHaveWritten(name) ||
    (serverRunsComputer && computerActionMayHaveRun(name))
  );
}

/**
 * Escouade (#454) : ce que le collègue IA lit d'un appel resté sans réponse qui a pu agir. Une
 * action d'ordinateur est peut-être faite, ou encore en cours (l'ordinateur l'exécute peut-être
 * encore) : il a pour consigne de ne pas la refaire dans ce tour, et de dire qu'il ne sait pas
 * (`COMPUTER_MAYBE_IN_FLIGHT`). Une consigne, pas un contrôle. Escouade (#516) : de même, dans un
 * tour sans navigateur, un relais ou un sous-agent, dont le travail peut continuer après l'arrêt du
 * tour (`MAY_STILL_RUN`, `MAYBE_STILL_RUNNING`). Toute autre écriture : vérifier avant de refaire
 * (`MAYBE_RUN`).
 */
export function maybeRunAnswerFor(
  name: string,
  { serverRunsComputer = false }: { serverRunsComputer?: boolean } = {},
): string {
  return serverRunsComputer && computerActionMayHaveRun(name)
    ? COMPUTER_MAYBE_IN_FLIGHT
    : serverRunsComputer && MAY_STILL_RUN.has(name)
      ? MAYBE_STILL_RUNNING
      : MAYBE_RUN;
}

export function sanitizeSeededHistory(
  history: Message[],
  answeredElsewhere: ReadonlySet<string> = new Set(),
  { serverRunsComputer = false }: { serverRunsComputer?: boolean } = {},
): Message[] {
  /** Escouade (#454) : si un appel resté sans réponse a pu avoir un effet, dans ce tour. */
  const mayHaveActed = (name: string) =>
    unansweredCallMayHaveActed(name, { serverRunsComputer });
  /** Escouade (#454, #516) : ce que le collègue IA en lit (`maybeRunAnswerFor`). */
  const maybeRunAnswer = (name: string) =>
    maybeRunAnswerFor(name, { serverRunsComputer });
  /*
   * Where a call's answer may still land: before the next thing a person said.
   *
   * The model API walks the CONVERTED conversation in order and refuses it the moment a user or
   * system message arrives while a call is still unanswered (`ai`'s `MissingToolResultsError`, in
   * `convertToLanguageModelPrompt`). So a result that turns up after a later user message does not
   * answer anything, however real it was. This happened live: a browser tool handler resolved late,
   * its result was appended after the person had already typed the next message, and the call read
   * as answered here while the API still threw on every retry.
   *
   * ONLY A USER ROW IS A BOUNDARY, though the API also stops at a system row. That is because it
   * checks the converted messages, and `BuiltInAgent` drops every `system` and `developer` row on
   * the way there unless `forwardSystemMessages` or `forwardDeveloperMessages` is set, which this
   * deployment never does (`builtInAgentConfiguration` in `copilot.ts`). So a call answered after a
   * system row a browser inserted is answered as far as the model call is concerned, and treating
   * the row as a boundary would drop a call the request would have carried fine. If either forwarding flag is
   * ever turned on, that role becomes a boundary here too.
   */
  const boundaryAfter: number[] = new Array(history.length).fill(
    history.length,
  );
  for (
    let index = history.length - 1, next = history.length;
    index >= 0;
    index -= 1
  ) {
    boundaryAfter[index] = next;
    const { role } = history[index] as { role?: string };
    if (role === "user") next = index;
  }

  /** Where each call was made: the first assistant row carrying its id. */
  const callAt = new Map<string, number>();
  for (const [index, message] of history.entries()) {
    const { toolCalls } = message as { toolCalls?: ToolCall[] };
    for (const call of toolCalls ?? []) {
      if (!callAt.has(call.id)) callAt.set(call.id, index);
    }
  }
  /*
   * The one position that answers each call: the first result after the call and before the
   * boundary. Recording every position instead would let a result AHEAD of its call survive on
   * the strength of a real answer behind it, and send a `tool` row before any call — the exact
   * shape the browser's `repair-history.ts` treats as misplaced.
   */
  const answerAt = new Map<string, number>();
  for (const [index, message] of history.entries()) {
    const { toolCallId } = message as { toolCallId?: string };
    if (toolCallId === undefined || answerAt.has(toolCallId)) continue;
    const called = callAt.get(toolCallId);
    if (called === undefined || index <= called) continue;
    if (index >= (boundaryAfter[called] ?? history.length)) continue;
    answerAt.set(toolCallId, index);
  }

  const surviving = new Set<string>();
  /** Escouade (#454) : les réponses « peut-être exécuté », par place du message qui a fait l'appel. */
  const maybeRun = new Map<number, Message[]>();
  const kept: (Message | undefined)[] = history.map((message, index) => {
    const { toolCalls } = message as { toolCalls?: ToolCall[] };
    if (toolCalls === undefined) return message;

    /*
     * Escouade (#454) : sans réponse, mais peut-être fait. Gardé, et répondu juste après, une fois
     * par appel, à la première place qui le porte. Le nom se lit sous ses deux formes, comme le
     * font les harnais (`callDetails`) : un fil relu peut porter `{ id, name, args }`.
     */
    const maybeDone = toolCalls.filter(
      (call) =>
        !answeredElsewhere.has(call.id) &&
        !answerAt.has(call.id) &&
        callAt.get(call.id) === index &&
        mayHaveActed(callName(call)),
    );
    if (maybeDone.length > 0)
      maybeRun.set(
        index,
        maybeDone.map(
          (call) =>
            ({
              id: maybeRunAnswerId(call.id),
              role: "tool",
              toolCallId: call.id,
              content: maybeRunAnswer(callName(call)),
            }) as Message,
        ),
      );
    const answered = toolCalls.filter(
      (call) =>
        answeredElsewhere.has(call.id) ||
        answerAt.has(call.id) ||
        maybeDone.includes(call),
    );
    for (const call of answered) surviving.add(call.id);

    // The husk check goes FIRST so it also catches a row that arrived with no calls and nothing
    // said — the same invalid shape, reached without a dangle.
    if (answered.length === 0 && isSilent(message)) return undefined;
    // The healthy path, and the only one that returns the very same object.
    if (answered.length === toolCalls.length) return message;

    /*
     * Cast for the same reason `toAgentMessage` casts: `Message` is a union discriminated on `role`,
     * and a spread over the union widens past every branch of it. Neither rewrite here can change
     * the role or the shape — one narrows the `toolCalls` array, the other removes the key — so
     * there is nothing to narrow against and nothing that could stop being a `Message`.
     */
    if (answered.length > 0) {
      return { ...message, toolCalls: answered } as Message;
    }
    // Text it did say, minus a call it cannot complete.
    const { toolCalls: _dropped, ...rest } = message as Message & {
      toolCalls?: ToolCall[];
    };
    return rest as Message;
  });

  return kept.flatMap((message, index): Message[] => {
    if (message === undefined) return [];
    const { toolCallId } = message as { toolCallId?: string };
    if (
      toolCallId !== undefined &&
      !(surviving.has(toolCallId) && answerAt.get(toolCallId) === index)
    )
      return [];
    // Escouade (#454) : juste après le message qui a fait l'appel, avant toute parole suivante.
    return [message, ...(maybeRun.get(index) ?? [])];
  });
}
