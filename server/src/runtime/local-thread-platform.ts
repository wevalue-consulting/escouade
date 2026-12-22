// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { BaseEvent, Message } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { ThreadBusyError, ThreadLockLostError } from "@openbot/toolkit/lease";
import type { ThreadLock } from "@openbot/toolkit/ports";
import type { ThreadPlatform, RunnerLike } from "@openbot/toolkit/run-turn";

/**
 * Ce que le serveur demandait à CopilotKit Intelligence pour ses propres tours (relais entre Bots,
 * routines, check-ins, reprises après approbation), tenu dans le processus en mode
 * `THREAD_STORE=postgres`.
 *
 * Trois pièces :
 * - `ThreadLocks` : le verrou de conversation, UN RUN PAR THREAD. Un verrou détenu par un autre run,
 *   ou un run du navigateur en cours dans le store du runtime (`ɵGLOBAL_STORE`, `isRunning`), refuse
 *   l'acquisition comme Intelligence le faisait (409) ; l'appelant réessaie plus tard. Le runner
 *   durable consulte le même registre avant chaque run (`PostgresAgentRunner.run`), si bien qu'un
 *   run du navigateur ne passe pas devant un tour du serveur qui a déjà le verrou.
 * - `createLocalThreadPlatform` : la plateforme qu'attendent les tours lancés par le serveur
 *   (`ThreadPlatform` de `@openbot/toolkit/run-turn`, l'ancienne face « client Intelligence »), lue
 *   dans le runner.
 * - `serverRunnerView` : le runner tel que ces tours l'appellent. Ils ne connaissent pas le
 *   propriétaire du thread au moment du run ; la vue le reprend du verrou, pour que la conversation
 *   reste celle de la personne et non celle du serveur.
 *
 * Limite assumée : le verrou est local au processus. Le déploiement visé a un seul réplica serveur ;
 * plusieurs réplicas demanderont un verrou en base (advisory lock Postgres).
 */

/*
 * Les deux refus du verrou sont déclarés dans `@openbot/toolkit/lease`, qui les reconnaît par leur
 * classe (`isThreadBusy`, `isLockConflict`), et repris d'ici par les appelants du serveur (#106).
 */
export { ThreadBusyError, ThreadLockLostError };

/** Une conversation appartient à quelqu'un d'autre. */
export class ThreadOwnedElsewhereError extends Error {
  readonly status = 403;
  constructor(threadId: string) {
    super(`La conversation ${threadId} appartient à une autre personne.`);
    this.name = "ThreadOwnedElsewhereError";
  }
}

type Held = {
  runId: string;
  ownerId: string;
  agentId: string;
  expiresAt: number;
};

/** Durée par défaut d'un verrou non renouvelé, la même que celle d'Intelligence. */
export const LOCAL_THREAD_LOCK_TTL_SECONDS = 120;

export class ThreadLocks {
  readonly #held = new Map<string, Held>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  /** Le verrou en vigueur sur ce thread, s'il n'a pas expiré. */
  #current(threadId: string): Held | undefined {
    const held = this.#held.get(threadId);
    if (!held) return undefined;
    if (held.expiresAt <= this.#now()) {
      this.#held.delete(threadId);
      return undefined;
    }
    return held;
  }

  acquire(input: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    ttlSeconds?: number;
  }): { threadId: string; runId: string } {
    const { threadId, runId, userId, agentId } = input;
    const owner = ɵGLOBAL_STORE.ownerOf(threadId);
    if (owner !== undefined && owner !== userId) {
      throw new ThreadOwnedElsewhereError(threadId);
    }
    const held = this.#current(threadId);
    if (held && held.runId !== runId) throw new ThreadBusyError(threadId);
    const running = ɵGLOBAL_STORE.peek(threadId);
    if (running?.isRunning && running.currentRunId !== runId) {
      throw new ThreadBusyError(threadId);
    }
    this.#held.set(threadId, {
      runId,
      ownerId: userId,
      agentId,
      expiresAt:
        this.#now() +
        (input.ttlSeconds ?? LOCAL_THREAD_LOCK_TTL_SECONDS) * 1000,
    });
    return { threadId, runId };
  }

  renew(input: { threadId: string; runId: string; ttlSeconds?: number }) {
    const held = this.#current(input.threadId);
    if (!held || held.runId !== input.runId) {
      throw new ThreadLockLostError(input.threadId);
    }
    held.expiresAt =
      this.#now() + (input.ttlSeconds ?? LOCAL_THREAD_LOCK_TTL_SECONDS) * 1000;
    return { threadId: input.threadId, runId: input.runId };
  }

  release(input: { threadId: string; runId: string }) {
    const held = this.#held.get(input.threadId);
    if (held?.runId === input.runId) this.#held.delete(input.threadId);
  }

  /** Vrai si un autre run détient le verrou de ce thread : le run demandé doit attendre. */
  blocks(threadId: string, runId: string): boolean {
    const held = this.#current(threadId);
    return held !== undefined && held.runId !== runId;
  }

  /** Escouade (#1845) : vrai si ce run tient encore le verrou de ce thread. */
  heldBy(threadId: string, runId: string): boolean {
    return this.#current(threadId)?.runId === runId;
  }

  /** La personne pour qui le verrou a été pris. */
  ownerOf(threadId: string): string | undefined {
    return this.#current(threadId)?.ownerId;
  }
}

