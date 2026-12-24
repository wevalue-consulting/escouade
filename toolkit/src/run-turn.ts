/**
 * One headless turn, run into the Intelligence thread the person will open.
 *
 * WRITTEN AGAINST `@copilotkit/runtime` 1.69.0, MIRRORING
 * `node_modules/@copilotkit/runtime/dist/v2/runtime/core/channel-manager.mjs:189-316`
 * (`runCanonicalChannelAgent`, the package's own module-private headless-turn engine) and
 * `dist/v2/runtime/handlers/intelligence/run.mjs:114-127` for `persistedInputMessages`. That engine is
 * not exported, so this is a hand copy of it with one addition — `getOrCreateThread` first — and it
 * has to be re-read against the package whenever the runtime is upgraded.
 *
 * WHY NOT A SECOND MOUNTED HANDLER. A loopback that mounts a second `mountCopilotRuntime` and POSTs
 * to its own run route is viable on identity grounds: `identifyUser` and `identifyActor` are both
 * injectable there (`copilot.ts:915-916`), so a routine's request could assert its owner without a
 * header. It was rejected on information, not on identity. The run route answers at gateway-JOIN
 * rather than at completion (`run.mjs:229-247` returns `{threadId, runId, joinToken, realtime}` as
 * soon as the runner has joined), so a caller learns that a turn STARTED and nothing else: no
 * completion signal, no reply text, and no failure. Recovering either would need a second transport —
 * a websocket back into the gateway — which is strictly more moving parts for strictly less
 * information than driving the runner in-process.
 *
 * WHAT WE ARE REACHING INTO. Five `ɵ`-prefixed methods: `ɵgetRunnerWsUrl` and `ɵgetRunnerAuthToken`
 * (at wiring time, in `index.ts`), and `ɵacquireThreadLock`, `ɵrenewThreadLock`,
 * `ɵcleanupThreadLock` here. They typecheck today and are how the package's own handlers do this, but
 * the `ɵ` prefix is the package saying it may change them without a major. Their request and response
 * interfaces — `AcquireThreadLockRequest`, `RenewThreadLockRequest`, `CleanupThreadLockRequest` — are
 * declared in `dist/v2/runtime/intelligence-platform/client.d.mts:339-367` and are NOT exported from
 * `@copilotkit/runtime/v2`, so the shapes in `ThreadPlatform` below are RESTATED BY HAND. Nothing
 * fails loudly when the package changes them: a renamed field would typecheck against our own
 * restatement and be silently dropped on the wire. That is what the test file is for.
 *
 * THE LOCK LIFECYCLE IS NOW OURS TO KEEP CORRECT. In the browser path the runtime holds the lock and
 * releases it; here we do. A bug in it is not a failed routine, it is a thread the person cannot chat
 * in — see the `finally` block, which is the single most important thing in this file.
 *
 * GATEWAY AVAILABILITY IS NOW ON THE CRON RUN'S CRITICAL PATH. Driving the runner means the turn goes
 * through the Intelligence gateway's Phoenix channel: it can answer `CHANNEL_JOIN_ERROR` or time out
 * joining (`runner/intelligence.mjs:194-229`), and events must be durably acknowledged within
 * `EVENT_DURABILITY_DEADLINE_MS = 60_000` (`intelligence.mjs:16, 505-511`) or the run fails. So a
 * routine firing during an Intelligence incident fails HERE, where a turn that only called the model
 * and never persisted anything would have succeeded. That trade was made deliberately: a reply nobody
 * can find in the channel is not a reply, and the transcript is the whole point of a routine.
 *
 * WHY A SECOND RUNNER INSTANCE IS SAFE. The thread lock is a platform resource, not a process one —
 * `POST /api/threads/:id/lock`, Redis-backed, keyed by thread — so a lock taken by this runner is seen
 * by the runtime's runner and by every other replica. `IntelligenceAgentRunner.threads` is a local
 * fast path (`intelligence.mjs:105`, "Thread already running") and nothing else, which is why the
 * runner is built ONCE at wiring time and reused: one instance per turn would fragment that map, and
 * two concurrent turns on one thread would then race past the local check and collide at the platform
 * lock instead of failing cheaply here.
 */
import type {
  AbstractAgent,
  BaseEvent,
  Message,
  RunAgentInput,
} from "@ag-ui/client";
import { EventType } from "@ag-ui/client";
import {
  NOT_RUN_WHILE_WAITING,
  notRun,
} from "@openbot/shared/approval-outcomes";
import { chaineDesProps, propsAvecChaine } from "@openbot/shared/chaine";
import { NOT_SHOWN } from "@openbot/shared/component-markers";
import { PERSON_TIME_ZONE_PROP } from "@openbot/shared/person-time-zone";
import { frameFiring } from "@openbot/shared/routine-firing";
import { textesCites } from "@openbot/shared/textes-cites";
import type { TexteLu } from "@openbot/shared/textes-lus";
import { AppelsEnCoursMiddleware } from "./appels-en-cours";
import type { ApprovalContinuation } from "./continuation";
import {
  appelsDuPas,
  avecLePassage,
  avecLesEssais,
  ecritDepuis,
  messagesDesEssais,
  repereDuFil,
} from "./etape-reprise";
import {
  type HeadlessTool,
  HeadlessToolSuspension,
  HeadlessToolsMiddleware,
  type HeadlessWaiting,
  OPENBOT_WAITING_METADATA,
} from "./headless-tools";
import {
  maybeRunAnswerFor,
  maybeRunAnswerId,
  sanitizeSeededHistory,
  unansweredCallMayHaveActed,
} from "./history-sanitize";
import type { AuditInitiator } from "./initiator";
import { keepLease } from "./lease";
import { TURN_LIMITS } from "./limits";
import {
  admittedTurn,
  type ComponentCatalog,
  type TurnAdmission,
} from "./ports";
import { estReponseCoupee } from "./reponse-coupee";
import {
  observeDetachedRun,
  type StopRecorder,
  stopRecorder,
} from "./run-stop";
import { historyOrEmpty } from "./thread-history";

/** Everything a headless turn needs, injectable so tests never dial a model. */
export type TurnRunner = (input: {
  ownerUserId: string; // the actor the run asserts — grants and connections resolve to them
  routineId: string; // what the trail names as having started this turn, rather than the owner
  agentId: string;
  threadId: string; // the owner's thread for the routine's channel
  instruction: string; // the user message of this turn
  initiator?: AuditInitiator;
  signal?: AbortSignal;
  continuation?: {
    snapshot: ApprovalContinuation;
    result: { content: string; error?: string };
    messageId: string;
    /**
     * Escouade (#2185) : pour une reprise que l'appelant réessaie. `repere` : où en était le fil au
     * premier essai, tel que `noter` l'a reçu. Sans lui, l'essai suivant ne distingue pas ce que
     * l'essai raté a fait de ce qui s'est dit avant la réponse à la carte.
     */
    essais?: { repere?: string; noter(repere: string): Promise<void> };
  };
  userMessage?: Message;
  /** Durable inbound delivery id; reused by lock, runner and emitted events. */
  runId?: string;
  /** How deep in a Bot-to-Bot chain this turn is. Absent is a person's own turn, depth zero. */
  depth?: number;
  /**
   * Escouade (#83) : la chaîne dont ce tour hérite (une consultation, un relais). Absente, une
   * reprise après validation reprend celle de la demande qu'elle continue, et tout autre tour en
   * ouvre une à son admission.
   */
  chain?: string;
  /**
   * Escouade (#562, spec 16) : ce tour poursuit un tour déjà admis, et le budget de jetons ne le
   * coupe pas. Seule une consultation ou un sous-agent le dit, depuis le tour qui l'a lancé. Le
   * déclencheur de la télémétrie ne le décide plus : un tour de groupe adressé par un collègue IA
   * porte `subagent` pour la télémétrie, et il est un tour nouveau, contrôlé comme un relais vers
   * l'avant.
   */
  continuing?: true;
  /** Trusted host context, never a browser-provided analytics claim. */
  telemetry?: {
    trigger: "human" | "routine" | "followup" | "subagent" | "unknown";
    surface?: "web" | "desktop" | "mobile" | "external_channel" | "unknown";
    rootTaskId?: string;
    /** The root task this turn works for, as its parent run's context already states it. */
    inheritedRootTaskId?: string;
    parentRunId?: string;
    attempt?: number;
  };
  /** The reply so far, each time more of it arrives, for a surface that shows a turn in progress. */
  onText?: (text: string) => void;
  /**
   * The skill the person picked for this turn, by its command, when the host resolved one: a group
   * turn's message starts with the group's framing, so the `/<command>` the person began with is not
   * where the server looks for it. Only a slug; the server reads the skill's instructions from its
   * own store, and only for a skill this Bot holds. See `PICKED_SKILL_PROP`.
   */
  skill?: string;
  /**
   * Escouade (#1764) : le fuseau IANA de la personne pour ce tour, déjà vérifié par l'hôte
   * (`personTimeZone`), quand il en tient un : celui d'une routine. Posé dans les `forwardedProps`
   * sous `openbotTimeZone`, comme le navigateur le pose, pour que la date du jour et « 9 h » soient
   * les siens. Une reprise garde celui de son instantané.
   */
  timeZone?: string;
}) => Promise<TurnReply>;

