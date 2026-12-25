// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type BaseEvent, EventType } from "@ag-ui/client";
import {
  InMemoryAgentRunner,
  ThreadAlreadyRunningError,
  ɵGLOBAL_STORE,
  ɵresolveThreadOwner,
} from "@copilotkit/runtime/v2";
import { isProvisionalOutcome } from "@openbot/shared/approval-outcomes";
import { personError } from "@openbot/shared/person-messages";
import { MESSAGE_TROP_LOURD } from "@openbot/shared/pieces-ecartees";
import { signalRunnerStop } from "@openbot/toolkit/run-stop";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { map, of } from "rxjs";
import { pourPostgres } from "../db/caracteres-refuses";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { localThreadRuns, localThreads } from "../db/schema/threads";
import { conserverPreuvesGrist, historiqueGrist } from "./historique-grist";
import {
  installThreadLoader,
  isServerRun,
  ThreadLocks,
  ThreadNotFoundError,
} from "./local-thread-platform";
import {
  direLesToursCoupes,
  effacerLesMarques,
  estUneMarque,
  garderLaDemande,
  quandLeTourCommence,
} from "./tour-commence";
import { baseEnPanne, ToursEnRetard } from "./tours-en-retard";

/**
 * Le runner des conversations du fork souverain (lot 2) : celui du runtime CopilotKit en mode
 * local (`InMemoryAgentRunner`, MIT), rendu durable par la base du déploiement.
 *
 * Pourquoi dériver plutôt que réécrire : le runner en mémoire porte déjà tout ce qui est délicat
 * (propriété des threads, arrêt, remplacement d'un run concurrent, compaction des événements,
 * points de terminaison locaux des threads). Il ne lui manque que la durée. Ce module ajoute deux
 * choses et rien d'autre :
 *
 * - ÉCRITURE : chaque run terminé que le store accepte (`appendRun`) est écrit dans
 *   `local_threads` / `local_thread_runs`, avec l'instantané des messages du thread. La demande d'un
 *   tour du navigateur l'est dès qu'il commence (`tour-commence.ts`, #2012) ;
 * - LECTURE : au démarrage, `hydrate()` remet en mémoire les conversations les plus récentes, au
 *   plus autant que les bornes du store en admettent ; toute autre conversation est relue en base à
 *   la demande (`ensureLoaded`), avant que le runtime ou un tour du serveur ne la serve (#190).
 *
 * Le store du runtime est un singleton du processus (`ɵGLOBAL_STORE`), borné (`maxThreads`,
 * `maxRunsPerThread`, `maxBytes`) : au-delà, il retire de la mémoire la conversation la moins
 * récemment utilisée. Elle reste en base, entière, et revient en mémoire à sa prochaine lecture :
 * la route des messages, la reprise du flux, un nouveau run, `/api/threads` et les lectures des
 * tours du serveur passent tous par `ensureLoaded` (le crochet `onBeforeHandler` du runtime dans
 * `copilot.ts`, et `loadThread` de `local-thread-platform.ts`). Si la relecture échoue, la route
 * des messages, la reprise du flux et le run répondent 503 plutôt que de servir une mémoire vide
 * (#242). Chaque éviction est journalisée en français. L'écriture et le journal s'accrochent au
 * store une seule fois, quel que soit le nombre de runners créés.
 */

type Store = typeof ɵGLOBAL_STORE;
type EventStore = ReturnType<Store["getOrCreate"]>;
type HistoricRun = EventStore["historicRuns"][number];
type AppendRun = (
  threadId: string,
  writer: EventStore,
  run: HistoricRun,
) => void;

/** Ce que l'accroche transmet à chaque runner durable : un run accepté par le store. */
type Persist = (thread: EventStore, run: HistoricRun) => void;

type ThreadRow = typeof localThreads.$inferSelect;
type RunRow = typeof localThreadRuns.$inferSelect;

const HOOKED = Symbol.for("escouade.postgres-agent-runner.hooked");
const persisters = new Set<Persist>();
let originalAppendRun: AppendRun | undefined;
type DeadlineMessage = { id: string; role: "assistant"; content: string };
/** Les avis reçus depuis le départ d'un tour, jusqu'à l'écriture de son instantané. */
const noticesDuringRun = new WeakMap<
  EventStore,
  Map<string, DeadlineMessage>
>();

function withNotices(
  messages: HistoricRun["messages"],
  notices: Map<string, DeadlineMessage>,
) {
  return [
    ...messages.filter((message) => !notices.has(message.id)),
    ...notices.values(),
  ];
}

export type DeadlineLine = {
  ownerUserId: string;
  threadId: string;
  agentId: string;
  id: string;
  text: string;
};

/** La borne qui a fait retirer une conversation de la mémoire. */
type Bound = "maxThreads" | "maxBytes";

/** Ce que le store du runtime garde privé et que le journal des évictions lit. */
type EvictingStore = {
  evictThreadsIfNeeded?: (protect: string) => void;
  evictByBytesIfNeeded?: (protect: string) => void;
  removeThread?: (threadId: string, thread: EventStore) => void;
};

/** Une taille en octets, dite comme `docs/deployment.md` la dit. */
function bytesLabel(bytes: number): string {
  const mib = bytes / 1024 ** 2;
  return Number.isInteger(mib) && mib >= 1 ? `${mib} Mo` : `${bytes} octets`;
}

/**
 * La ligne de journal d'une éviction : la conversation, le nombre de conversations restées en
 * mémoire, la borne atteinte. Le runtime n'en écrit qu'une, en anglais, à la première éviction, et
 * renvoie à Intelligence ; celle-ci dit ce qui se passe vraiment dans Escouade.
 */
export function evictionLine(input: {
  threadId: string;
  inMemory: number;
  bound: Bound;
  limits: { maxThreads: number; maxBytes: number };
}): string {
  const bound =
    input.bound === "maxThreads"
      ? `borne de ${input.limits.maxThreads} conversations atteinte`
      : `borne de ${bytesLabel(input.limits.maxBytes)} atteinte`;
  return `Conversation ${input.threadId} retirée de la mémoire du serveur : ${input.inMemory} conversations en mémoire, ${bound}. Elle reste en base et sera relue à sa prochaine lecture.`;
}

/**
 * Journalise chaque conversation que le store retire pour tenir ses bornes. Le retrait passe par
 * `removeThread`, appelé aussi pour un effacement (`clear`) ou une purge (`forgetThreads`) : seul
 * celui qui vient d'une borne (`evictThreadsIfNeeded`, `evictByBytesIfNeeded`) est une éviction.
 * Méthodes privées en TypeScript : si le runtime les renomme, le journal se tait et le dit.
 */
function hookEvictions(store: Store) {
  const target = store as unknown as EvictingStore;
  const byThreads = target.evictThreadsIfNeeded;
  const byBytes = target.evictByBytesIfNeeded;
  const remove = target.removeThread;
  if (
    typeof byThreads !== "function" ||
    typeof byBytes !== "function" ||
    typeof remove !== "function"
  ) {
    console.warn(
      "Le store du runtime a changé : les évictions de conversations ne sont plus journalisées.",
    );
    return;
  }
  let bound: Bound | undefined;
  const during =
    (evict: (protect: string) => void, cause: Bound) => (protect: string) => {
      const previous = bound;
      bound = cause;
      try {
        evict.call(store, protect);
      } finally {
        bound = previous;
      }
    };
  target.evictThreadsIfNeeded = during(byThreads, "maxThreads");
  target.evictByBytesIfNeeded = during(byBytes, "maxBytes");
  target.removeThread = (threadId: string, thread: EventStore) => {
    remove.call(store, threadId, thread);
    if (!bound) return;
    try {
      console.warn(
        evictionLine({
          threadId,
          inMemory: store.size,
          bound,
          limits: store.ɵlimits,
        }),
      );
    } catch {}
  };
}

/**
 * Escouade (#1838) : vrai pour un message trop lourd, refusé avant le début de son tour par un RUN_ERROR
 * seul (`lanceAvecLesPieces`, `toolkit/src/copilotkit/pieces-ecartees.ts`).
 *
 * Le runtime ne garde rien d'un tour qui lève avant son premier évènement, mais garde un tour dont le
 * refus EST un évènement, message compris. Le message entrerait alors dans le fil sans que personne ne
 * l'ait lu, et la file des messages en attente, qui l'y trouverait, l'effacerait avec ses pièces au lieu
 * de les rendre (`afterFailure`, `channels/file-d-attente.ts`).
 */