/** Ce que la face plateforme lit du runner. `PostgresAgentRunner` le fournit. */
export type LocalThreadSource = {
  readonly locks: ThreadLocks;
  getThreadMessages(threadId: string, scope?: { ownerId: string }): Message[];
};

/** Une ligne d'historique au format qu'Intelligence renvoyait (`ThreadMessagesResponse`). */
export type LocalThreadMessage = {
  id: string;
  role: string;
  content?: unknown;
  activityType?: string;
  toolCalls?: { id: string; name: string; args: string }[];
  toolCallId?: string;
};

/** Un message AG-UI du runner, remis au format des lignes d'Intelligence. */
export function toThreadMessage(message: Message): LocalThreadMessage {
  const source = message as Message & {
    toolCalls?: {
      id: string;
      function: { name: string; arguments: string };
    }[];
    toolCallId?: string;
    activityType?: string;
  };
  return {
    id: source.id,
    role: source.role,
    ...("content" in source && source.content !== undefined
      ? { content: source.content }
      : {}),
    ...(source.activityType ? { activityType: source.activityType } : {}),
    ...(source.toolCalls && source.toolCalls.length > 0
      ? {
          toolCalls: source.toolCalls.map((call) => ({
            id: call.id,
            name: call.function.name,
            args: call.function.arguments,
          })),
        }
      : {}),
    ...(source.toolCallId ? { toolCallId: source.toolCallId } : {}),
  };
}

/**
 * Ce qui recharge une conversation de la base dans le store du runtime quand la mémoire ne la
 * tient plus (#190). Le runner durable l'installe à sa construction (`PostgresAgentRunner`) ; sans
 * runner, rien n'est rechargé et le store seul répond.
 *
 * Une variable du processus, comme le store qu'elle remplit (`ɵGLOBAL_STORE`) : les routes HTTP qui
 * lisent ce store sans runner (`getLocalThread`) relisent ainsi la base comme les tours du serveur.
 */
type ThreadLoader = (threadId: string) => Promise<unknown>;
let threadLoader: ThreadLoader | undefined;

/** Installe le rechargement ; rend de quoi le retirer, s'il est encore celui-là. */
export function installThreadLoader(loader: ThreadLoader): () => void {
  threadLoader = loader;
  return () => {
    if (threadLoader === loader) threadLoader = undefined;
  };
}

/**
 * Met la conversation en mémoire si la base la tient et que la mémoire l'a évincée. Ne lève pas :
 * une lecture qui échoue est signalée par le runner, et le store répond avec ce qu'il a.
 */
export async function loadThread(threadId: string): Promise<void> {
  await threadLoader?.(threadId);
}

/** Un thread que la personne ne détient pas, ou qui n'existe pas : 404, comme Intelligence. */
export class ThreadNotFoundError extends Error {
  readonly status = 404;
  constructor(threadId: string) {
    super(`La conversation ${threadId} est introuvable.`);
    this.name = "ThreadNotFoundError";
  }
}

/**
 * Le thread, s'il existe et appartient à cette personne. Lu dans le store du runtime, rechargé de la
 * base s'il en a été évincé (`loadThread`) ; sans runner, donc utilisable par les routes HTTP.
 */
export async function getLocalThread(params: {
  threadId: string;
  userId: string;
}) {
  await loadThread(params.threadId);
  const store = ɵGLOBAL_STORE.peek(params.threadId);
  if (!store || store.ownerId !== params.userId) {
    throw new ThreadNotFoundError(params.threadId);
  }
  return { thread: { id: params.threadId } };
}

/**
 * La face « client Intelligence » des tours lancés par le serveur, sans réseau.
 *
 * Pas de `ɵrecordRunStop` : un arrêt n'a personne à prévenir, le runner local l'applique lui-même
 * (`runner.stop`). `stopRecorder` de `@openbot/toolkit/run-stop` renvoie alors `undefined`, ce qui
 * est le comportement prévu pour un client qui n'enregistre pas d'arrêt.
 */