/** What a completed turn hands back. */
export type TurnReply = {
  replyText: string;
  components?: DrawnComponent[];
  /**
   * Escouade (#1787) : les versions de Légifrance que ce fil a lues ou vérifiées et que la réponse
   * cite (`textesCites`), pour une conversation de groupe, dont l'écran n'a aucun résultat d'outil.
   */
  textes?: TexteLu[];
};

/** A display component the Bot drew in a turn and the server allowed, with the props it drew. */
export type DrawnComponent = { name: string; args: Record<string, unknown> };

/**
 * One row of Intelligence history, as `ThreadMessagesResponse` declares it
 * (`client.d.mts:280-302`). Restated because it is not exported.
 */
type ThreadHistoryMessage = {
  id: string;
  role: string;
  content?: unknown;
  activityType?: string;
  toolCalls?: { id: string; name: string; args: string }[];
  toolCallId?: string;
};

/**
 * La plateforme des conversations d'un tour sans navigateur, nommée par les méthodes que ce fichier
 * appelle et rien d'autre.
 *
 * Escouade (#106) : `IntelligenceLike` avant le retrait d'Intelligence (#31). La seule plateforme
 * est maintenant la face locale du runner durable (`createLocalThreadPlatform`,
 * `server/src/runtime/local-thread-platform.ts`) ; les méthodes `ɵ` gardent les noms et les formes
 * du client d'Intelligence qu'elle remplace. Étroite et structurelle exprès : les tests pilotent
 * chaque sortie avec une doublure.
 */
export type ThreadPlatform = {
  getOrCreateThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
  }): Promise<unknown>;
  getThreadMessages(params: {
    threadId: string;
    userId: string;
  }): Promise<{ messages: ThreadHistoryMessage[] }>;
  /**
   * Escouade (#1845) : les messages d'un instantané, avec ce que sont devenues les actions à valider
   * depuis qu'il a été pris. `sauf` est l'appel que la reprise vient répondre : il garde sa réponse.
   * Absente, l'instantané est lu tel quel. Le fil relu, lui, arrive déjà ainsi (`getThreadMessages`).
   */
  etatDesAppels?(params: {
    threadId: string;
    userId: string;
    messages: readonly Message[];
    sauf: string;
  }): Promise<Message[]>;
  ɵacquireThreadLock(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    ttlSeconds?: number;
  }): Promise<unknown>;
  /** NOTE: no `userId` and no `agentId` — renew is identified by the thread and the run alone. */
  ɵrenewThreadLock(params: {
    threadId: string;
    runId: string;
    ttlSeconds: number;
  }): Promise<unknown>;
  ɵcleanupThreadLock(params: {
    threadId: string;
    runId: string;
  }): Promise<void>;
  /** Records a stop OpenBot made; absent before `@copilotkit/runtime` has it. See `run-stop.ts`. */
  ɵrecordRunStop?(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    signal?: AbortSignal;
  }): Promise<void>;
};

/**
 * What we subscribe to. Declared rather than imported as `Observable<BaseEvent>` so a fake is a plain
 * object; the real observable satisfies it.
 */
type EventStream = {
  subscribe(observer: {
    next: (event: BaseEvent) => void;
    error: (error: unknown) => void;
    complete: () => void;
  }): unknown;
};

/** The `IntelligenceAgentRunner`, named by the two methods this file calls. */
export type RunnerLike = {
  run(request: {
    threadId: string;
    agent: AbstractAgent;
    input: RunAgentInput;
    persistedInputMessages?: Message[];
    /** Called by a runner that records its own stops; ignored by one that does not. */
    recordStop?: StopRecorder;
  }): EventStream;
  stop(request: {
    threadId: string;
    runId?: string;
  }): Promise<boolean | undefined>;
};

/**
 * Convert one canonical Intelligence row into an AG-UI message.
 *
 * The shape at `channel-manager.mjs:337-353`, minus the managed-asset hydration that only a Slack or
 * Teams attachment needs. `content ?? ""` because the platform omits content on a tool-call-only
 * assistant row and AG-UI requires the field; `toolCalls` are re-nested into AG-UI's
 * `{ id, type: "function", function: { name, arguments } }`; `toolCallId` is carried so a tool result
 * in history still points at the call it answers.
 *
 * Rows with `role: "activity"` are seeded as they are. `prepareRunAgentInput` filters them out of the
 * input it hands the agent (`@ag-ui/client` 0.0.57), so there is no filter to write here.
 *
 * Cast at the end because the platform types `role` as `string` and `content` as `unknown`, while
 * `Message` is a union discriminated on `role`. There is nothing to narrow against at this boundary:
 * the platform is the authority on its own history.
 */
function toAgentMessage(message: ThreadHistoryMessage): Message {
  return {
    id: message.id,
    role: message.role,
    content: message.content ?? "",
    ...(message.activityType ? { activityType: message.activityType } : {}),
    ...(message.toolCalls
      ? {
          toolCalls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.args },
          })),
        }
      : {}),
    ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
  } as Message;
}

/**
 * Re-exported from `./history-sanitize.ts`, where it lives because a chat turn needs it too. Kept as
 * a name on this module because this is where the reasoning was found and where the tests that
 * cover the seeding path still reach for it.
 */
export { sanitizeSeededHistory };

/** What a message said out loud, or nothing if it did not say anything. */
function assistantText(message: Message): string | undefined {
  if (message.role !== "assistant") return undefined;
  const { content } = message;
  return typeof content === "string" && content.length > 0
    ? content
    : undefined;
}

/**
 * The display components this turn drew, in order: a component call whose result is not a refusal.
 * A chat surface that cannot open the conversation (Teams, Slack) draws them from this.
 */
export function drawnComponents(
  messages: Message[],
  componentNames: ReadonlySet<string>,
): DrawnComponent[] {
  const results = new Map<string, string>();
  for (const message of messages)
    if (message.role === "tool" && typeof message.content === "string")
      results.set(message.toolCallId, message.content);
  const drawn: DrawnComponent[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      if (!componentNames.has(call.function.name)) continue;
      const result = results.get(call.id);
      if (result === undefined || result.startsWith(NOT_SHOWN)) continue;
      try {
        const args = JSON.parse(call.function.arguments || "{}");
        if (args && typeof args === "object" && !Array.isArray(args))
          drawn.push({ name: call.function.name, args });
      } catch {
        // A call whose arguments are not JSON was refused by the schema check, so nothing was drawn.
      }
    }
  }
  return drawn;
}