function refusedBeforeStart(events: HistoricRun["events"]): boolean {
  return (
    !events.some((event) => event.type === EventType.RUN_STARTED) &&
    events.some(
      (event) =>
        event.type === EventType.RUN_ERROR &&
        (event as { code?: unknown }).code === MESSAGE_TROP_LOURD,
    )
  );
}

/**
 * Accroche l'écriture au store global, une seule fois par processus. L'original est appelé
 * d'abord : un run que le store refuse (thread évincé ou repris par un autre propriétaire) ne
 * doit jamais être écrit.
 */
function hookStore(store: Store) {
  const holder = store as Store & { [HOOKED]?: true };
  if (holder[HOOKED]) return;
  const original = store.appendRun.bind(store) as AppendRun;
  originalAppendRun = original;
  holder[HOOKED] = true;
  store.appendRun = ((
    threadId: string,
    writer: EventStore,
    run: HistoricRun,
  ) => {
    if (refusedBeforeStart(run.events)) return;
    const pending = noticesDuringRun.get(writer);
    if (pending) {
      // Le tour finissant pouvait ignorer les avis arrivés depuis son départ. Ses derniers
      // messages précèdent ces avis ; appendRun applique la borne d'octets à l'ensemble.
      const history = keepHistory(
        writer.messagesSnapshot,
        run.messages,
      ) as HistoricRun["messages"];
      run.messages = withNotices(history, pending);
      noticesDuringRun.delete(writer);
    }
    run.messages = conserverPreuvesGrist(writer.messagesSnapshot, run.messages);
    original(threadId, writer, run);
    const accepted =
      store.peek(threadId) === writer && writer.historicRuns.at(-1) === run;
    if (!accepted) return;
    for (const persist of persisters) persist(writer, run);
  }) as Store["appendRun"];
  hookEvictions(store);
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type AbandonedRun = { runId: string; error: unknown };

/** Un run tel que la base le tient, sans les caractères qu'elle refuse (`pourPostgres`). */
function runRow(threadId: string, run: HistoricRun) {
  return {
    threadId,
    runId: pourPostgres(run.runId),
    agentId: run.agentId,
    parentRunId: pourPostgres(run.parentRunId),
    events: pourPostgres(run.events) as unknown[],
    createdAt: new Date(run.createdAt),
  };
}

/** L'identifiant d'un message AG-UI, s'il en a un. */
function messageId(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const id = (message as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

/** L'appel auquel répond un résultat d'outil (`role: "tool"`), s'il en est un. */
function answeredCall(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { role, toolCallId } = message as {
    role?: unknown;
    toolCallId?: unknown;
  };
  return role === "tool" && typeof toolCallId === "string"
    ? toolCallId
    : undefined;
}

/** Les appels d'outil que fait un message de l'assistant. */
function madeCalls(message: unknown): string[] {
  if (typeof message !== "object" || message === null) return [];
  const { role, toolCalls } = message as {
    role?: unknown;
    toolCalls?: unknown;
  };
  if (role !== "assistant" || !Array.isArray(toolCalls)) return [];
  return toolCalls.flatMap((call: unknown) => {
    const id =
      typeof call === "object" && call !== null
        ? (call as { id?: unknown }).id
        : undefined;
    return typeof id === "string" ? [id] : [];
  });
}

/** Le texte d'un résultat d'outil : une chaîne, ou ses parties texte. Un objet n'a pas de texte. */
function resultText(message: unknown): string | undefined {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .map((part: unknown) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .join("");
}

/**
 * Ce que vaut un résultat d'outil, du plus provisoire au plus sûr :
 * - 0, une attente de transport : le même test que `needsAnswer` de
 *   `app/src/lib/copilot/handoff-resume.ts` (« Forwarded to client », ou un échec `ok: false` qui
 *   demande de reprendre, `reconnecting` ou `snapshotRequired`) ;
 * - 1, une réponse « non exécuté » : tout texte qui commence comme celles de `notRun`
 *   (`Not run: `), celle que l'app donne à un appel resté sans résultat
 *   (`repairUnansweredToolCalls`) comme celles du serveur (étape à côté d'une étape retenue, étape
 *   après un échec), sauf la réponse d'une demande retirée, au rang 2 (ci-dessous) ; et
 *   « peut-être exécuté » (`MAYBE_RUN`, #423), celle que l'app donne à un appel d'application resté
 *   sans résultat qui a pu écrire : elle ne dit pas ce qui s'est passé, et un vrai résultat la
 *   remplace. Reconnue à sa marque (`MAYBE_RUN_HEAD`, #454),
 *   pas à sa phrase entière : les « Maybe run » déjà en base, ceux de la v0.2.12 compris, restent
 *   provisoires si la phrase est réécrite ;
 * - 2, tout autre résultat, y compris un contenu que l'app ne sait pas lire. Et, bien qu'elle commence
 *   par `Not run: `, la réponse d'une demande retirée pendant qu'elle attendait la personne
 *   (`withdrawnBeforeRunning`, #516) : l'action n'a pas eu lieu, c'est un fait et non une
 *   supposition. Au rang 1, elle cédait au « peut-être exécuté » qu'un autre tour avait écrit
 *   entre-temps (à rang égal, la base garde le sien), et le fil disait « peut-être fait » d'une
 *   action qui n'avait pas eu lieu.
 *
 * Escouade (#1845) : au rang 1 aussi, l'action autorisée encore en cours (`APPROVED_IN_PROGRESS`).
 */
export function resultRank(message: unknown): 0 | 1 | 2 {
  const text = resultText(message);
  if (text === undefined) return 2;
  if (text.trim() === "Forwarded to client") return 0;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === "Forwarded to client") return 0;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { ok?: unknown }).ok === false &&
      ((parsed as { reconnecting?: unknown }).reconnecting === true ||
        (parsed as { snapshotRequired?: unknown }).snapshotRequired === true)
    )
      return 0;
  } catch {
    // Pas du JSON : un texte, lu plus bas.
  }
  return isProvisionalOutcome(text) ? 1 : 2;
}

/**
 * L'historique à écrire quand l'instantané n'a pas tous les messages de la base : jamais plus
 * court qu'elle. Si l'instantané porte déjà tous les messages de la base, il est écrit tel quel.
 * Sinon :
 * - la base d'abord, chaque message dans sa version la plus récente ;
 * - puis les messages nouveaux, dans l'ordre de l'instantané. Un résultat d'outil dont l'appel est
 *   déjà là se place juste après cet appel et les résultats qui le suivent, comme l'app le place
 *   (`repairUnansweredToolCalls`, `handoff-resume.ts`) : après un message plus récent, il ne
 *   répondrait plus à rien pour le modèle.
 *
 * Un appel n'a qu'un résultat. Quand l'instantané a retiré le résultat de la base d'un appel et en
 * apporte un autre, le plus sûr reste (`resultRank`) : une attente cède la place à la réponse que
 * la reprise de relais apporte, un « non exécuté » au vrai résultat qu'une suite du serveur apporte.
 * Un vrai résultat ne cède jamais : ni à « non exécuté » (l'app qui ne sait pas le lire répare
 * l'appel), ni à une attente (un onglet en retard qui la tient encore). À valeur égale, la base
 * garde le sien.
 */
