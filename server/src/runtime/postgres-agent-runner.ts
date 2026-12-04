// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  InMemoryAgentRunner,
  ThreadAlreadyRunningError,
  ɵGLOBAL_STORE,
} from "@copilotkit/runtime/v2";
import { signalRunnerStop } from "@openbot/toolkit/run-stop";
import { asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { localThreadRuns, localThreads } from "../db/schema/threads";
import { ThreadLocks } from "./local-thread-platform";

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
 *   `local_threads` / `local_thread_runs`, avec l'instantané des messages du thread ;
 * - LECTURE : au démarrage, `hydrate()` relit la base et reconstruit le store, si bien qu'un
 *   redémarrage ne perd aucune conversation.
 *
 * Le store du runtime est un singleton du processus (`ɵGLOBAL_STORE`). L'écriture s'y accroche une
 * seule fois, quel que soit le nombre de runners créés.
 *
 * Limite connue, assumée pour ce lot : tout l'historique est relu en mémoire au démarrage, borné
 * par les limites du store (`maxThreads`, `maxBytes`). Un thread évincé de la mémoire reste en
 * base mais n'est plus servi jusqu'au redémarrage suivant. Le chargement à la demande viendra avec
 * le branchement complet du runtime.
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

const HOOKED = Symbol.for("escouade.postgres-agent-runner.hooked");
const persisters = new Set<Persist>();
let originalAppendRun: AppendRun | undefined;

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
    original(threadId, writer, run);
    const accepted =
      store.peek(threadId) === writer && writer.historicRuns.at(-1) === run;
    if (!accepted) return;
    for (const persist of persisters) persist(writer, run);
  }) as Store["appendRun"];
}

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
  /** Le registre des verrous ; un nouveau par défaut. */
  locks?: ThreadLocks;
};

export class PostgresAgentRunner extends InMemoryAgentRunner {
  /**
   * Les verrous des tours lancés par le serveur (voir `local-thread-platform.ts`). Un run dont le
   * thread est verrouillé par un autre run est refusé comme un thread déjà en cours.
   */
  readonly locks: ThreadLocks;
  readonly #database: Database;
  readonly #onWriteError: (error: unknown, threadId: string) => void;
  /** Une file d'écriture par thread : deux runs d'un même thread s'écrivent dans l'ordre. */
  readonly #queues = new Map<string, Promise<void>>();
  readonly #persist: Persist;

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
    hookStore(ɵGLOBAL_STORE);
    this.#persist = (thread, run) => this.#enqueue(thread, run);
    persisters.add(this.#persist);
  }

  /** Construit le runner et relit les conversations déjà en base. */
  static async create(
    options: PostgresAgentRunnerOptions,
  ): Promise<PostgresAgentRunner> {
    const runner = new PostgresAgentRunner(options);
    await runner.hydrate();
    return runner;
  }

  /**
   * Reconstruit le store à partir de la base. Les runs sont rejoués par l'`appendRun` d'origine,
   * qui applique les bornes du store et ne réécrit rien.
   */
  async hydrate(): Promise<number> {
    const append = originalAppendRun;
    if (!append) throw new Error("Le store du runtime n'est pas accroché.");
    const threads = await this.#database
      .select()
      .from(localThreads)
      .orderBy(asc(localThreads.updatedAt));
    if (threads.length === 0) return 0;
    const runs = await this.#database
      .select()
      .from(localThreadRuns)
      .where(
        inArray(
          localThreadRuns.threadId,
          threads.map((thread) => thread.id),
        ),
      )
      .orderBy(asc(localThreadRuns.createdAt));
    const byThread = new Map<string, (typeof runs)[number][]>();
    for (const run of runs) {
      const list = byThread.get(run.threadId) ?? [];
      list.push(run);
      byThread.set(run.threadId, list);
    }
    let loaded = 0;
    for (const thread of threads) {
      const threadRuns = byThread.get(thread.id) ?? [];
      if (threadRuns.length === 0) continue;
      const store = ɵGLOBAL_STORE.getOrCreate(thread.id, thread.ownerId);
      if (store.historicRuns.length > 0 || store.isRunning) continue;
      threadRuns.forEach((run, index) => {
        const last = index === threadRuns.length - 1;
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
      loaded += 1;
    }
    return loaded;
  }

  override run(request: Parameters<InMemoryAgentRunner["run"]>[0]) {
    if (this.locks.blocks(request.threadId, request.input.runId)) {
      throw new ThreadAlreadyRunningError();
    }
    return super.run(request);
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
    const agent = (
      ɵGLOBAL_STORE.peek(request.threadId) as { agent?: unknown } | undefined
    )?.agent as { abortRun: () => void } | null | undefined;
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
   * Retire des threads de la mémoire et attend les écritures déjà en file pour eux. L'appelant les
   * supprime ensuite en base (`channels/subthreads.ts`) : rien ne les y réécrira.
   *
   * Le store ne propose que `clear` par propriétaire ; on passe par sa méthode `removeThread`,
   * privée en TypeScript, qui garde la trace du propriétaire : l'identifiant ne peut pas être
   * repris par une autre personne. Un run encore en cours sur un thread retiré n'est plus accepté
   * par le store (`appendRun`), donc jamais écrit en base.
   */
  async forgetThreads(threadIds: readonly string[]): Promise<void> {
    const store = ɵGLOBAL_STORE as unknown as {
      removeThread?: (threadId: string, thread: EventStore) => void;
    };
    const unique = [...new Set(threadIds)];
    for (const threadId of unique) {
      const thread = ɵGLOBAL_STORE.peek(threadId);
      if (!thread) continue;
      if (typeof store.removeThread !== "function")
        throw new Error("Le store du runtime ne sait plus retirer un thread.");
      store.removeThread.call(ɵGLOBAL_STORE, threadId, thread);
    }
    await Promise.all(unique.map((threadId) => this.#queues.get(threadId)));
  }

  /** Attend que toutes les écritures en cours soient faites. Pour les tests et l'arrêt propre. */
  async flush(): Promise<void> {
    while (this.#queues.size > 0) {
      await Promise.all([...this.#queues.values()]);
    }
  }

  /** Détache ce runner de l'accroche du store. */
  dispose() {
    persisters.delete(this.#persist);
  }

  #enqueue(thread: EventStore, run: HistoricRun) {
    const threadId = thread.threadId;
    const createdAt = new Date(thread.createdAt ?? run.createdAt);
    const now = new Date();
    const messages = [...thread.messagesSnapshot];
    const ownerId = thread.ownerId;
    const row = {
      threadId,
      runId: run.runId,
      agentId: run.agentId,
      parentRunId: run.parentRunId,
      events: [...run.events] as unknown[],
      createdAt: new Date(run.createdAt),
    };
    this.#chain(threadId, async () => {
      await this.#database.transaction(async (tx) => {
        await tx
          .insert(localThreads)
          .values({
            id: threadId,
            ownerId,
            agentId: run.agentId,
            messages,
            createdAt,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: localThreads.id,
            set: { agentId: run.agentId, messages, updatedAt: now },
          });
        await tx.insert(localThreadRuns).values(row).onConflictDoNothing();
      });
    });
  }

  #chain(threadId: string, write: () => Promise<void>) {
    const previous = this.#queues.get(threadId) ?? Promise.resolve();
    const next = previous
      .then(write)
      .catch((error) => this.#onWriteError(error, threadId))
      .finally(() => {
        if (this.#queues.get(threadId) === next) this.#queues.delete(threadId);
      });
    this.#queues.set(threadId, next);
  }
}