/*
 * The frame is declared in `shared/` because the transcript has to recognise it again — see
 * `readFiring` there. Imported AND re-exported, and it needs both: the turn runner below calls it to
 * build this turn's message, and `server/tests/routine-run-turn.test.ts:7` imports it from this
 * module, which is the right place for it to look because this is the module that decides a firing
 * is framed at all. A bare `export … from` would satisfy the test and leave the call site
 * unresolved.
 *
 * No line number for the call site on purpose. An intra-file reference shifts every time anything
 * above it grows or shrinks — deleting the doc comment this replaced moved that call by thirty
 * lines — so it would be stale on arrival. The cross-file citation above does not have that problem.
 */
export { frameFiring };

/**
 * Escouade (#454) : dans un tour sans navigateur, c'est le serveur qui exécute les actions
 * d'ordinateur (`server/src/computer/headless-tools.ts`). Arrêté par son délai ou par un Stop, le
 * tour se démonte sans rendre la réponse d'une action que l'ordinateur a pu recevoir : relue, elle
 * est « peut-être exécutée », pas retirée (`sanitizeSeededHistory`).
 */
const SERVER_RUNS_COMPUTER = { serverRunsComputer: true } as const;

/**
 * What a turn is given, and what it may persist.
 *
 * `messages` is the conversation the run sees: the seeded history plus this turn's message, or, for a
 * continuation, the snapshot it stopped on plus the answer to the call it was waiting for, and
 * whatever the thread has gained since (`ecritDepuis`, #1848).
 *
 * `persistedInputMessages` is WHAT THIS RUN IS ALLOWED TO PERSIST, and it is mandatory. `run.mjs:117-127`:
 * the set subtraction on ids, not on positions. The runner defaults it to the WHOLE input
 * (`intelligence.mjs:283`), so omitting it re-persists every message in the thread on every firing — a
 * transcript that doubles in size every night until the person's channel is unreadable.
 */
export function turnMessages(input: {
  /** The thread's history as the platform holds it, already converted and sanitized. */
  seeded: Message[];
  /** The ids of that history, before sanitizing, which is what the platform already holds. */
  historicIds: ReadonlySet<string>;
  /** This turn's own message; ignored for a continuation. */
  turn: Message;
  continuation?: Parameters<TurnRunner>[0]["continuation"];
  /**
   * Escouade (#535) : the thread's history as the platform holds it, converted but NOT sanitized,
   * where a continuation looks for what a step asked for beside the waiting one answered after the
   * snapshot was taken (`notRunBeside`). Sanitized, a call nothing answered would already carry the
   * filter's own guess.
   */
  stored?: readonly Message[];
}): { messages: Message[]; persistedInputMessages: Message[] } {
  const { seeded, historicIds, turn, continuation, stored = [] } = input;
  /*
   * A turn whose message the thread already holds is a retry of it, which a failed run that got as
   * far as persisting its input leaves behind: the message is there once, never sent twice.
   */
  const messages: Message[] = continuation
    ? sanitizeSeededHistory(
        [
          ...continuation.snapshot.messages,
          {
            id: continuation.messageId,
            role: "tool",
            toolCallId: continuation.snapshot.toolCallId,
            ...continuation.result,
          },
          ...notRunBeside(continuation, stored),
          // Escouade (#1848) : ce qui a été écrit et fait depuis l'ouverture de la carte.
          ...ecritDepuis(continuation, stored),
        ],
        new Set(),
        SERVER_RUNS_COMPUTER,
      )
    : seeded.some((message) => message.id === turn.id)
      ? seeded
      : [...seeded, turn];
  return {
    messages,
    persistedInputMessages: messages.filter(
      (message) => !historicIds.has(message.id),
    ),
  };
}

/**
 * An answer for each step asked for beside the one the turn stopped on, which never ran.
 *
 * A Bot asks for several steps at once (filling in a form's fields is one breath), and the turn stops
 * at the first that waits for the person: the browser and the headless runner both run the steps in
 * order and stop there. The ones after it were never run and nothing will ever answer them. Left
 * unanswered, the history sanitizer dropped them, so the Bot never learned they had not happened,
 * and the Claude Agent SDK's Bot, which waits for an answer to every step it asked for before it
 * goes on, waited for them for ever: the person's decision reached it and it said nothing.
 *
 * A step that was answered before the turn stopped keeps its answer; only a step with none gets this.
 *
 * Escouade (#535, point 2) : SAUF UNE ÉTAPE QUI A PU AGIR. « Les étapes ne sont lancées qu'une à la
 * fois, et jamais après celle qui attend » n'est vrai que du middleware des outils du tour pour ses
 * propres outils (`HeadlessToolsMiddleware`, hors `concurrent`). Un collègue IA intégré exécute les
 * appels d'un même pas en même temps : quand l'un s'arrête pour attendre la personne, la validation
 * native laisse finir les autres (`suspend` attend `allSettled(run.pending)`), mais ne transmet plus
 * leurs réponses, et l'instantané de la reprise, pris quand l'appel retenu a commencé, n'en a aucune.
 * Une écriture à côté d'un envoi qui attend part donc, et lisait « Not run … Run it again »
 * (`server/tests/tasks-connected-apps.integration.test.ts`). Et le middleware exécute encore ses
 * actions d'ordinateur du même pas après une interruption native : leur réponse entre dans la
 * conversation, pas dans l'instantané (`toolkit/tests/etape-a-cote-validation.test.ts`). Rien n'est
 * relancé ici. Chaque étape restée sans réponse dans l'instantané reçoit, dans l'ordre :
 * - la réponse que la conversation enregistrée garde pour elle, si ce n'en est pas une « Not run » ;
 * - sinon « peut-être exécuté », si elle a pu écrire (`unansweredCallMayHaveActed`, sans les actions
 *   d'ordinateur), avec la règle de texte et l'identifiant de la relecture du fil
 *   (`maybeRunAnswerFor`, `maybeRunAnswerId`) ;
 * - sinon « Not run » : une action d'ordinateur du message de la carte, que le middleware n'a jamais
 *   lancée (le formulaire d'un seul souffle, ci-dessus), ou un outil qui ne fait que lire. Dans un
 *   autre message du pas (#2156), l'action d'ordinateur n'a rien ici : `sanitizeSeededHistory` la dit
 *   « peut-être exécutée » (#454).
 */
function notRunBeside(
  continuation: NonNullable<Parameters<TurnRunner>[0]["continuation"]>,
  stored: readonly Message[],
): Message[] {
  const { messages, toolCallId } = continuation.snapshot;
  /** Le message de la carte. Le pas peut en avoir d'autres (#2156). */
  const asked = new Set(
    messages.flatMap((message) =>
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.id === toolCallId)
        ? message.toolCalls.map((call) => call.id)
        : [],
    ),
  );
  const answered = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  /** Escouade (#535) : la réponse que la conversation garde pour chaque étape, la première. */
  const kept = new Map<string, Message>();
  for (const message of stored)
    if (
      message.role === "tool" &&
      !kept.has(message.toolCallId) &&
      !(
        typeof message.content === "string" &&
        message.content.startsWith(NOT_RUN_HEAD)
      )
    )
      kept.set(message.toolCallId, message);
  // Escouade (#2156) : du pas entier. Une phrase entre deux actions le coupe en plusieurs messages.
  return appelsDuPas(messages, toolCallId)
    .filter((call) => call.id !== toolCallId && !answered.has(call.id))
    .flatMap((call): Message[] => {
      const answer = kept.get(call.id);
      if (answer) return [answer];
      const name = call.function.name;
      if (unansweredCallMayHaveActed(name))
        return [
          {
            id: maybeRunAnswerId(call.id),
            role: "tool",
            toolCallId: call.id,
            content: maybeRunAnswerFor(name, SERVER_RUNS_COMPUTER),
          },
        ];
      // Une action d'ordinateur d'un autre message a pu partir (#454) : la relecture le dit.
      if (
        !asked.has(call.id) &&
        unansweredCallMayHaveActed(name, SERVER_RUNS_COMPUTER)
      )
        return [];
      return [
        {
          id: `${continuation.messageId}:${call.id}`,
          role: "tool",
          toolCallId: call.id,
          content: NOT_RUN_WHILE_WAITING,
          error: NOT_RUN_WHILE_WAITING,
        },
      ];
    });
}