export function keepHistory(base: unknown[], next: unknown[]): unknown[] {
  const nextById = new Map<string, unknown>();
  for (const message of next) {
    const id = messageId(message);
    if (id !== undefined) nextById.set(id, message);
  }
  const baseIds = new Set<string>();
  for (const message of base) {
    const id = messageId(message);
    if (id !== undefined) baseIds.add(id);
  }
  if (
    base.length === baseIds.size &&
    [...baseIds].every((id) => nextById.has(id))
  )
    return next;
  const isNew = (message: unknown) => {
    const id = messageId(message);
    return id === undefined || !baseIds.has(id);
  };
  /** Le meilleur résultat que l'instantané apporte, par appel. */
  const offered = new Map<string, number>();
  for (const message of next) {
    const call = answeredCall(message);
    if (call === undefined || !isNew(message)) continue;
    offered.set(call, Math.max(offered.get(call) ?? -1, resultRank(message)));
  }
  /** Le résultat que la base garde pour un appel quand l'instantané l'a retiré, par appel. */
  const held = new Map<string, number>();
  const written = base.flatMap((message) => {
    const id = messageId(message);
    if (id !== undefined && nextById.has(id)) return [nextById.get(id)];
    const call = answeredCall(message);
    if (call === undefined) return [message];
    const rank = resultRank(message);
    if ((offered.get(call) ?? -1) > rank) return [];
    held.set(call, Math.max(held.get(call) ?? -1, rank));
    return [message];
  });
  for (const message of next) {
    if (!isNew(message)) continue;
    const call = answeredCall(message);
    if (call !== undefined && (held.get(call) ?? -1) >= resultRank(message))
      continue;
    const caller =
      call === undefined
        ? -1
        : written.findIndex((kept) => madeCalls(kept).includes(call));
    if (caller === -1) {
      written.push(message);
      continue;
    }
    let at = caller + 1;
    while (at < written.length && answeredCall(written[at]) !== undefined)
      at += 1;
    written.splice(at, 0, message);
  }
  return written;
}

/**
 * Ce qu'un run a reçu : les identifiants de ses messages, et s'il peut couper la fin de la base.
 * Capté par `run()`, relu par l'écriture du même run (#259).
 */
export type SentMessages = {
  /** Les identifiants des messages que le run a reçus (`input.messages`). */
  ids: readonly string[];
  /**
   * Vrai pour un run du navigateur sans `resume` : seul un tel run peut être un « Régénérer ». Un
   * tour du serveur (`isServerRun`) ne régénère jamais, même quand il ne porte aucun message
   * nouveau, et une reprise après interruption (`resume`) non plus.
   */
  mayCut: boolean;
};

/**
 * L'index du dernier message de la base qu'un « Régénérer » garde, ou `undefined` si le run ne
 * coupe rien (#259).
 *
 * Un « Régénérer » renvoie une partie de la conversation, sans aucun message nouveau, pour que le
 * collègue IA réponde de nouveau : ce qui suit le dernier message renvoyé est remplacé. Un envoi
 * porte toujours un message que la base n'a pas (celui de la personne, ou le résultat d'un outil) :
 * il ne coupe rien. Ne coupe pas non plus un run qui n'a rien reçu, ou que `mayCut` exclut.
 *
 * Le dernier message renvoyé, et non le premier : un écran qui a un trou (un tour illisible, une
 * interface dessinée que le client ne renvoie pas) garde ce trou en base.
 */
export function regenerateCut(
  base: unknown[],
  sent: SentMessages,
): number | undefined {
  if (!sent.mayCut || sent.ids.length === 0) return undefined;
  const at = new Map<string, number>();
  base.forEach((message, index) => {
    const id = messageId(message);
    if (id !== undefined) at.set(id, index);
  });
  let last = -1;
  for (const id of sent.ids) {
    const index = at.get(id);
    if (index === undefined) return undefined;
    if (index > last) last = index;
  }
  return last;
}

/**
 * L'historique qu'un run écrit en base : jamais moins que la base, au début, au milieu ou en fin,
 * sauf la fin qu'un « Régénérer » remplace (`regenerateCut`). Les messages de la base que
 * l'instantané n'a pas restent à leur place ; les nouveaux suivent (`keepHistory`). Sans
 * `sent` (run inconnu), rien n'est coupé.
 */
export function writtenHistory(
  base: unknown[],
  next: unknown[],
  sent?: SentMessages,
): unknown[] {
  const cut = sent ? regenerateCut(base, sent) : undefined;
  return keepHistory(cut === undefined ? base : base.slice(0, cut + 1), next);
}

/**
 * Escouade (#2151) : les messages à écrire quand le tour suivant court déjà. Sa demande, que la base a
 * et que l'instantané n'a pas, reste à la fin : la réponse en retard se range avant elle.
 */
export function historyBeforeRunningTurn(
  base: unknown[],
  next: unknown[],
): unknown[] {
  const known = new Set(next.map(messageId));
  known.delete(undefined);
  const end =
    base.findLastIndex((message) => known.has(messageId(message))) + 1;
  if (end === 0) return keepHistory(base, next);
  return [...keepHistory(base.slice(0, end), next), ...base.slice(end)];
}

/**
 * Escouade (#599) : vrai quand un « Régénérer » couperait une étape déjà faite, un appel d'outil ou
 * son résultat, après le dernier message renvoyé (`regenerateCut`). Le collègue IA repartirait sans
 * elle, et la referait : `run()` refuse un tel run.
 */
export function cutsActions(base: unknown[], sent: SentMessages): boolean {
  const cut = regenerateCut(base, sent);
  if (cut === undefined) return false;
  return base
    .slice(cut + 1)
    .some(
      (message) =>
        madeCalls(message).length > 0 || answeredCall(message) !== undefined,
    );
}

/**
 * Escouade (#599) : tout ce qu'envoie un « Régénérer » refusé, son refus et son code. L'app le lit
 * au catalogue (`shared/person-messages.ts`) dans la langue de l'interface, et ne propose pas de
 * relance.
 */
function redoRefused() {
  const { error, code } = personError("conversation.retry_would_redo");
  return of<BaseEvent>({
    type: EventType.RUN_ERROR,
    message: error,
    code,
  } as BaseEvent);
}

/** Les routes du runtime qui servent une conversation, et où elles disent laquelle. */
type RuntimeRoute = { method: string; threadId?: string };

/** Ce que la relecture d'une conversation a donné (`ensureLoaded`). */
export type Loaded = "loaded" | "absent" | "failed";

/**
 * Les routes qui ne servent pas une conversation dont la relecture a échoué (#242). Répondre avec
 * ce que la mémoire a, c'est répondre « vide » : l'app le lit comme une conversation chargée, et le
 * run suivant partirait d'un écran vide. Les autres routes (`threads/events`, `threads/state`,
 * `agent/stop`) répondent comme avant : elles n'alimentent pas l'écran d'où part le run suivant.
 */
const NEEDS_HISTORY = new Set([
  "threads/messages",
  "agent/connect",
  "agent/run",
]);

/**
 * Ce que lit la personne dont le message part pendant la panne : l'app montre sous le tour la phrase
 * `error` d'un run refusé, telle quelle (`serverRefusal` de `app/src/lib/copilot/stopped-turn.ts`),
 * et remet le message dans la zone de saisie.
 */
export const UNREAD_THREAD =
  "La conversation n'a pas pu être relue en base : votre message n'a pas été envoyé. Réessayez dans un instant.";

/**
 * La réponse 503 d'une route qui sert une conversation que la base n'a pas pu relire, ou
 * `undefined` si cette route répond quand même. Même forme que les erreurs du runtime, plus un
 * `code` stable pour les clients.
 */