export function createLocalThreadPlatform(source: LocalThreadSource) {
  const platform = {
    async getOrCreateThread(params: {
      threadId: string;
      userId: string;
      agentId: string;
    }) {
      await loadThread(params.threadId);
      const owner = ɵGLOBAL_STORE.ownerOf(params.threadId);
      if (owner !== undefined && owner !== params.userId) {
        throw new ThreadOwnedElsewhereError(params.threadId);
      }
      return { thread: { id: params.threadId }, created: owner === undefined };
    },
    getThread: getLocalThread,
    async getThreadMessages(params: { threadId: string; userId: string }) {
      await loadThread(params.threadId);
      return {
        messages: source
          .getThreadMessages(params.threadId, { ownerId: params.userId })
          .map(toThreadMessage),
      };
    },
    async ɵacquireThreadLock(params: {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      ttlSeconds?: number;
    }) {
      await loadThread(params.threadId);
      return source.locks.acquire(params);
    },
    async ɵrenewThreadLock(params: {
      threadId: string;
      runId: string;
      ttlSeconds: number;
    }) {
      return source.locks.renew(params);
    },
    async ɵcleanupThreadLock(params: { threadId: string; runId: string }) {
      source.locks.release(params);
    },
  };
  // Tout ce qu'un tour du serveur attend de sa plateforme, rien de plus.
  const asPlatform: ThreadPlatform = platform;
  void asPlatform;
  return platform;
}

export type LocalThreadPlatform = ReturnType<typeof createLocalThreadPlatform>;

/**
 * Le verrou des relais entre Bots (`ThreadLock` de `@openbot/toolkit/ports`), sur le registre local.
 * Même contrat que `createIntelligenceThreadLock` : `null` pour une conversation occupée, une erreur
 * pour tout le reste.
 */
export function createLocalThreadLock(options: {
  locks: ThreadLocks;
  /** `runId` : le run qui prend puis rend le verrou, pour que « a fini » ne vaille que pour lui (#427). */
  onRunBusy?: (input: {
    threadId: string;
    busy: boolean;
    runId: string;
  }) => void;
}): ThreadLock {
  const { locks, onRunBusy } = options;
  return {
    acquire: async (input) => {
      // Le propriétaire d'une conversation évincée vient de la base, pas d'un souvenir de 24 heures.
      await loadThread(input.threadId);
      try {
        const held = locks.acquire(input);
        try {
          onRunBusy?.({
            threadId: input.threadId,
            busy: true,
            runId: held.runId,
          });
        } catch {}
        return { runId: held.runId };
      } catch (error) {
        if (error instanceof ThreadBusyError) return null;
        throw error;
      }
    },
    renew: async (input) => {
      locks.renew(input);
    },
    release: async (input) => {
      try {
        onRunBusy?.({
          threadId: input.threadId,
          busy: false,
          runId: input.runId,
        });
      } catch {}
      locks.release(input);
    },
  };
}

/** Le runner dont la vue serveur a besoin : celui du runtime, avec le registre des verrous. */
type ServerRunnable = {
  readonly locks: ThreadLocks;
  run(request: Parameters<RunnerLike["run"]>[0] & { ownerId?: string }): {
    subscribe: ReturnType<RunnerLike["run"]>["subscribe"];
  };
  stop(request: {
    threadId: string;
    runId?: string;
    ownerId?: string;
  }): Promise<boolean | undefined>;
};

/**
 * La marque d'une demande de run passée par `serverRunnerView`. Un symbole du processus, posé sur la
 * demande que reçoit le runner : rien ne l'écrit en base ni ne l'envoie.
 */
const SERVER_RUN = Symbol.for("escouade.local-thread-platform.server-run");

/**
 * Vrai pour un run qu'un tour du serveur a lancé par `serverRunnerView` : routine, sous-agent,
 * passage de Bot à Bot. Un tel tour observe lui-même son agent et sait quels arrêts sont les siens
 * (pause, délai, verrou perdu) ; l'observateur des runs du navigateur (`mountCopilotRuntime`), posé
 * sur le même runner, le laisse donc de côté.
 */
export function isServerRun(request: object): boolean {
  return (request as Record<symbol, unknown>)[SERVER_RUN] === true;
}

/**
 * Le runner tel que les tours du serveur l'appellent. Ils passent le thread et le run, jamais le
 * propriétaire : la vue le reprend du verrou qu'ils ont pris, sinon du store. Sans cela, le runner
 * local attribuerait la conversation au serveur et la personne ne la verrait plus. Chaque demande
 * de run porte aussi la marque d'un tour du serveur (`isServerRun`).
 */
export function serverRunnerView(runner: ServerRunnable): RunnerLike {
  const ownerOf = (threadId: string) =>
    runner.locks.ownerOf(threadId) ?? ɵGLOBAL_STORE.ownerOf(threadId);
  return {
    run: (request) => {
      const ownerId = ownerOf(request.threadId);
      const marked = Object.assign(
        { ...request, ...(ownerId ? { ownerId } : {}) },
        { [SERVER_RUN]: true },
      );
      return runner.run(marked) as {
        subscribe(observer: {
          next: (event: BaseEvent) => void;
          error: (error: unknown) => void;
          complete: () => void;
        }): unknown;
      };
    },
    stop: (request) => {
      const ownerId = ownerOf(request.threadId);
      return runner.stop({ ...request, ...(ownerId ? { ownerId } : {}) });
    },
  };
}