/** Le début de chaque réponse « non exécuté » (`notRun` de `shared/approval-outcomes.ts`). */
const NOT_RUN_HEAD = notRun("\u0000").split("\u0000")[0] ?? "Not run: ";

/** The run's input: this run's id, the conversation, the tools it is offered, and any resume. */
/**
 * The `forwardedProps` key a headless turn names the skill the person picked under. The server's
 * runtime reads it (`server/src/plugins/picked-skill.ts`) beside the `/<command>` a browser message
 * starts with.
 */
export const PICKED_SKILL_PROP = "openbotSkill";

/**
 * Escouade (#106) : la clé où le SDK de CopilotKit posait son contexte d'analyse dans les
 * `forwardedProps` d'un run. Escouade ne l'écrit plus depuis #31, et la frontière du navigateur la
 * retire, mais l'instantané d'une reprise écrit avant peut encore la porter. Elle est retirée ici,
 * avant que l'hôte enrichisse l'entrée : quand `prepareRunInput` échoue, rien d'autre ne la retire,
 * et elle arrivait jusqu'au Bot.
 *
 * C'est la même clé que `ANALYTICS_CONTEXT_KEY` de `server/src/telemetry/product.ts`. Le toolkit ne
 * dépend pas du serveur, d'où les deux constantes. #201 retire `product.ts` : celle-ci restera seule.
 */
export const ANALYTICS_CONTEXT_PROP = "__copilotkitAnalyticsContext";

/** Les `forwardedProps` repris d'une reprise, sans le contexte d'analyse de CopilotKit. */
function carriedProps(carried: unknown): unknown {
  if (!carried || typeof carried !== "object" || Array.isArray(carried))
    return carried;
  if (!(ANALYTICS_CONTEXT_PROP in carried)) return carried;
  const { [ANALYTICS_CONTEXT_PROP]: _dropped, ...kept } = carried as Record<
    string,
    unknown
  >;
  return kept;
}

export function turnInput(input: {
  threadId: string;
  runId: string;
  messages: Message[];
  state: unknown;
  tools: readonly HeadlessTool[];
  continuation?: Parameters<TurnRunner>[0]["continuation"];
  skill?: string;
  timeZone?: string;
}): RunAgentInput {
  const {
    threadId,
    runId,
    messages,
    state,
    tools,
    continuation,
    skill,
    timeZone,
  } = input;
  const carried = carriedProps(continuation?.snapshot.forwardedProps);
  return {
    threadId,
    runId,
    messages,
    state,
    tools: tools.filter((tool) => !tool.hidden).map((tool) => tool.definition),
    context: continuation?.snapshot.context ?? [],
    /*
     * An approval's resume carries what the run it continues was sent, the picked skill with it.
     * Escouade (#1764) : le fuseau de l'hôte d'abord, pour que celui de l'instantané d'une reprise
     * l'emporte : la reprise continue le tour tel qu'il a été lancé.
     */
    forwardedProps:
      skill || timeZone
        ? {
            ...(timeZone ? { [PERSON_TIME_ZONE_PROP]: timeZone } : {}),
            ...(carried && typeof carried === "object" ? carried : {}),
            ...(skill ? { [PICKED_SKILL_PROP]: skill } : {}),
          }
        : carried,
    ...(continuation
      ? {
          resume: [
            {
              interruptId: continuation.snapshot.toolCallId,
              status: "resolved" as const,
              payload: continuation.result.content,
            },
          ],
        }
      : {}),
  };
}

/**
 * The thread's lock for one run, held until it is released.
 *
 * Acquired with this run's own id and renewed on a heartbeat with the same id, so the lock the
 * cleanup releases is the lock that was taken. A renew refused as a conflict means somebody else is
 * in this thread — the person, most likely, having just typed something — so the heartbeat stops
 * and `onLost` is told, once; the caller stops the turn rather than write its events into their
 * run. A renew that merely failed is skipped; see `keepLease`.
 *
 * This is a deliberate departure from the runtime's own channel runner (`channel-manager.mjs:257-273`),
 * which stops on any renewal error: a turn stopped by a network blip is retried from the start, and
 * a Bot that already sent an email sends it again.
 */
type Lease = {
  /** Stop renewing. Safe to call more than once. */
  stopHeartbeat: () => void;
  /** Give the lock back. Never rejects: the TTL is the backstop for a cleanup that cannot be reached. */
  release: () => Promise<void>;
};

async function takeLease(input: {
  intelligence: ThreadPlatform;
  threadId: string;
  runId: string;
  userId: string;
  agentId: string;
  ttlSeconds: number;
  heartbeatMs: number;
  onLost: (error: unknown) => void;
}): Promise<Lease> {
  const {
    intelligence,
    threadId,
    runId,
    userId,
    agentId,
    ttlSeconds,
    heartbeatMs,
    onLost,
  } = input;
  await intelligence.ɵacquireThreadLock({
    threadId,
    runId,
    userId,
    agentId,
    ttlSeconds,
  });

  const heartbeat = keepLease({
    renew: () => intelligence.ɵrenewThreadLock({ threadId, runId, ttlSeconds }),
    everyMs: heartbeatMs,
    lifetimeMs: ttlSeconds * 1000,
    onLost,
  });

  return {
    stopHeartbeat: heartbeat.stop,
    release: () =>
      intelligence
        .ɵcleanupThreadLock({ threadId, runId })
        .catch(() => undefined),
  };
}

/**
 * How a headless turn ended: exactly one of these per turn, decided by {@link settle} and turned into
 * a reply or an error only by {@link conclude}.
 */
export type TurnOutcome =
  /** The Bot answered. */
  | ({ kind: "completed"; components: DrawnComponent[] } & TurnReply)
  /** The run itself failed: a RUN_ERROR, a broken stream, a cancellation, or a stop that never landed. */
  | { kind: "failed"; error: unknown }
  /** The thread's lock was lost partway through, so whatever the turn said is not an answer. */
  | { kind: "lockLost"; error: unknown }
  /** The deadline stopped the run; whatever it had said is half a sentence. */
  | { kind: "timedOut" }
  /** Escouade (#603) : a person stopped the run (their Stop). Not a failure, never retried. */
  | { kind: "stopped" }
  /** The turn is waiting on a person, with a durable request open. */
  | { kind: "suspended"; suspension: HeadlessToolSuspension }
  /** The turn stopped to ask a question with nobody there to answer it. */
  | { kind: "interrupted" }
  /** The run finished and said nothing. */
  | { kind: "empty" };

/** Everything a finished run left behind, which is all {@link settle} decides from. */
export type TurnEvidence = {
  /** Set when the run's own promise rejected; wrapped because the rejection itself may be anything. */
  failed?: { error: unknown };
  /** The renew failure that lost the lock, when one did. */
  heartbeatError?: unknown;
  /** Whether the deadline stopped the run. */
  stopped: boolean;
  /**
   * Escouade (#603) : whether a person stopped the run, a stop the turn did not make itself (the
   * runtime's stop route, handed to the runner). Absent is no.
   */
  stoppedBySomebody?: boolean;
  /** The waiting the run announced through its `openbot.headless.waiting` event. */
  waiting?: HeadlessToolSuspension;
  /**
   * Escouade (#1575) : la phrase du RUN_ERROR d'une réponse coupée à sa longueur maximale. Le tour
   * n'est pas un échec : il a répondu en partie, et le relancer serait coupé au même endroit. La
   * phrase suit la réponse partielle. Absent : la réponse n'est pas coupée.
   */
  coupee?: string;
  /** The messages this run added to the agent. */
  added: Message[];
  /**
   * Escouade (#1787) : tout le fil à la fin du tour, ce que ce tour a ajouté compris : une réponse peut
   * citer un article lu à un tour précédent, ou avant la validation qui l'a arrêtée.
   */
  fil?: Message[];
  /** What was streamed, for when nothing was added. */
  chunks: string[];
  pendingInterrupts: AbstractAgent["pendingInterrupts"];
  componentNames: ReadonlySet<string>;
};