export function unreadThreadResponse(
  route: RuntimeRoute,
): Response | undefined {
  if (!NEEDS_HISTORY.has(route.method)) return undefined;
  return new Response(
    JSON.stringify({ error: UNREAD_THREAD, code: "thread_unavailable" }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * La conversation qu'une requête au runtime va servir : celle de la route (`threads/messages`,
 * `threads/events`, `threads/state`, `agent/stop`), ou celle du corps pour un run et une reprise du
 * flux (`agent/run`, `agent/connect`). `undefined` pour toute autre route, ou un corps illisible,
 * que le runtime refusera lui-même.
 */
export async function runtimeThreadId(
  request: Request,
  route: RuntimeRoute,
): Promise<string | undefined> {
  if (typeof route.threadId === "string" && route.threadId !== "")
    return route.threadId;
  if (route.method !== "agent/run" && route.method !== "agent/connect")
    return undefined;
  try {
    const body: unknown = await request.clone().json();
    const threadId =
      typeof body === "object" && body !== null
        ? (body as { threadId?: unknown }).threadId
        : undefined;
    return typeof threadId === "string" && threadId !== ""
      ? threadId
      : undefined;
  } catch {
    return undefined;
  }
}

/** Ce que le démarrage a lu en base : des lignes de `local_threads` et de `local_thread_runs`. */
export type Hydration = { threads: number; runs: number };

/** Escouade (#2151) : tout l'arrêt. Docker tue le serveur 10 secondes après l'avoir prévenu. */
const ARRET_MS = 8_000;

export type PostgresAgentRunnerOptions = {
  database: Database;
  /** Comment traiter un run sur un thread déjà en cours. Défaut du runtime : refuser. */
  onConcurrentRun?: "throw" | "supersede";
  /** Bornes du store en mémoire ; mêmes champs que celles du runtime. */
  maxThreads?: number;
  maxRunsPerThread?: number;
  maxBytes?: number;
  /** Où signaler une écriture qui a échoué. La conversation continue en mémoire. */
  onWriteError?: (error: unknown, threadId: string) => void;
  /**
   * Où signaler une relecture en base qui a échoué. La conversation n'est pas servie au navigateur
   * tant que la base ne répond pas (503, `unreadThreadResponse`) ; les tours du serveur continuent
   * avec ce que la mémoire a, et leur écriture ne raccourcit pas la base (`keepHistory`).
   */
  onReadError?: (error: unknown, threadId: string) => void;
  /** Le registre des verrous ; un nouveau par défaut. */
  locks?: ThreadLocks;
  /**
   * Escouade (#2012) : dire, avant de relire les conversations, les tours que l'arrêt précédent a
   * coupés. Seulement pour le serveur, qui tient alors le verrou de sa base (`verrou-instance.ts`) :
   * sinon, le tour en cours d'un autre passerait pour coupé.
   */
  direLesToursCoupes?: boolean;
};

export class PostgresAgentRunner extends InMemoryAgentRunner {
  /**
   * Les verrous des tours lancés par le serveur (voir `local-thread-platform.ts`). Un run dont le
   * thread est verrouillé par un autre run est refusé comme un thread déjà en cours.
   */
  readonly locks: ThreadLocks;
  readonly #database: Database;
  readonly #onWriteError: (error: unknown, threadId: string) => void;
  readonly #onReadError: (error: unknown, threadId: string) => void;
  /** Une file d'écriture par thread : deux runs d'un même thread s'écrivent dans l'ordre. */
  readonly #queues = new Map<string, Promise<void>>();
  /** Les relectures en cours : deux lectures d'une même conversation évincée la lisent une fois. */
  readonly #loading = new Map<string, Promise<Loaded>>();
  /**
   * Les threads retirés pour être supprimés en base (`forgetThreads`, `clearThreads`). Une relecture
   * en vol, ou lancée avant que la suppression ne soit validée, ne les remet jamais en mémoire.
   * Les identifiants ne sont jamais réutilisés : l'ensemble ne fait que grandir, d'un identifiant par
   * fil supprimé, jusqu'au redémarrage.
   */
  readonly #purged = new Set<string>();
  /**
   * Les threads en mémoire dont l'historique est celui de la base : relus par ce runner, ou nés
   * en mémoire sans rien en base. Un thread absent de cet ensemble et dont la base tient déjà un
   * historique est parti d'une mémoire vide : son écriture ne raccourcit jamais la base
   * (`keepHistory`). Un thread de cet ensemble non plus : l'instantané est la liste que le
   * navigateur envoie, pas la mémoire, et un message de la base qu'il n'a pas reste en base, sauf la
   * fin qu'un « Régénérer » remplace (`writtenHistory`, #242, #259).
   */
  readonly #fromBase = new WeakSet<EventStore>();
  /**
   * Ce que chaque run a reçu (`SentMessages`), par l'agent du run, avec son identifiant : le store
   * tient cet agent jusqu'après `appendRun`, où l'écriture le relit. Une `WeakMap` : rien ne reste
   * d'un run que le store n'écrit pas.
   */
  readonly #sent = new WeakMap<
    object,
    SentMessages & { runId: string; marque?: boolean }
  >();
  /**
   * Escouade (#1928) : les runs dont l'écriture a échoué, dans leur ordre. La prochaine écriture de
   * la conversation les écrit aussi : ses messages sont dans l'instantané, pas leurs événements, que
   * la relecture rejoue. Une `WeakMap` : une conversation retirée de la mémoire les emporte.
   */
  readonly #missed = new WeakMap<EventStore, HistoricRun[]>();
  /** Escouade (#2151) : les conversations à réécrire quand la base répondra de nouveau. */
  readonly #retards: ToursEnRetard;
  /** Appelé quand une conversation cesse d'être enregistrée, ou l'est de nouveau. */
  surRetard: ((threadId: string) => void) | undefined;
  /** Escouade (#2151) : vrai quand le serveur s'arrête, et interrompt lui-même les tours de la file. */
  arretEnCours: (() => boolean) | undefined;
  /**
   * Escouade (#2151) : les conversations dont l'arrêt du serveur a interrompu le tour. Ce tour ne
   * s'écrit pas : sa marque reste, et le démarrage suivant dit la coupure et garde les messages lus
   * (`direLesToursCoupes`). Écrit comme fini, il effacerait la marque, et un message lu repartirait.
   */
  readonly #coupes = new WeakSet<EventStore>();
  readonly #persist: Persist;
  readonly #uninstallLoader: () => void;

  constructor(options: PostgresAgentRunnerOptions) {
    super({
      ...(options.onConcurrentRun
        ? { onConcurrentRun: options.onConcurrentRun }
        : {}),
      ...(options.maxThreads !== undefined
        ? { maxThreads: options.maxThreads }
        : {}),
      ...(options.maxRunsPerThread !== undefined
        ? { maxRunsPerThread: options.maxRunsPerThread }
        : {}),
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    });
    this.locks = options.locks ?? new ThreadLocks();
    this.#database = options.database;
    this.#onWriteError =
      options.onWriteError ??
      ((error, threadId) =>
        console.error(
          `Conversation ${threadId} : l'écriture en base a échoué ; elle reste en mémoire.`,
          error,
        ));
    this.#onReadError =
      options.onReadError ??
      ((error, threadId) =>
        console.error(
          `Conversation ${threadId} : la relecture en base a échoué ; elle n'est pas servie au navigateur tant que la base ne répond pas.`,
          error,
        ));
    hookStore(ɵGLOBAL_STORE);
    this.#retards = new ToursEnRetard({
      enFile: (threadId, ecrire) => this.#chain(threadId, ecrire),
      surChangement: (threadId) => this.surRetard?.(threadId),
    });
    this.#persist = (thread, run) => this.#enqueue(thread, run);
    persisters.add(this.#persist);
    this.#uninstallLoader = installThreadLoader((threadId) =>
      this.ensureLoaded(threadId),
    );
  }

  /** Construit le runner et relit les conversations déjà en base. */
  static async create(
    options: PostgresAgentRunnerOptions,
  ): Promise<PostgresAgentRunner> {
    const runner = new PostgresAgentRunner(options);
    if (options.direLesToursCoupes)
      await direLesToursCoupes(options.database, runner.#onWriteError);
    await runner.hydrate();
    return runner;
  }

  /**
   * Remet en mémoire les conversations les plus récentes, au plus `maxThreads`, chacune avec ses
   * `maxRunsPerThread` derniers runs : ce que les bornes du store admettent, ou rien si elles
   * n'admettent rien. Les autres restent en base et sont relues à la demande (`ensureLoaded`). Les
   * runs sont rejoués par l'`appendRun` d'origine, qui applique les bornes du store et ne réécrit
   * rien. Rend le nombre de lignes lues.
   */
  async hydrate(): Promise<Hydration> {
    const { maxThreads } = ɵGLOBAL_STORE.ɵlimits;
    if (maxThreads === 0) return { threads: 0, runs: 0 };
    const recent = this.#database
      .select()
      .from(localThreads)
      .orderBy(desc(localThreads.updatedAt));
    const threads = (
      Number.isFinite(maxThreads)
        ? await recent.limit(maxThreads)
        : await recent
    ).reverse();
    if (threads.length === 0) return { threads: 0, runs: 0 };
    const runs = await this.#lastRuns(threads.map((thread) => thread.id));
    const byThread = new Map<string, RunRow[]>();
    for (const run of runs) {
      const list = byThread.get(run.threadId) ?? [];
      list.push(run);
      byThread.set(run.threadId, list);
    }
    for (const thread of threads) {
      this.#replay(thread, byThread.get(thread.id) ?? []);
    }
    return { threads: threads.length, runs: runs.length };
  }

  /**
   * Met la conversation en mémoire si la mémoire ne la tient pas et que la base la tient : sa ligne
   * de `local_threads` par sa clé, ses `maxRunsPerThread` derniers runs par
   * `local_thread_runs_thread_created_idx`. Son propriétaire est celui de la base, pas un souvenir
   * du store, qui oublie au bout de 24 heures (`ɵOWNER_RETENTION_DEFAULTS`).
   *
   * Rend `"loaded"` si la conversation est en mémoire au retour, `"absent"` si la base ne la tient
   * pas (ou plus), `"failed"` si la lecture a échoué. Ne lève jamais : une lecture qui échoue est
   * signalée (`onReadError`), et c'est à l'appelant de ne pas servir la mémoire comme si elle
   * tenait la conversation (`unreadThreadResponse`, #242).
   */
  ensureLoaded(threadId: string): Promise<Loaded> {
    if (ɵGLOBAL_STORE.peek(threadId)) return Promise.resolve("loaded");
    const pending = this.#loading.get(threadId);
    if (pending) return pending;
    const load = this.#load(threadId)
      .then((loaded): Loaded => (loaded ? "loaded" : "absent"))
      .catch((error): Loaded => {
        this.#onReadError(error, threadId);
        return "failed";
      })
      .finally(() => {
        if (this.#loading.get(threadId) === load)
          this.#loading.delete(threadId);
      });
    this.#loading.set(threadId, load);
    return load;
  }

  async #load(threadId: string): Promise<boolean> {
    if (this.#purged.has(threadId)) return false;
    // Un run évincé dont l'écriture est encore en file : la base l'aura avant qu'on la lise.
    await this.#queues.get(threadId);
    // Escouade (#2151) : son dernier tour n'a pas pu s'écrire. D'abord lui ; sinon la conversation se
    // lirait sans sa fin, et le tour suivant s'écrirait avant elle.
    if (this.#retards.enRetard(threadId)) {
      await this.#chain(threadId, () => this.#retards.dAbord(threadId, {}));
      if (this.#retards.enRetard(threadId))
        throw new Error(
          `La conversation ${threadId} a un tour que la base n'a pas encore pu enregistrer.`,
        );
    }
    const [thread] = await this.#database
      .select()
      .from(localThreads)
      .where(eq(localThreads.id, threadId))
      .limit(1);
    if (!thread) return false;
    const { maxRunsPerThread } = ɵGLOBAL_STORE.ɵlimits;
    const query = this.#database
      .select()
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId))
      .orderBy(desc(localThreadRuns.createdAt));
    const runs = (
      maxRunsPerThread > 0 && Number.isFinite(maxRunsPerThread)
        ? await query.limit(maxRunsPerThread)
        : await query
    ).reverse();
    // Supprimée pendant la lecture : elle ne revient pas.
    if (this.#purged.has(threadId)) return false;
    // Un run a pu créer la conversation en mémoire pendant la lecture : on ne l'écrase pas.
    if (ɵGLOBAL_STORE.peek(threadId)) return true;
    return this.#replay(thread, runs);
  }

  /** Les derniers runs de ces conversations, au plus `maxRunsPerThread` chacune, du plus ancien. */
  async #lastRuns(threadIds: string[]): Promise<RunRow[]> {
    const { maxRunsPerThread } = ɵGLOBAL_STORE.ɵlimits;
    if (!(maxRunsPerThread > 0 && Number.isFinite(maxRunsPerThread))) {
      return this.#database
        .select()
        .from(localThreadRuns)
        .where(inArray(localThreadRuns.threadId, threadIds))
        .orderBy(asc(localThreadRuns.createdAt));
    }
    // Pour chaque conversation, ses derniers runs par `local_thread_runs_thread_created_idx`.
    const last = this.#database
      .select()
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, localThreads.id))
      .orderBy(desc(localThreadRuns.createdAt))
      .limit(maxRunsPerThread)
      .as("last");
    return this.#database
      .select({
        threadId: last.threadId,
        runId: last.runId,
        agentId: last.agentId,
        parentRunId: last.parentRunId,
        events: last.events,
        createdAt: last.createdAt,
      })
      .from(localThreads)
      .innerJoinLateral(last, sql`true`)
      .where(inArray(localThreads.id, threadIds))
      .orderBy(asc(last.createdAt));
  }

  /** Rejoue en mémoire une conversation lue en base. Vrai si elle y est au retour. */
  #replay(thread: ThreadRow, runs: RunRow[]): boolean {
    const append = originalAppendRun;
    if (!append) throw new Error("Le store du runtime n'est pas accroché.");
    if (runs.length === 0) return false;
    const store = ɵGLOBAL_STORE.getOrCreate(thread.id, thread.ownerId);
    if (store.historicRuns.length > 0 || store.isRunning) return true;
    runs.forEach((run, index) => {
      const last = index === runs.length - 1;
      append(thread.id, store, {
        threadId: thread.id,
        runId: run.runId,
        agentId: run.agentId,
        parentRunId: run.parentRunId,
        events: run.events as HistoricRun["events"],
        messages: last ? (thread.messages as HistoricRun["messages"]) : [],
        createdAt: run.createdAt.getTime(),
      });
    });
    this.#fromBase.add(store);
    return ɵGLOBAL_STORE.peek(thread.id) === store;
  }

  override run(request: Parameters<InMemoryAgentRunner["run"]>[0]) {
    if (this.locks.blocks(request.threadId, request.input.runId)) {
      throw new ThreadAlreadyRunningError();
    }
    const sent = {
      runId: request.input.runId,
      ids: (request.input.messages ?? []).flatMap((message) => {
        const id = messageId(message);
        return id === undefined ? [] : [id];
      }),
      mayCut:
        !isServerRun(request) &&
        (request.input as { resume?: unknown }).resume === undefined,
    };
    if (this.#wouldRedo(request, sent)) return redoRefused();
    const agent: unknown = request.agent;
    if (typeof agent === "object" && agent !== null) {
      this.#sent.set(agent, sent);
    }
    // Une reprise serveur utilise sa continuation contrôlée. Un onglet
    // ancien peut en revanche remettre une copie antérieure à la protection.
    if (isServerRun(request)) {
      const tour = super.run(request);
      quandLeTourCommence(tour, () => this.#garderLaDemande(request, sent));
      return tour;
    }
    const scope =
      request.ownerId === undefined ? undefined : { ownerId: request.ownerId };
    const filtre = historiqueGrist(
      request.input.resume?.length
        ? super.getThreadMessages(request.threadId, scope)
        : request.input.messages,
    );
    const state = filtre.instantane(request.input.state);
    const messages = filtre.messages(request.input.messages);
    const resume = request.input.resume?.length
      ? filtre.reprisesNavigateur(
          request.input.resume,
          super.getThreadEvents(request.threadId, scope),
        )
      : request.input.resume;
    if (messages !== request.input.messages)
      request.agent.setMessages(messages);
    if (state !== request.input.state) request.agent.setState(state);
    if (
      messages !== request.input.messages ||
      state !== request.input.state ||
      resume !== request.input.resume
    )
      request = {
        ...request,
        input: { ...request.input, messages, state, resume },
      };
    const tour = super.run(request);
    quandLeTourCommence(tour, () => this.#garderLaDemande(request, sent));
    return tour.pipe(map(filtre.evenementDuTour));
  }

  /**
   * Escouade (#2012) : LA DEMANDE EST ENREGISTRÉE DÈS QUE LE TOUR COMMENCE, avec la marque du tour
   * (`tour-commence.ts`). La fin du tour réécrit la conversation et efface la marque.
   *
   * Un tour du navigateur, ou un tour du serveur qui porte un message de la file (#2050). Les autres
   * tours du serveur ont leur propre trace, qui les reprend ou les dit coupés : une tâche programmée,
   * une validation, un groupe, un relais.
   */
  #garderLaDemande(
    request: Parameters<InMemoryAgentRunner["run"]>[0],
    sent: SentMessages & { marque?: boolean },
  ) {
    const { threadId } = request;
    const thread = ɵGLOBAL_STORE.peek(threadId);
    if (!thread) return;
    const debut = new Date();
    void this.#chain(threadId, async () => {
      if (this.#purged.has(threadId)) return;
      // Escouade (#2151) : cette demande se range après les tours encore en retard.
      await this.#retards.dAbord(threadId, thread);
      const garde = await this.#database
        .transaction((tx) =>
          garderLaDemande(tx, {
            threadId,
            runId: request.input.runId,
            ownerId: thread.ownerId,
            agentId: request.agent.agentId ?? "default",
            messages: request.input.messages ?? [],
            debut,
            duServeur: isServerRun(request),
          }),
        )
        // Le tour continue, et sa fin écrit tout : c'est elle qui signale une base en panne.
        .catch((error) => {
          console.warn(
            `Conversation ${threadId} : la demande n'a pas pu être enregistrée au début du tour ; elle le sera à sa fin.`,
            reasonWithoutStatement(error),
          );
          return undefined;
        });
      // La base a maintenant ce message : à la fin, le tour ne doit pas passer pour un « Régénérer »,
      // qui ne renvoie que des messages connus.
      if (garde?.ajoutes) sent.mayCut = false;
      if (garde) sent.marque = true;
      // Née de ce tour, la conversation en base est bien celle de la mémoire.
      if (garde?.nouvelle) this.#fromBase.add(thread);
    });
  }

  /**
   * Escouade (#599) : vrai quand ce run est un « Réessayer » ou un « Régénérer » qui effacerait des
   * étapes déjà faites (`cutsActions`). Le run est alors refusé avant de partir : rien n'est coupé,
   * en mémoire ni en base, et le collègue IA ne refait rien.
   *
   * LU DANS LA MÉMOIRE, PAS EN BASE. Le run précédent y est dès sa fin (`appendRun`, synchrone),
   * alors que son écriture en base attend son tour (`#enqueue`). La lecture est synchrone, comme le
   * contrôle `isRunning` du runtime qui suit : aucun run ne peut finir entre les deux. C'est ce qui
   * ferme la fenêtre que la relecture de l'app laisse ouverte (#527) : un run qui finit entre cette
   * relecture et l'arrivée de la relance.
   *
   * LES REFUS DU RUNTIME D'ABORD. Une conversation d'une autre personne, ou un run en cours : le
   * runtime refuse lui-même (`super.run`), et ce refus ne dit rien de ce que la conversation contient.
   * Avec `onConcurrentRun: "supersede"`, un run en cours serait remplacé sans que cette garde lise
   * ses étapes ; ce déploiement ne le règle pas (`index.ts`).
   */
  #wouldRedo(
    request: Parameters<InMemoryAgentRunner["run"]>[0],
    sent: SentMessages,
  ): boolean {
    const owner = ɵresolveThreadOwner(request.ownerId);
    if (!ɵGLOBAL_STORE.canClaim(request.threadId, owner)) return false;
    const store = ɵGLOBAL_STORE.peek(request.threadId);
    if (!store || store.isRunning || store.stopRequested) return false;
    return cutsActions(store.messagesSnapshot, sent);
  }

  /**
   * Un arrêt demandé au runner, signalé aux observateurs du run (`observeDetachedRun`) juste avant
   * que l'agent ne soit interrompu.
   *
   * Le runner d'Intelligence détachait l'agent quand on lui demandait d'arrêter un run, et le
   * serveur lisait ce détachement comme le Stop de quelqu'un. Celui du runtime interrompt l'agent
   * (`abortRun`) sans le détacher : sans ce signal, le Stop d'une personne se lirait comme un run
   * fini sans issue. Le signal part de l'`abortRun` que `stop` appelle, donc seulement pour un arrêt
   * que le runner accepte ; un run remplacé par un autre (`onConcurrentRun: "supersede"`) est
   * interrompu par `run`, et ne le déclenche pas.
   *
   * Tout arrêt accepté est signalé : le Stop d'une personne par la route d'arrêt du runtime, mais
   * aussi l'arrêt qu'un tour du serveur demande lui-même (pause, délai, verrou perdu). Les
   * observateurs trient : celui d'un tour sait quels arrêts sont les siens, et celui des runs du
   * navigateur ne suit pas les tours du serveur (`isServerRun`, `local-thread-platform.ts`).
   *
   * Suppose que `InMemoryAgentRunner.stop` appelle `abortRun` de façon synchrone (`in-memory.mjs`
   * de `@copilotkit/runtime`, version figée dans `server/package.json`) : l'`abortRun` provisoire
   * est rendu avant que tout autre code ne tourne. `product-telemetry-stop-outcome.test.ts` verrait
   * un changement (le Stop d'une personne, sur le navigateur et sur un tour sans navigateur).
   */
  override stop(request: Parameters<InMemoryAgentRunner["stop"]>[0]) {
    const store = ɵGLOBAL_STORE.peek(request.threadId);
    if (store?.isRunning && this.arretEnCours?.()) this.#coupes.add(store);
    const agent = (store as { agent?: unknown } | undefined)?.agent as
      | { abortRun: () => void }
      | null
      | undefined;
    if (!agent || typeof agent.abortRun !== "function")
      return super.stop(request);
    const own = Object.hasOwn(agent, "abortRun");
    const abortRun = agent.abortRun;
    agent.abortRun = () => {
      try {
        signalRunnerStop(agent);
      } catch (error) {
        // Un observateur qui lève ne doit pas faire perdre l'arrêt : `super.stop` lirait l'erreur
        // comme un échec d'`abortRun`, et le run continuerait.
        console.error(
          `Conversation ${request.threadId} : un observateur de l'arrêt a échoué ; le run est arrêté quand même.`,
          error,
        );
      }
      abortRun.call(agent);
    };
    try {
      return super.stop(request);
    } finally {
      if (own) agent.abortRun = abortRun;
      else delete (agent as { abortRun?: unknown }).abortRun;
    }
  }

  /** Efface aussi en base les threads que le runtime vient d'effacer pour ce propriétaire. */
  override clearThreads(
    scope?: Parameters<InMemoryAgentRunner["clearThreads"]>[0],
  ): void {
    const before = new Set(this.listThreads(scope).map((thread) => thread.id));
    super.clearThreads(scope);
    const kept = new Set(this.listThreads(scope).map((thread) => thread.id));
    const removed = [...before].filter((id) => !kept.has(id));
    if (removed.length === 0) return;
    for (const id of removed) {
      this.#purged.add(id);
      this.#retards.oublier(id);
      this.#chain(id, () =>
        this.#database
          .delete(localThreads)
          .where(eq(localThreads.id, id))
          .then(() => undefined),
      );
    }
  }

  /**
   * Un thread tel que la mémoire le tient, ou `undefined` s'il n'y est pas : son propriétaire, ses
   * messages (le dernier instantané, et ceux du run en cours) et les événements du run en cours.
   * Plus frais que la base : un appel lancé par un run qui n'a pas fini n'est encore que là.
   */
  peekThread(
    threadId: string,
  ):
    | { ownerId: string; messages: unknown[]; currentEvents: unknown[] }
    | undefined {
    const store = ɵGLOBAL_STORE.peek(threadId);
    if (!store) return undefined;
    const live = store.isRunning ? (store.agent?.messages ?? []) : [];
    return {
      ownerId: store.ownerId,
      messages: [...store.messagesSnapshot, ...live],
      currentEvents: [...(store.currentEvents ?? [])],
    };
  }

  /**
   * Escouade (#1845) : si ce run précis tourne encore, qu'il vienne du navigateur ou du serveur, ou
   * tient encore le verrou de sa conversation. Local au processus, comme le verrou.
   */
  runEnCours(run: { threadId: string; runId: string }): boolean {
    const store = ɵGLOBAL_STORE.peek(run.threadId);
    return (
      (store?.isRunning === true && store.currentRunId === run.runId) ||
      this.locks.heldBy(run.threadId, run.runId)
    );
  }

  /**
   * Retire des threads de la mémoire et attend les écritures déjà en file pour eux. L'appelant les
   * supprime ensuite en base (`channels/subthreads.ts`) : rien ne les y réécrira.
   *
   * Le store ne propose que `clear` par propriétaire ; on passe par sa méthode `removeThread`,
   * privée en TypeScript, qui garde la trace du propriétaire : l'identifiant ne peut pas être
   * repris par une autre personne. Un run encore en cours sur un thread retiré n'est plus accepté
   * par le store (`appendRun`), donc jamais écrit en base.
   */
  async forgetThreads(threadIds: readonly string[]): Promise<void> {
    const unique = [...new Set(threadIds)];
    for (const threadId of unique) {
      this.#purged.add(threadId);
      this.#retards.oublier(threadId);
      const thread = ɵGLOBAL_STORE.peek(threadId);
      if (thread) this.#remove(threadId, thread);
    }
    await Promise.all(unique.map((threadId) => this.#queues.get(threadId)));
  }

  /** Écrit un avis sans lancer de tour, même si le tour arrêté finit d'écrire plus tard. */
  async recordDeadlineLine(input: DeadlineLine): Promise<void> {
    const { ownerUserId, threadId, id } = input;
    const text = pourPostgres(input.text);
    const loaded = await this.ensureLoaded(threadId);
    if (loaded === "failed") throw new Error(UNREAD_THREAD);
    if (
      loaded === "absent" ||
      ɵGLOBAL_STORE.peek(threadId)?.ownerId !== ownerUserId
    )
      throw new ThreadNotFoundError(threadId);
    await this.#chain(threadId, async () => {
      const message = { id, role: "assistant" as const, content: text };
      // Escouade (#1928) : les tours pas encore écrits, que seule la mémoire a, s'écrivent avant
      // l'avis : il garde sa place après eux, et la mémoire peut être relue sans rien perdre.
      const behind = ɵGLOBAL_STORE.peek(threadId);
      const missed = behind ? this.#missedOf(behind) : [];
      let abandoned: AbandonedRun[] = [];
      const saved = await this.#database.transaction(async (tx) => {
        if (behind) abandoned = await this.#writeMissed(tx, behind, missed);
        const [row] = await tx
          .select({ messages: localThreads.messages })
          .from(localThreads)
          .where(
            and(
              eq(localThreads.id, threadId),
              eq(localThreads.ownerId, ownerUserId),
            ),
          )
          .for("update");
        if (!row || this.#purged.has(threadId))
          throw new ThreadNotFoundError(threadId);
        const existing = row.messages.find((item) => messageId(item) === id);
        if (existing && missed.length === 0) {
          // Une deuxième remise du même avis garde le texte de la première.
          return existing as DeadlineMessage;
        }
        const history =
          behind && missed.length > 0
            ? keepHistory(row.messages, pourPostgres(behind.messagesSnapshot))
            : row.messages;
        const messages = existing ? history : [...history, message];
        await tx
          .update(localThreads)
          .set({ messages, updatedAt: new Date() })
          .where(eq(localThreads.id, threadId));
        return (existing as DeadlineMessage | undefined) ?? message;
      });
      if (behind) this.#caughtUp(behind, abandoned);
      const store = ɵGLOBAL_STORE.peek(threadId);
      if (!store || this.#purged.has(threadId)) return;
      if (store.ownerId !== ownerUserId)
        throw new ThreadNotFoundError(threadId);
      if (store.messagesSnapshot.some((item) => item.id === id)) return;
      if (!store.isRunning && !store.stopRequested) {
        this.#evict(threadId, store);
        return;
      }
      // Ce fil actif ne peut pas être évincé. Son prochain appendRun intégrera les avis
      // à l'instantané, avec le décompte d'octets habituel. D'ici là, la lecture les joint.
      const pending =
        noticesDuringRun.get(store) ?? new Map<string, DeadlineMessage>();
      pending.set(id, saved);
      noticesDuringRun.set(store, pending);
    });
    await this.ensureLoaded(threadId);
  }

  override getThreadMessages(
    ...args: Parameters<InMemoryAgentRunner["getThreadMessages"]>
  ) {
    const messages = super.getThreadMessages(...args);
    const store = ɵGLOBAL_STORE.peek(args[0]);
    const pending =
      store?.ownerId === ɵresolveThreadOwner(args[1]?.ownerId)
        ? noticesDuringRun.get(store)
        : undefined;
    return historiqueGrist().messages(
      pending ? withNotices(messages, pending) : messages,
    );
  }

  override getThreadEvents(
    ...args: Parameters<InMemoryAgentRunner["getThreadEvents"]>
  ) {
    const filtre = historiqueGrist(super.getThreadMessages(...args));
    return super.getThreadEvents(...args).map(filtre.evenement);
  }

  override connect(request: Parameters<InMemoryAgentRunner["connect"]>[0]) {
    const filtre = historiqueGrist(
      super.getThreadMessages(
        request.threadId,
        request.ownerId === undefined
          ? undefined
          : { ownerId: request.ownerId },
      ),
    );
    return super.connect(request).pipe(map(filtre.evenement));
  }

  /** Attend que toutes les écritures en cours soient faites. Pour les tests et l'arrêt propre. */
  async flush(): Promise<void> {
    while (this.#queues.size > 0) {
      await Promise.all([...this.#queues.values()]);
    }
  }

  /** Escouade (#2151) : vrai quand le dernier tour de cette conversation n'est pas en base. */
  enRetard(threadId: string): boolean {
    return this.#retards.enRetard(threadId);
  }

  /** Escouade (#2151) : refait tout de suite les écritures ratées, sans attendre leur intervalle. */
  retenterLesRetards(): Promise<void> {
    return this.#retards.retenter();
  }

  /**
   * Escouade (#2151) : l'arrêt du serveur. Les écritures en file, puis un dernier essai de celles que
   * la base avait refusées. Borné en tout : un essai en route sur une base muette est dans la file.
   */
  async viderAvantArret(ms: number = ARRET_MS): Promise<void> {
    let minuteur: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.flush().then(() => this.#retards.avantArret()),
      new Promise<void>((resolve) => {
        minuteur = setTimeout(resolve, ms);
      }),
    ]);
    clearTimeout(minuteur);
  }

  /** Détache ce runner de l'accroche du store. */
  dispose() {
    this.#retards.arreter();
    persisters.delete(this.#persist);
    this.#uninstallLoader();
  }

  #enqueue(thread: EventStore, run: HistoricRun) {
    const threadId = thread.threadId;
    // Lu tout de suite : le store retire l'agent du thread juste après `appendRun`.
    const agent: unknown = (thread as { agent?: unknown }).agent;
    const captured =
      typeof agent === "object" && agent !== null
        ? this.#sent.get(agent)
        : undefined;
    const received = captured?.runId === run.runId ? captured : undefined;
    const createdAt = new Date(thread.createdAt ?? run.createdAt);
    const now = new Date();
    const snapshot = [...thread.messagesSnapshot];
    const ownerId = thread.ownerId;
    let dejaRatee = false;
    const coupe = this.#coupes.has(thread);
    const ecrire = async (): Promise<void> => {
      if (this.#purged.has(threadId)) return;
      await this.#retards.dAbord(threadId, thread);
      // Sans marque, la base n'a rien de ce tour : il s'écrit, même interrompu.
      if (coupe && received?.marque) return;
      const fromBase = this.#fromBase.has(thread);
      const missed = this.#missedOf(thread);
      /** Escouade (#2151) : une écriture refaite tient son propre run pour manqué, comme les autres. */
      const refaite = missed.includes(run);
      /** Un autre tour court déjà, sa demande et sa marque en base : cette écriture n'y touche pas. */
      const pendantUnTour =
        dejaRatee &&
        (ɵGLOBAL_STORE.peek(threadId)?.isRunning === true ||
          this.#coupes.has(thread));
      let abandoned: AbandonedRun[] = [];
      let partial = false;
      let ownedBy: string | undefined;
      await this.#database
        .transaction(async (tx) => {
          /*
           * Escouade (#1928) : la mémoire garde le texte reçu, la base son U+FFFD. Nettoyé avant la
           * comparaison avec la base, identifiants compris : un message y reste le même message.
           */
          const messages: unknown[] = pourPostgres(snapshot);
          const sent = received && {
            ...received,
            ids: pourPostgres(received.ids),
          };
          const row = runRow(threadId, run);
          let written: unknown[] = messages;
          /*
           * La ligne de la base, verrouillée jusqu'à l'écriture, même pour une mémoire relue en
           * base : l'instantané est la liste que le navigateur a envoyée avec le run (`handle-run`
           * du runtime), pas la mémoire. Un écran resté vide (relecture échouée, ou plus lente que
           * le délai de l'app) l'envoie vide, et cette mémoire a déjà été remplacée par le run.
           */
          const [existing] = await tx
            .select({
              ownerId: localThreads.ownerId,
              messages: localThreads.messages,
            })
            .from(localThreads)
            .where(eq(localThreads.id, threadId))
            .for("update");
          if (!fromBase && existing && existing.ownerId !== ownerId) {
            ownedBy = existing.ownerId;
            throw new Error(
              `La conversation ${threadId} appartient en base à une autre personne : ce run n'est pas écrit.`,
            );
          }
          // Escouade (#2012) : le tour est fini. Avant d'écrire, pour que sa date suive les autres tours.
          await effacerLesMarques(
            tx,
            threadId,
            pendantUnTour
              ? [...missed, run].map(({ runId }) => runId)
              : undefined,
          );
          /*
           * Une mémoire relue : rien de la base ne se perd, sauf la fin qu'un « Régénérer »
           * remplace (#259). Une mémoire non relue ne coupe jamais, et se relit ensuite : ses runs
           * en mémoire ne sont que les siens.
           */
          if (existing && existing.messages.length > 0) {
            // Écrite pendant un autre tour, elle prendrait sa demande pour une fin à remplacer.
            written = pendantUnTour
              ? historyBeforeRunningTurn(existing.messages, messages)
              : writtenHistory(
                  existing.messages,
                  messages,
                  fromBase ? sent : undefined,
                );
            partial = !fromBase || written !== messages;
          }
          abandoned = await this.#writeMissed(tx, thread, missed);
          await tx
            .insert(localThreads)
            .values({
              id: threadId,
              ownerId,
              agentId: run.agentId,
              messages: written,
              createdAt,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: localThreads.id,
              set: { agentId: run.agentId, messages: written, updatedAt: now },
            });
          /*
           * Escouade (#774) : L'ORDRE D'ARRIVÉE, PAS SEULEMENT L'HEURE. L'heure d'un run vient de
           * l'horloge du serveur, à la milliseconde : deux runs courts d'une conversation peuvent
           * porter la même, et Postgres les rendait alors dans un ordre quelconque. Chaque run est
           * donc daté après le dernier déjà écrit, d'une microseconde s'il le faut (la précision de
           * la colonne). La ligne de la conversation, verrouillée plus haut dans la transaction,
           * fait passer les écritures une par une, même entre deux serveurs.
           */
          if (!refaite)
            await tx
              .insert(localThreadRuns)
              .values({
                ...row,
                createdAt: sql`greatest(${row.createdAt.toISOString()}::timestamptz, (select max("created_at") + interval '1 microsecond' from "local_thread_runs" where "thread_id" = ${threadId}))`,
              })
              .onConflictDoNothing();
        })
        .catch((error) => {
          /*
           * Refusé parce que la conversation est à quelqu'un d'autre en base : le run est parti sans
           * relecture (elle a échoué), et la mémoire tient maintenant la conversation au nom de la
           * mauvaise personne. On la retire, et on y inscrit le propriétaire de la base, pour que sa
           * prochaine lecture la relise pour lui et que l'autre ne la réclame plus.
           */
          if (ownedBy !== undefined) {
            // Au premier essai, la file le dit au journal ; ensuite, l'essai tait ses échecs.
            if (dejaRatee) this.#onWriteError(error, threadId);
            this.#retards.rattrape(threadId, thread);
            this.#evict(threadId, thread, ownedBy);
          } else {
            dejaRatee = true;
            this.#missed.set(thread, refaite ? missed : [...missed, run]);
            this.#retards.noter(threadId, thread, ecrire);
          }
          throw error;
        });
      this.#caughtUp(thread, abandoned);
      if (!partial) {
        this.#fromBase.add(thread);
        return;
      }
      /*
       * Le run est parti d'une mémoire ou d'un écran qui ne tenait pas l'historique de la base : la
       * base garde tout, mais la mémoire n'a que ce run. On la retire, si rien n'y tourne, pour que
       * la prochaine lecture relise l'historique entier.
       */
      this.#evict(threadId, thread);
    };
    this.#chain(threadId, ecrire);
  }

  /**
   * Les runs de cette conversation dont l'écriture a échoué. Au plus ce que la mémoire garde encore
   * (`maxRunsPerThread`) : la relecture n'en rend pas plus.
   */
  #missedOf(thread: EventStore): HistoricRun[] {
    return (this.#missed.get(thread) ?? []).filter((past) =>
      thread.historicRuns.includes(past),
    );
  }

  /**
   * Écrit ces runs, chacun à son point de reprise : un run que la base refuse toujours n'arrête pas
   * les autres. Rend ceux qu'elle a refusés.
   */
  async #writeMissed(
    tx: Transaction,
    thread: EventStore,
    missed: HistoricRun[],
  ): Promise<AbandonedRun[]> {
    const { threadId, ownerId } = thread;
    const abandoned: AbandonedRun[] = [];
    for (const run of missed) {
      // La ligne que les runs référencent : absente si aucun tour n'a encore pu s'écrire.
      await tx
        .insert(localThreads)
        .values({
          id: threadId,
          ownerId,
          agentId: run.agentId,
          createdAt: new Date(thread.createdAt ?? run.createdAt),
          updatedAt: new Date(),
        })
        .onConflictDoNothing();
      await tx
        .transaction(async (point) => {
          const row = runRow(threadId, run);
          await point
            .insert(localThreadRuns)
            .values({
              ...row,
              /*
               * Dans leur ordre, même finis dans la même milliseconde (#774). Une marque ne compte pas
               * (#2151) : daté après celle du tour en cours, ce tour passerait pour sa suite, et une
               * coupure ne se dirait pas (`direLesToursCoupes`).
               */
              createdAt: sql`greatest(${row.createdAt.toISOString()}::timestamptz, (select max("created_at") + interval '1 microsecond' from "local_thread_runs" where "thread_id" = ${threadId} and not ${estUneMarque(sql`"run_id"`)}))`,
            })
            .onConflictDoNothing();
        })
        .catch((error) => {
          // Escouade (#2151) : un disque plein n'est pas un refus de ce tour. Il reste en retard.
          if (baseEnPanne(error)) throw error;
          abandoned.push({ runId: run.runId, error });
        });
    }
    return abandoned;
  }

  /** Les runs manqués sont écrits. Ceux que la base a refusés deux fois sont abandonnés, et dits. */
  #caughtUp(thread: EventStore, abandoned: AbandonedRun[]) {
    this.#missed.delete(thread);
    this.#retards.rattrape(thread.threadId, thread);
    for (const { runId, error } of abandoned)
      console.error(
        `Conversation ${thread.threadId} : la base a refusé deux fois le tour ${runId}. Ses messages sont enregistrés ; son déroulé (étapes, outils) est abandonné.`,
        error,
      );
  }

  /**
   * Retire de la mémoire un thread dont la mémoire ne dit pas ce que dit la base, si rien n'y
   * tourne : la prochaine lecture le relira. `owner` remplace le propriétaire dont le store garde
   * la trace par celui de la base.
   */
  #evict(threadId: string, thread: EventStore, owner?: string) {
    if (
      ɵGLOBAL_STORE.peek(threadId) !== thread ||
      thread.isRunning ||
      thread.stopRequested
    )
      return;
    this.#remove(threadId, thread);
    if (owner === undefined) return;
    const store = ɵGLOBAL_STORE as unknown as {
      rememberOwner?: (threadId: string, ownerId: string) => void;
    };
    store.rememberOwner?.call(ɵGLOBAL_STORE, threadId, owner);
  }

  /** Retire un thread du store par sa méthode privée, qui garde la trace de son propriétaire. */
  #remove(threadId: string, thread: EventStore) {
    const store = ɵGLOBAL_STORE as unknown as {
      removeThread?: (threadId: string, thread: EventStore) => void;
    };
    if (typeof store.removeThread !== "function")
      throw new Error("Le store du runtime ne sait plus retirer un thread.");
    store.removeThread.call(ɵGLOBAL_STORE, threadId, thread);
  }

  #chain(threadId: string, write: () => Promise<void>) {
    const previous = this.#queues.get(threadId) ?? Promise.resolve();
    const result = previous.then(write);
    const next = result
      .catch((error) => {
        // La boucle qui remet l'avis journalise elle-même l'abandon du fil effacé.
        if (!(error instanceof ThreadNotFoundError))
          this.#onWriteError(error, threadId);
      })
      .finally(() => {
        if (this.#queues.get(threadId) === next) this.#queues.delete(threadId);
      });
    this.#queues.set(threadId, next);
    return result;
  }
}