/**
 * The one decision about how a turn ended, in this order and no other.
 *
 * A failure that escaped the run wins, because nothing after it was reached. Then a lost lock and the
 * deadline: a turn that lost its lock or was stopped is not a turn that answered, however much text it
 * produced first. Then a waiting, announced or carried on the interrupt, which names the request a
 * person still has to answer. Then a bare interrupt, checked BEFORE the empty reply: a turn that
 * interrupted before saying anything has both conditions true at once, and "finished without saying
 * anything" would be a lie about a turn that in fact stopped to ask a question.
 *
 * Escouade (#603) : UN ARRÊT DEMANDÉ PASSE DEVANT UN ÉCHEC. Un tour qu'une personne ou son délai a
 * arrêté finit « arrêté », même si l'arrêt l'a fait finir en erreur (un pas coupé avec les outils du
 * tour finit par un RUN_ERROR) ou sans rien dire : rendu comme un échec, l'appelant le relançait, et
 * le modèle rappelé refaisait ce que l'arrêt avait empêché. Seul le filet du délai passe devant :
 * il est déjà un arrêt (`TurnTimedOutError`), avec son propre texte.
 */
export function settle(evidence: TurnEvidence): TurnOutcome {
  if (evidence.failed && isTurnStopped(evidence.failed.error))
    return { kind: "failed", error: evidence.failed.error };
  if (evidence.stoppedBySomebody) return { kind: "stopped" };
  if (evidence.stopped) return { kind: "timedOut" };
  if (evidence.failed) return { kind: "failed", error: evidence.failed.error };
  if (evidence.heartbeatError !== undefined)
    return { kind: "lockLost", error: evidence.heartbeatError };
  if (evidence.waiting)
    return { kind: "suspended", suspension: evidence.waiting };

  // The diff first, the streamed chunks as the fallback: the diff is what was persisted, which is
  // what the person will read in the channel, and the chunks are only what went past.
  const said = evidence.added
    .map(assistantText)
    .filter((text): text is string => text !== undefined);
  const partielle = (said.length > 0 ? said : evidence.chunks).join("\n\n");
  const replyText =
    evidence.coupee && partielle.length > 0
      ? `${partielle}\n\n${evidence.coupee}`
      : partielle;

  // The waiting details, when the CUSTOM event did not survive the trip, ride on the interrupt.
  const carried = evidence.pendingInterrupts
    .map((interrupt) => interrupt.metadata?.[OPENBOT_WAITING_METADATA])
    .find(
      (value): value is HeadlessWaiting & { message?: string } =>
        !!value &&
        typeof value === "object" &&
        typeof (value as { kind?: unknown }).kind === "string",
    );
  if (carried)
    return {
      kind: "suspended",
      suspension: new HeadlessToolSuspension(
        carried.message ?? "The turn is waiting for human input.",
        carried,
      ),
    };
  if (evidence.pendingInterrupts.length > 0) return { kind: "interrupted" };
  if (replyText.length === 0) return { kind: "empty" };
  const textes = textesCites(evidence.fil ?? evidence.added, replyText);
  return {
    kind: "completed",
    replyText,
    components: drawnComponents(evidence.added, evidence.componentNames),
    ...(textes.length > 0 ? { textes } : {}),
  };
}

/**
 * A turn that finished and said nothing. A failure for a turn somebody is waiting to read, which is
 * every turn but one: a check-in that read what it was asked to and found nothing new often ends
 * without a closing line, and for it silence is the answer. Its own class so that caller can tell
 * this apart by type; everyone else meets it as the error it always was, word for word.
 */
export class EmptyTurnError extends Error {
  constructor() {
    super("The turn finished without saying anything.");
    this.name = "EmptyTurnError";
  }
}

/**
 * Escouade (#603) : un tour arrêté, par une personne (son Stop) ou par son délai. UNE FIN VOULUE,
 * PAS UN ÉCHEC. Aucun appelant ne le relance : un tour relancé rappelle le modèle, et l'action que
 * l'arrêt a empêchée (un courriel, une écriture) partait au second run. La tâche, la reprise après
 * validation, la réponse à une question et la routine le reconnaissent par cette classe
 * ({@link isTurnStopped}), jamais par son texte, et l'inscrivent au registre (`agent.turn_stopped`).
 */
export class TurnStoppedError extends Error {
  constructor(
    message: string,
    /** Qui a arrêté le tour : une personne, ou son délai. */
    readonly stoppedBy: "person" | "deadline",
  ) {
    super(message);
    this.name = "TurnStoppedError";
  }
}

/** Escouade (#603) : vrai pour un tour arrêté, par une personne ou par son délai. */
export function isTurnStopped(error: unknown): error is TurnStoppedError {
  return error instanceof TurnStoppedError;
}

/**
 * Escouade (#82) : un tour arrêté par son délai, ou que l'arrêt n'a pas pu stopper à temps. Le
 * message reste celui d'avant ; la classe laisse un appelant le reconnaître sans lire le texte : une
 * consultation dépassée est rendue au chef d'équipe avec la phrase de la spec, pas comme une erreur.
 *
 * Escouade (#603) : un tour arrêté comme un autre ({@link TurnStoppedError}), que personne ne relance.
 */
export class TurnTimedOutError extends TurnStoppedError {
  constructor(message: string) {
    super(message, "deadline");
    this.name = "TurnTimedOutError";
  }
}

/**
 * Escouade (#150) : pourquoi le signal d'un tour l'arrête, pour la télémétrie (`onKnownStop`). Un
 * hôte qui arrête un tour pour un délai à lui l'arrête avec un `TurnTimedOutError` pour raison :
 * c'est un dépassement de délai, pas une annulation. La consultation d'un chef d'équipe arrête ainsi
 * le tour de son spécialiste, son délai comptant depuis son lancement
 * (`server/src/agents/subagent.ts`). Toute autre raison (une personne qui arrête, une pause) reste
 * une annulation.
 */
function raisonDeLArret(
  signal: AbortSignal | undefined,
): "cancelled" | "timeout" {
  return signal?.reason instanceof TurnTimedOutError ? "timeout" : "cancelled";
}

/**
 * The outcome as the caller receives it: a reply, or the error that names what happened.
 *
 * For a lost lock and a deadline, `stopped` is awaited first — the reference's own order
 * (`channel-manager.mjs:311-313`) — so a stop this turn itself requested has actually settled before
 * it is reported on, not just been requested.
 */
async function conclude(
  outcome: TurnOutcome,
  stopped: Promise<unknown> | undefined,
  turnTimeoutMs: number,
): Promise<TurnReply> {
  switch (outcome.kind) {
    case "failed":
      throw outcome.error;
    case "lockLost":
      await stopped;
      throw outcome.error;
    case "timedOut":
      await stopped;
      throw new TurnTimedOutError(
        `The routine's turn was stopped after ${Math.round(turnTimeoutMs / 1000)}s.`,
      );
    case "stopped":
      throw new TurnStoppedError("The turn was stopped.", "person");
    case "suspended":
      throw outcome.suspension;
    case "interrupted":
      throw new Error(
        "The turn stopped to ask a question, and a routine has nobody to ask.",
      );
    case "empty":
      throw new EmptyTurnError();
    case "completed":
      return {
        replyText: outcome.replyText,
        ...(outcome.components.length > 0
          ? { components: outcome.components }
          : {}),
        ...(outcome.textes ? { textes: outcome.textes } : {}),
      };
  }
}

export function createTurnRunner(options: {
  intelligence: ThreadPlatform;
  runner: RunnerLike;
  /** Checked before anything else; see `serverTurnAdmission` in agents/turn-admission.ts. */
  admission: TurnAdmission;
  /** The owner's coworkers, resolved as the owner. Built per turn, keyed by registry id. */
  buildAgentFor: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
    /**
     * Escouade (#82) : l'échéance de ce tour, en millisecondes depuis l'époque : son lancement plus
     * `turnTimeoutMs`. Un chef d'équipe qui consulte un collègue arrête la consultation au moins
     * `TURN_LIMITS.consultationMarginMs` avant. Seul un tour sans navigateur en a une.
     */
    echeance?: number;
  }) => Promise<AbstractAgent>;
  toolsForTurn?: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    threadId: string;
    runId: string;
  }) => Promise<HeadlessTool[]>;
  /**
   * The governed gallery, so a turn with no browser can still answer with a chart. Offered and
   * decided exactly as the browser would for this Bot. Absent, nothing is offered and nothing is
   * reported as drawn.
   */
  components?: ComponentCatalog;
  /** How long one headless turn may take before it is stopped. */
  turnTimeoutMs?: number;
  lockTtlSeconds?: number;
  heartbeatMs?: number;
  /** See `TURN_LIMITS.abortGraceMs`; injectable so a test need not wait five real seconds. */
  abortGraceMs?: number;
  /** Host-owned input enrichment before the runner publishes RUN_STARTED.input. */
  prepareRunInput?: (
    input: RunAgentInput,
    turn: Parameters<TurnRunner>[0],
  ) => Promise<RunAgentInput>;
  /** A cancellation/timeout this host actually observed, separate from stream completion. */
  onKnownStop?: (
    actorUserId: string,
    runId: string,
    outcome: "cancelled" | "timeout",
  ) => Promise<void>;
}): TurnRunner {
  const {
    intelligence,
    runner,
    admission,
    buildAgentFor,
    toolsForTurn,
    components,
    turnTimeoutMs = TURN_LIMITS.turnTimeoutMs,
    lockTtlSeconds = TURN_LIMITS.lockTtlSeconds,
    heartbeatMs = TURN_LIMITS.heartbeatMs,
    abortGraceMs = TURN_LIMITS.abortGraceMs,
  } = options;

  return async (hostTurn) => {
    /*
     * Escouade (#82) : l'échéance du tour, comptée depuis son lancement. Prise avant l'admission et la
     * construction du collègue IA, donc jamais plus tard que l'arrêt réel, dont le minuteur part
     * après elles.
     */
    const echeance = Date.now() + turnTimeoutMs;
    let {
      ownerUserId,
      routineId,
      agentId,
      threadId,
      instruction,
      initiator: suppliedInitiator,
      continuation,
      signal,
      userMessage,
      runId: suppliedRunId,
      depth,
      onText,
      skill,
      timeZone,
    } = hostTurn;
    if (signal?.aborted) throw new Error("The headless turn was cancelled.");
    /*
     * One id for this turn, minted once.
     *
     * The same value goes to the lock acquire, to every renew, to `runner.stop`, and to the cleanup.
     * `ɵacquireThreadLock` does echo back a canonical `threadId` and `runId` — and the Channels path
     * adopts them, because a Slack thread id is not a platform one — but ours already IS the canonical
     * pair: the thread was just created through `getOrCreateThread` below, and the run id is minted
     * here and nowhere else. Re-minting or re-reading it is how a renew keeps a different lock alive
     * than the one the cleanup releases.
     *
     * Escouade (#308) : minted before the admission, which records the admitted turn under it.
     */
    const runId = suppliedRunId ?? crypto.randomUUID();
    if (!runId.trim())
      throw new Error("The headless turn needs a non-empty run id.");
    // A paused Bot or a refused capability throws here; a pause mid-turn aborts the returned signal.
    /*
     * A continuation, or a subagent's or a consultation's turn, carries on a turn already admitted
     * (#69). Escouade (#562) : said by the host (`continuing`), no longer read from the telemetry
     * trigger, which a Bot-addressed group turn also carries.
     */
    const continuing =
      continuation !== undefined || hostTurn.continuing === true;
    // La chaîne portée : celle dont le tour hérite, ou celle de la validation qu'il reprend (#83).
    const carriedChain =
      hostTurn.chain ?? chaineDesProps(continuation?.snapshot.forwardedProps);
    const admitted = admittedTurn(
      await admission({
        ownerUserId,
        agentId,
        threadId,
        signal,
        runId,
        ...(continuing ? { continuing } : {}),
        ...(carriedChain ? { chain: carriedChain } : {}),
      }),
      carriedChain,
    );
    signal = admitted.signal;
    const chain = admitted.chain;
    if (continuation && continuation.snapshot.threadId !== threadId)
      throw new Error(
        "The interrupted conversation does not match this thread.",
      );
    const initiator = suppliedInitiator ?? {
      kind: "routine" as const,
      id: routineId,
    };

    /*
     * THE ONE ADDITION over `runCanonicalChannelAgent`.
     *
     * A routine may be the very first thing to touch this (person, channel) thread. In the browser
     * path the thread is created by the first message anybody sends; here there is no browser, and
     * every call below — history, the lock, the run — is about a thread the platform has never heard
     * of. `getOrCreateThread` is public API, idempotent, and already handles the 409 create-race
     * (`client.d.mts:603-621`), so it is safe on the thousandth firing as well as the first.
     */
    await intelligence.getOrCreateThread({
      threadId,
      userId: ownerUserId,
      agentId,
    });

    /*
     * History, seeded by us because nobody else will.
     *
     * The browser path takes history from the request body (`handle-run.mjs:44`) and the Channels path
     * loads its own; a headless turn has neither, so a routine that did not do this would ask its Bot
     * the same question every night with no memory of the last answer. `historyOrEmpty` is the
     * 404-on-a-fresh-thread case: `getOrCreateThread` above makes that rare, not impossible, since a
     * concurrent delete is still a thing that can happen between the two calls.
     *
     * And sanitized on the way in — see {@link sanitizeSeededHistory}, which is the difference
     * between a routine that survives one interrupted chat turn and one that never fires again.
     */
    const history = await historyOrEmpty(
      () => intelligence.getThreadMessages({ threadId, userId: ownerUserId }),
      { messages: [] as ThreadHistoryMessage[] },
    );

    /*
     * This turn's own message — and the ONLY message that is framed. See {@link frameFiring} for the
     * firing it did nothing on. The seeded history above is untouched, which is what keeps a previous
     * firing's framed message (it persisted, so it is back here as history) from being framed twice.
     */
    const turn =
      userMessage ??
      ({
        id: crypto.randomUUID(),
        role: "user",
        content: frameFiring(instruction),
      } as Message);
    /** Escouade (#1848) : une fonction, pour que la reprise la refasse avec le fil relu sous le verrou. */
    const composer = async (fil: readonly ThreadHistoryMessage[]) => {
      const stored = fil.map(toAgentMessage);
      const seeded = sanitizeSeededHistory(
        stored,
        new Set(),
        SERVER_RUNS_COMPUTER,
      );
      /*
       * Escouade (#1845) : l'instantané date de l'ouverture de la carte ou de la question. Une action
       * qui attendait alors a pu être faite depuis, et celle d'à côté attend peut-être encore : sans
       * cela, `notRunBeside` la dirait « peut-être faite ».
       */
      const reprise =
        continuation && intelligence.etatDesAppels
          ? {
              ...continuation,
              snapshot: {
                ...continuation.snapshot,
                messages: await intelligence.etatDesAppels({
                  threadId,
                  userId: ownerUserId,
                  messages: continuation.snapshot.messages,
                  sauf: continuation.snapshot.toolCallId,
                }),
              },
            }
          : continuation;
      return turnMessages({
        seeded,
        historicIds: new Set(fil.map((message) => message.id)),
        turn,
        ...(reprise ? { continuation: reprise, stored } : {}),
      });
    };
    let { messages, persistedInputMessages } = await composer(history.messages);

    /*
     * The Bot, resolved as its owner, and pointed at this thread.
     *
     * `threadId` and the messages are assigned ON THE AGENT because that is where the runner reads
     * them from: it calls `agent.runAgent(input, …)` (`intelligence.mjs:309`) and `runAgent` rebuilds
     * its own `RunAgentInput` from `this.threadId`, `this.messages` and `this.state` through
     * `prepareRunAgentInput`, taking only `runId`, `tools`, `context` and `forwardedProps` from what
     * is passed. So an input object alone would run the right id against an empty conversation.
     *
     * `agent.run` is never called from here. The runner owns the run: it is what stamps canonical
     * ownership on every event and pushes them to the gateway, which is the whole reason this file
     * exists rather than a bare `runAgent`.
     */
    const agent = await buildAgentFor({
      ownerUserId,
      agentId,
      initiator,
      ...(depth ? { depth } : {}),
      echeance,
    });
    agent.threadId = threadId;
    /*
     * A Stop this turn did not make itself: a person pressing Stop on the thread, which the runtime's
     * stop route hands to the runner. Known here as a cancel, like the turn's own. A lost lock is the
     * turn's own stop and is not reported as one.
     */
    let stoppingHere = false;
    /** Escouade (#535) : un arrêt que le tour n'a pas fait lui-même, le Stop d'une personne. */
    let stoppedBySomebody = false;
    observeDetachedRun(
      agent,
      () => stoppingHere,
      () => {
        stoppedBySomebody = true;
        void options
          .onKnownStop?.(ownerUserId, runId, "cancelled")
          .catch(() => {
            console.warn(
              JSON.stringify({
                type: "product-telemetry",
                reason: "stop_observation_failed",
              }),
            );
          });
      },
    );
    agent.setMessages(messages);
    if (continuation) agent.setState(continuation.snapshot.state);
    const headlessTools = [
      ...((await toolsForTurn?.({
        ownerUserId,
        agentId,
        initiator,
        threadId,
        runId,
      })) ?? []),
      ...((await components?.toolsForTurn({
        agentId,
        ownerUserId,
        initiator,
      })) ?? []),
    ];
    /*
     * Escouade (#535) : arrêté, le tour répond lui-même à ses appels en cours, dans son propre flux
     * (`AppelsEnCoursMiddleware`). Posé avant les outils du tour, donc à l'extérieur : il voit le
     * terminal qu'ils émettent, et sait lesquels ils exécutent. Le drapeau est mis en tête de
     * `stopTurn`, avant `abortRun`, et par l'observateur du runner pour le Stop d'une personne,
     * avant que le runner n'interrompe l'agent : il est vrai quand le flux de l'agent se ferme.
     *
     * Escouade (#603) : le même drapeau arrête le tour entre deux pas. Les outils du tour ne
     * rappellent pas le modèle, et ne lancent plus d'appel, une fois l'arrêt demandé.
     */
    const arretDemande = () => stoppingHere || stoppedBySomebody;
    agent.use(
      new AppelsEnCoursMiddleware({
        arretDemande,
        horsAgent: new Set(headlessTools.map((tool) => tool.definition.name)),
      }),
    );
    if (headlessTools.length > 0)
      agent.use(
        new HeadlessToolsMiddleware(
          headlessTools,
          initiator,
          arretDemande,
          () => stoppedBySomebody,
        ),
      );
    if (signal?.aborted) throw new Error("The headless turn was cancelled.");

    let input = turnInput({
      threadId,
      runId,
      messages,
      state: agent.state,
      tools: headlessTools,
      ...(continuation ? { continuation } : {}),
      ...(skill ? { skill } : {}),
      ...(timeZone ? { timeZone } : {}),
    });

    if (options.prepareRunInput) {
      try {
        input = await options.prepareRunInput(input, hostTurn);
      } catch {
        console.warn(
          JSON.stringify({
            type: "product-telemetry",
            reason: "headless_context_failed",
          }),
        );
      }
    }
    // La chaîne du tour, posée par l'hôte et nulle part ailleurs : ses appels d'outils la lisent (#83).
    if (chain)
      input = {
        ...input,
        forwardedProps: propsAvecChaine(input.forwardedProps, chain),
      };

    /*
     * The reply is recovered by diffing the agent, because the runner throws away what `runAgent`
     * returns (`intelligence.mjs:309` awaits it and discards the `RunAgentResult`), so `newMessages`
     * is unreachable from out here. This is the before-picture.
     */
    let before = new Set(agent.messages.map((message) => message.id));
    const chunks: string[] = [];
    /*
     * Escouade (#428) : les mots de la personne, remis entre deux pas (`copilotkit/remise.ts`), passent
     * par le même flux qu'une réponse. Ils ne sont ni la réponse du tour, ni ce qu'il dit en cours.
     */
    const fromThePerson = new Set<string>();
    const spoken = agent.subscribe({
      onTextMessageStartEvent: ({ event }) => {
        if (event.role === "user") fromThePerson.add(event.messageId);
      },
      onTextMessageEndEvent: ({ event, textMessageBuffer }) => {
        if (fromThePerson.has(event.messageId)) return;
        if (textMessageBuffer.length > 0) chunks.push(textMessageBuffer);
      },
      // The buffer is the message before this delta, so the delta is appended to report it.
      ...(onText
        ? {
            onTextMessageContentEvent: ({
              event,
              textMessageBuffer,
            }: {
              event: { delta: string; messageId: string };
              textMessageBuffer: string;
            }) => {
              if (fromThePerson.has(event.messageId)) return;
              onText(
                [...chunks, `${textMessageBuffer}${event.delta}`].join("\n\n"),
              );
            },
          }
        : {}),
    });

    let deadline: ReturnType<typeof setTimeout> | undefined;
    let backstop: ReturnType<typeof setTimeout> | undefined;
    let heartbeatError: unknown;
    let lockLost = false;
    let waiting: HeadlessToolSuspension | undefined;
    /** Whether the deadline stopped this turn. See `settle`. */
    let stopped = false;
    /** Set when the run's promise rejected, so it can be reported after the lock is released. */
    let failed: { error: unknown } | undefined;
    /** Escouade (#1575) : la phrase d'une réponse coupée à sa longueur maximale. Voir `settle`. */
    let coupee: string | undefined;
    /**
     * `stopCanonicalRun`'s shape (`channel-manager.mjs:222-229`): one promise for the whole turn,
     * not one per caller. Both the heartbeat-reject path and the deadline path call `stopTurn`, and
     * without the `??=` each would issue its own `runner.stop`, which is two stops racing each other
     * for one run id. The seam note above about the acquire echo applies here too: if this file ever
     * adopts the acquired `threadId`/`runId` instead of minting its own, it must guard the echo the
     * way `run.mjs:94` does — `lock.threadId || threadId` — before trusting it, not use it bare.
     */
    let stopPromise: Promise<boolean | undefined> | undefined;
    let cancelTurn: (() => void) | undefined;
    /**
     * Escouade (#603) : la fin du flux du runner, sa fin ou son erreur, qui ne rejette jamais. Le
     * runner ne finit son flux qu'une fois le run clos (`finalizeRun` de `InMemoryAgentRunner`) :
     * jusque-là, le run arrêté tourne encore, et la conversation n'est pas rendue.
     */
    let finDuRun: Promise<void> | undefined;
    /** Escouade (#603) : vrai dès que {@link finDuRun} est arrivée. */
    let runClos = false;

    /** Stop this exact run, both ends: the agent's own abort and the runner's stop flag. */
    const stopTurn = () => {
      stoppingHere = true;
      try {
        agent.abortRun();
      } catch {
        // An agent that cannot be aborted must not stop us telling the runner to give up. The
        // reason it refused is not actionable here and `runner.stop` is the half that matters:
        // it sets `stopRequested`, which is what makes `finalizeRunEvents` close the run as
        // stopped rather than leaving it open for ever on the platform.
      }
      stopPromise ??= runner.stop({ threadId, runId }).catch(() => undefined);
    };

    const lease = await takeLease({
      intelligence,
      threadId,
      runId,
      userId: ownerUserId,
      agentId,
      ttlSeconds: lockTtlSeconds,
      heartbeatMs,
      /*
       * A lock we no longer hold means somebody else is in this thread — the person, most likely,
       * having just typed something. Continuing would write this turn's events into their run, so
       * the turn is stopped and the failure is raised rather than recovered.
       */
      onLost: (error) => {
        heartbeatError = error;
        lockLost = true;
        stopTurn();
      },
    });

    try {
      /*
       * Escouade (#1848) : le fil a été lu avant de prendre le verrou. Un tour de la personne qui a
       * fini entre les deux manquerait à la reprise, qui referait ce qu'il a fait. Relu ici, plus rien
       * ne le change.
       */
      if (continuation) {
        const { messages: relus } = await historyOrEmpty(
          () =>
            intelligence.getThreadMessages({ threadId, userId: ownerUserId }),
          { messages: [] as ThreadHistoryMessage[] },
        );
        const lus = history.messages;
        if (
          relus.length !== lus.length ||
          relus.some(({ id }, index) => id !== lus[index]?.id)
        ) {
          ({ messages, persistedInputMessages } = await composer(relus));
          agent.setMessages(messages);
          before = new Set(messages.map(({ id }) => id));
        }
        const fil = relus.map(toAgentMessage);
        const { essais } = continuation;
        const repere = essais?.repere ?? repereDuFil(fil);
        // Avant que rien ne parte : un essai qui agit sans repère serait refait.
        if (essais && !essais.repere && repere) await essais.noter(repere);
        input = {
          ...input,
          messages,
          forwardedProps: avecLesEssais(
            avecLePassage(
              input.forwardedProps,
              continuation.snapshot.messages,
              messages,
            ),
            essais ? messagesDesEssais(fil, repere) : [],
          ),
        };
      }
      const cancelled = new Promise<never>((_resolve, reject) => {
        cancelTurn = () => {
          void options
            .onKnownStop?.(ownerUserId, runId, raisonDeLArret(signal))
            .catch(() => {
              console.warn(
                JSON.stringify({
                  type: "product-telemetry",
                  reason: "stop_observation_failed",
                }),
              );
            });
          stopTurn();
          reject(new Error("The headless turn was cancelled."));
        };
        signal?.addEventListener("abort", cancelTurn, { once: true });
        if (signal?.aborted) cancelTurn();
      });
      const completed = new Promise<void>((resolve, reject) => {
        /*
         * Escouade (#665) : UN TOUR ANNULÉ AVANT LE LANCEMENT DE SON RUN NE LE LANCE PAS. Une pause
         * tombée pendant que le tour se préparait (son verrou, `prepareRunInput`) l'a arrêté juste
         * au-dessus (`cancelTurn`), quand le runner n'avait encore aucun run : `runner.stop` rend
         * faux, et le runner n'en garde rien. Lancé quand même, le run partait : un collègue IA
         * Mastra faisait ses pas et ses outils accordés, et le run se clôturait comme fini, pas
         * comme arrêté. Aucun run n'est lancé : le tour rend son annulation, et son verrou tout de
         * suite.
         */
        if (signal?.aborted) {
          cancelled.catch(reject);
          return;
        }
        let terminal: Error | undefined;
        /*
         * A stop this turn makes (its cancel, a pause, the deadline) is recorded with Intelligence
         * before the run's terminal event, so the run reads as cancelled. The runner does the
         * recording and bounds it; see `run-stop.ts`.
         */
        const recordStop = stopRecorder(
          intelligence,
          { threadId, runId, userId: ownerUserId, agentId },
          () => !lockLost,
        );
        runner
          .run({
            threadId,
            agent,
            input,
            persistedInputMessages,
            ...(recordStop ? { recordStop } : {}),
          })
          .subscribe({
            /*
             * RUN_ERROR THROUGH `next` IS TERMINAL. The Intelligence runner reports a failed run by
             * emitting RUN_ERROR and then COMPLETING the observable (`intelligence.mjs:317-340`) —
             * `error` is only for a socket or durability failure. A RUN_ERROR not caught here would
             * therefore arrive as a successful completion, and the turn would look like a Bot that
             * answered with nothing.
             */
            next: (event) => {
              if (
                event.type === EventType.CUSTOM &&
                event.name === "openbot.headless.waiting"
              ) {
                const value = event.value as HeadlessWaiting & {
                  message?: string;
                };
                waiting = new HeadlessToolSuspension(
                  value.message ?? "The turn is waiting for human input.",
                  value,
                );
              }
              // Escouade (#1575) : une réponse coupée n'est pas un échec à relancer. Voir `settle`.
              if (estReponseCoupee(event)) {
                coupee =
                  "message" in event && typeof event.message === "string"
                    ? event.message
                    : undefined;
                return;
              }
              if (event.type !== EventType.RUN_ERROR || terminal) return;
              const message =
                "message" in event && typeof event.message === "string"
                  ? event.message
                  : "The routine's turn failed.";
              terminal = new Error(message);
              terminal.name = "RoutineTurnRunError";
            },
            error: reject,
            complete: () => {
              if (terminal) reject(terminal);
              else resolve();
            },
          });
      });
      // Avant la course ci-dessous : un run clos est su clos quand elle rend la main.
      const clos = () => {
        runClos = true;
      };
      finDuRun = completed.then(clos, clos);

      const timeout = new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => {
          stopped = true;
          void options
            .onKnownStop?.(ownerUserId, runId, "timeout")
            .catch(() => {
              console.warn(
                JSON.stringify({
                  type: "product-telemetry",
                  reason: "stop_observation_failed",
                }),
              );
            });
          stopTurn();
        }, turnTimeoutMs);
        deadline.unref?.();
        backstop = setTimeout(() => {
          reject(
            new TurnTimedOutError(
              `The routine's turn did not finish within ${Math.round(turnTimeoutMs / 1000)}s and could not be stopped.`,
            ),
          );
        }, turnTimeoutMs + abortGraceMs);
        backstop.unref?.();
      });

      await Promise.race([completed, timeout, cancelled]);
    } catch (error) {
      failed = { error };
    } finally {
      /*
       * THE SINGLE MOST IMPORTANT LINES IN THIS FILE, on every exit path — success, a thrown run, the
       * deadline, a failed heartbeat.
       *
       * While this lock is held, the person's next browser message is refused with 409 "Thread lock
       * denied" (`run.mjs:85-92`) for the whole TTL. A routine that fails quietly and leaks its lock
       * does not just fail: it locks somebody out of their own conversation, at three in the morning,
       * for a reason no screen explains. `release` never rejects, because a cleanup that cannot be
       * reached must not replace the real failure with a second one — the TTL is the backstop for
       * that case.
       *
       * Escouade (#603) : RENDU QUAND LE RUN EST CLOS, PAS AVANT. Le filet du délai et l'annulation
       * rendent la main à l'appelant sans attendre le run : un outil du tour peut encore s'exécuter.
       * Le verrou, lui, et son battement, restent tenus jusqu'à la fin du flux du runner, puis sont
       * rendus. Rendu plus tôt, il laissait croire la conversation libre : un tour suivant prenait le
       * verrou, puis le runtime le refusait (`ThreadAlreadyRunningError`, tant que `stopRequested`),
       * et l'appelant le comptait comme un échec au lieu d'attendre une conversation occupée
       * (`ThreadBusyError`). L'arrêt empêche tout pas suivant (`HeadlessToolsMiddleware`) : le run
       * se clôt dès que l'outil en cours a fini.
       */
      if (!finDuRun || runClos) lease.stopHeartbeat();
      if (cancelTurn) signal?.removeEventListener("abort", cancelTurn);
      if (signal?.aborted) await stopPromise;
      if (deadline !== undefined) clearTimeout(deadline);
      if (backstop !== undefined) clearTimeout(backstop);
      spoken.unsubscribe();
      const rendre = async () => {
        lease.stopHeartbeat();
        await lease.release();
      };
      if (finDuRun && !runClos) void finDuRun.then(rendre);
      else await rendre();
    }

    // Decided and reported only now, after the lock is released, on every path.
    const outcome = settle({
      ...(failed ? { failed } : {}),
      heartbeatError,
      stopped,
      stoppedBySomebody,
      ...(waiting ? { waiting } : {}),
      ...(coupee ? { coupee } : {}),
      added: agent.messages.filter((message) => !before.has(message.id)),
      fil: agent.messages,
      chunks,
      pendingInterrupts: agent.pendingInterrupts,
      componentNames: components?.names ?? new Set(),
    });
    return conclude(outcome, stopPromise, turnTimeoutMs);
  };
}
