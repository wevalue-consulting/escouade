// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, CDPSession } from "playwright";
import { keepRecorderCurrent } from "../src/recorder-in-browser";
import { createRecorderLauncher } from "../src/recorder-launcher";

/**
 * Le Recorder rechargé n'est demandé qu'au worker que le rechargement démarre (#260).
 *
 * Juste après `Extensions.loadUnpacked`, l'ancien worker reste listé par `Target.getTargets`, et il ne
 * répond plus. Le lanceur l'interrogeait d'abord : 2 s perdues sur les 10 s données au worker, et sur
 * la CI la personne n'a pas eu son navigateur (`step: "recorder-reload"`, 502).
 *
 * Un vrai navigateur retire l'ancien worker de la liste plus ou moins tôt, et un test dans Chromium
 * ne voyait donc la faute qu'une fois sur deux ou trois. Ici, une session DevTools factice le garde
 * listé, avant le nouveau, pendant tout le test, et ne lui fait plus rien répondre après le
 * rechargement. Ce que le lanceur lui envoie à partir de là est relevé.
 */
const RECORDER_ID = "abcdefghijklmnopabcdefghijklmnop";
const WORKER = "service-worker.js";
const URL = `chrome-extension://${RECORDER_ID}/${WORKER}`;
const EARLIER = 'const BUILD = "earlier";';
const REBUILT = 'const BUILD = "rebuilt";';

type Listener = (event: Record<string, unknown>) => void;

/**
 * Un navigateur dont le worker du Recorder exécute `EARLIER`, puis `REBUILT` une fois rechargé.
 * Avec `freshAnswersAfterMs`, le nouveau worker répond à chaque message ce temps-là après l'avoir
 * reçu : un worker lent, sur une machine chargée. Avec `oldStopsWhenAsked`, l'ancien worker s'arrête
 * à la première question qu'on lui pose, sans y répondre ni se détacher : il quitte la liste des
 * cibles jusqu'à ce qu'une page demande `ServiceWorker.startWorker`, puis revient sous la même cible,
 * comme Chromium 151 et Chrome 158 le font. Avec `oldSwallowsFirstQuestion`, l'ancien worker avale la
 * première question qu'on lui pose, sans y répondre ni quitter la liste des cibles, puis répond aux
 * suivantes : une question perdue sous la même cible (#282).
 */
function fakeBrowser(
  options: {
    freshAnswersAfterMs?: number;
    oldStopsWhenAsked?: boolean;
    oldSwallowsFirstQuestion?: boolean;
    currentAtLaunch?: boolean;
    // #1010 : numéros des lectures qui ne donnent pas le script ou sa source.
    noScriptAt?: number[];
    noSourceAt?: number[];
  } = {},
) {
  const listeners = new Map<string, Listener[]>();
  const emit = (event: string, payload: Record<string, unknown>, afterMs = 0) =>
    setTimeout(() => {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    }, afterMs);
  const workers = { old: "worker-old", fresh: "worker-fresh" };
  let reloaded = false;
  let loads = 0;
  let reads = 0;
  const debuggerCalls: string[] = [];
  let sessions = 0;
  /** Le worker de chaque session ouverte par le lanceur. */
  const workerOf = new Map<string, string>();
  /** Les workers à qui le lanceur a envoyé un message depuis le rechargement. */
  const askedSinceReload: string[] = [];
  /** Le worker de chaque session ouverte, dans l'ordre. */
  const attachedTo: string[] = [];
  let oldStopped = false;
  let oldHasStopped = false;
  /** Combien de fois une page a demandé de démarrer le worker. */
  let woken = 0;
  let swallowed = false;
  /** La session de chaque question « le lanceur est-il là ? », dans l'ordre. */
  const questionsOn: string[] = [];

  const answer = (worker: string, sessionId: string, message: string) => {
    const { id, method } = JSON.parse(message) as {
      id: number;
      method: string;
    };
    if (method === "Runtime.evaluate") questionsOn.push(sessionId);
    // L'ancien worker, une fois remplacé, est encore listé mais ne répond plus.
    if (reloaded && worker === workers.old) return;
    if (
      worker === workers.old &&
      options.oldSwallowsFirstQuestion &&
      !swallowed &&
      method === "Runtime.evaluate"
    ) {
      swallowed = true;
      return;
    }
    if (worker === workers.old && oldStopped) return;
    if (
      worker === workers.old &&
      options.oldStopsWhenAsked &&
      !oldHasStopped &&
      method === "Runtime.evaluate"
    ) {
      oldHasStopped = true;
      oldStopped = true;
      return;
    }
    const source =
      worker === workers.old && !options.currentAtLaunch ? EARLIER : REBUILT;
    const afterMs =
      worker === workers.fresh ? (options.freshAnswersAfterMs ?? 0) : 0;
    const reply = (result: unknown) =>
      emit(
        "Target.receivedMessageFromTarget",
        { sessionId, message: JSON.stringify({ id, result }) },
        afterMs,
      );
    if (method.startsWith("Debugger.")) debuggerCalls.push(method);
    if (method === "Debugger.enable") {
      reads++;
      if (options.noScriptAt?.includes(reads)) return reply({});
      emit(
        "Target.receivedMessageFromTarget",
        {
          sessionId,
          message: JSON.stringify({
            method: "Debugger.scriptParsed",
            params: { scriptId: `${worker}-script`, url: URL },
          }),
        },
        afterMs,
      );
      reply({});
    } else if (method === "Debugger.getScriptSource")
      reply(
        options.noSourceAt?.includes(reads) ? {} : { scriptSource: source },
      );
    else if (method === "Runtime.evaluate") reply({ result: { value: true } });
    else reply({});
  };

  const session = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return session;
    },
    async send(method: string, params: Record<string, string> = {}) {
      if (method === "Target.getTargets")
        return {
          targetInfos: [
            // L'ancien en premier, comme le navigateur le garde dans sa liste.
            ...(oldStopped
              ? []
              : [{ targetId: workers.old, type: "service_worker", url: URL }]),
            ...(reloaded
              ? [{ targetId: workers.fresh, type: "service_worker", url: URL }]
              : []),
          ],
        };
      if (method === "Target.attachToTarget") {
        const sessionId = `session-${++sessions}`;
        workerOf.set(sessionId, params.targetId ?? "");
        attachedTo.push(params.targetId ?? "");
        return { sessionId };
      }
      if (method === "Target.sendMessageToTarget") {
        const worker = workerOf.get(params.sessionId ?? "") ?? "unknown";
        if (reloaded) askedSinceReload.push(worker);
        answer(worker, params.sessionId ?? "", params.message ?? "{}");
        return {};
      }
      if (method === "Target.detachFromTarget") {
        emit("Target.detachedFromTarget", { sessionId: params.sessionId });
        return {};
      }
      if (method === "Extensions.loadUnpacked") {
        loads++;
        reloaded = true;
        return { id: RECORDER_ID };
      }
      throw new Error(`Not expected here: ${method}`);
    },
  };
  // Une page, par laquelle le lanceur demande au navigateur de démarrer le worker.
  const page = { isClosed: () => false };
  const context = {
    pages: () => [page],
    newCDPSession: async () => ({
      async send(method: string) {
        if (method === "ServiceWorker.startWorker") {
          woken += 1;
          oldStopped = false;
        } else if (method !== "ServiceWorker.enable")
          throw new Error(`Not expected here: ${method}`);
        return {};
      },
      detach: async () => undefined,
    }),
  };
  return {
    session: session as unknown as CDPSession,
    context: context as unknown as BrowserContext,
    workers,
    askedSinceReload,
    attachedTo,
    questionsOn,
    woken: () => woken,
    loads: () => loads,
    reads: () => reads,
    debuggerCalls,
  };
}

/**
 * Plus que les 2 s qu'une question de disponibilité attendait avant que `ready()` change de session
 * (`READY_MS`), moins que les 10 s données au worker (`WORKER_START_MS`) : un worker lent, pas muet.
 */
const SLOW_MS = 2_500;

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "openbot-recorder-reload-"));
  await writeFile(join(dir, WORKER), REBUILT);
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/**
 * Le rechargement tel que le lanceur du produit le fait, dans `browser`. `keepRecorderCurrent` lève si
 * la source relue après le rechargement n'est pas celle du disque.
 */
async function reload(browser: ReturnType<typeof fakeBrowser>) {
  const launcher = createRecorderLauncher({
    session: browser.session,
    context: browser.context,
    recorderId: RECORDER_ID,
  });
  const said = spyOn(console, "info").mockImplementation(() => undefined);
  try {
    await keepRecorderCurrent({
      session: browser.session,
      launcher,
      recorder: { dir, id: RECORDER_ID, worker: WORKER },
      recorderId: RECORDER_ID,
      botId: "bot-reload",
    });
  } finally {
    said.mockRestore();
  }
  return launcher;
}

describe("le Recorder rechargé dans un navigateur qui l'exécute", () => {
  test("n'est demandé qu'au worker que le rechargement démarre, jamais à l'ancien encore listé", async () => {
    const browser = fakeBrowser();
    const launcher = await reload(browser);

    expect(browser.reads()).toBe(2);
    expect(browser.loads()).toBe(1);
    expect(browser.askedSinceReload.length).toBeGreaterThan(0);
    expect(browser.askedSinceReload).not.toContain(browser.workers.old);
    expect(browser.askedSinceReload).not.toContain("unknown");
    expect(await launcher.workerSource(URL)).toBe(REBUILT);
  }, 30_000);

  test("garde le temps de lire la source et de fermer le débogueur après un inventaire tardif (#1010)", async () => {
    const browser = fakeBrowser({ currentAtLaunch: true });
    const clock = spyOn(performance, "now").mockImplementation(() =>
      browser.debuggerCalls.length === 0 ? 0 : 15_000,
    );
    try {
      await reload(browser);
    } finally {
      clock.mockRestore();
    }

    expect(browser.loads()).toBe(0);
    expect(browser.debuggerCalls).toEqual([
      "Debugger.enable",
      "Debugger.getScriptSource",
      "Debugger.disable",
    ]);
  });

  test("ferme le débogueur sans rouvrir de délai si le premier inventaire a épuisé le sien (#1010)", async () => {
    const browser = fakeBrowser({ noScriptAt: [1] });
    const launcher = createRecorderLauncher({
      session: browser.session,
      context: browser.context,
      recorderId: RECORDER_ID,
    });
    const clock = spyOn(performance, "now").mockImplementation(() =>
      browser.debuggerCalls.length === 0 ? 0 : 15_000,
    );
    try {
      expect(await launcher.workerSource(URL)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
    expect(browser.debuggerCalls).toEqual([
      "Debugger.enable",
      "Debugger.disable",
    ]);
  });

  test("relit le script absent sans recharger un Recorder déjà à jour (#1010)", async () => {
    const browser = fakeBrowser({ currentAtLaunch: true, noScriptAt: [1] });
    await reload(browser);

    expect(browser.loads()).toBe(0);
    expect(browser.attachedTo).toEqual([browser.workers.old]);
    expect(browser.debuggerCalls).toEqual([
      "Debugger.enable",
      "Debugger.disable",
      "Debugger.enable",
      "Debugger.getScriptSource",
      "Debugger.disable",
    ]);
  });

  test("relit une réponse sans source et reconnaît l'ancienne version (#1010)", async () => {
    const browser = fakeBrowser({ noSourceAt: [1] });
    const launcher = createRecorderLauncher({
      session: browser.session,
      context: browser.context,
      recorderId: RECORDER_ID,
    });
    expect(await launcher.workerSource(URL)).toBe(EARLIER);
    expect(browser.loads()).toBe(0);
    expect(browser.reads()).toBe(2);
  });

  test("relit aussi le script du nouveau worker après le seul rechargement (#1010)", async () => {
    const browser = fakeBrowser({ noScriptAt: [1, 3] });
    await reload(browser);

    expect(browser.loads()).toBe(1);
    expect(browser.reads()).toBe(4);
    expect(browser.attachedTo).toEqual([
      browser.workers.old,
      browser.workers.fresh,
    ]);
  });

  test("ne déclare jamais une version à jour après deux lectures sans source (#1010)", async () => {
    const browser = fakeBrowser({ noScriptAt: [1, 2, 3, 4] });

    await expect(reload(browser)).rejects.toThrow("did not replace it");
    expect(browser.loads()).toBe(1);
    expect(browser.reads()).toBe(4);
  });

  /*
   * #268. Sur une machine chargée, un worker répond tard, il ne se tait pas. `ready()` abandonnait sa
   * session au bout de 2 s sans réponse et en ouvrait une neuve, où sa question repartait de zéro : un
   * worker qui met plus de 2 s à répondre restait injoignable jusqu'au bout des 10 s, et la personne
   * n'avait pas son navigateur (`step: "recorder-reload"`, 502).
   */
  test("joint un nouveau worker qui met 2,5 s à répondre, sur une seule session", async () => {
    const browser = fakeBrowser({ freshAnswersAfterMs: SLOW_MS });
    await reload(browser);

    expect(
      browser.attachedTo.filter((worker) => worker === browser.workers.fresh),
    ).toEqual([browser.workers.fresh]);
    expect(browser.askedSinceReload).not.toContain(browser.workers.old);
  }, 30_000);
});

/*
 * L'autre moitié de #268 : la question attend sa réponse pendant tout le temps qu'a le worker, mais
 * pas celle d'un worker arrêté entre-temps, qui ne répond plus et dont la session ne se détache pas.
 * Le lanceur voit qu'il a quitté la liste des cibles, le fait démarrer et lui repose la question.
 * Sans ce regard sur la liste, la question attendrait les 10 s et le Recorder serait refusé.
 */
describe("la question « le lanceur est-il là ? »", () => {
  test("réveille un worker arrêté pendant qu'elle attend, et en a la réponse", async () => {
    const browser = fakeBrowser({ oldStopsWhenAsked: true });
    const launcher = createRecorderLauncher({
      session: browser.session,
      context: browser.context,
      recorderId: RECORDER_ID,
    });
    const started = Date.now();
    expect(await launcher.workerSource(URL)).toBe(EARLIER);
    expect(browser.woken()).toBeGreaterThan(0);
    // Bien avant les 10 s que le worker a pour répondre.
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  /*
   * #282, point 1. Depuis la PR 273, la question attend sa réponse sur sa session tant que le worker
   * reste celui qui tourne. Un worker qui l'avale sans y répondre, tout en restant listé sous la même
   * cible, la laissait attendre jusqu'au bout des 10 s : l'appel était refusé, alors qu'avant la PR 273
   * une session neuve la reposait au bout de 2 s. Elle est reposée sur la même session, et les
   * précédentes attendent toujours : la première réponse, de l'une ou de l'autre, suffit.
   */
  test("reposée sur la même session, a la réponse d'un worker qui a avalé la première, sans attendre les 10 s", async () => {
    const browser = fakeBrowser({ oldSwallowsFirstQuestion: true });
    const launcher = createRecorderLauncher({
      session: browser.session,
      context: browser.context,
      recorderId: RECORDER_ID,
    });
    const started = Date.now();
    expect(await launcher.workerSource(URL)).toBe(EARLIER);
    expect(Date.now() - started).toBeLessThan(5_000);
    // Une seule session, sur le worker qui tourne : la question y a été reposée.
    expect(browser.attachedTo).toEqual([browser.workers.old]);
    expect(browser.questionsOn).toEqual(["session-1", "session-1"]);
    expect(browser.woken()).toBe(0);
  }, 30_000);
});

/**
 * Un navigateur où le test décide de chaque réponse du worker, par des promesses différées : un seul
 * worker, `worker-1`, qui garde sa cible quand il s'arrête puis redémarre, comme Chromium 151 et
 * Chrome 158. Une question « le lanceur est-il là ? » reçoit `true`, sauf la première, à laquelle le
 * worker s'arrête sans répondre ni se détacher. Un appel du lanceur (`state()`) attend que le test le
 * libère. Une session détachée ne reçoit plus rien, comme dans Chromium.
 */
function heldBrowser() {
  const listeners = new Map<string, Listener[]>();
  const emit = (event: string, payload: Record<string, unknown>) =>
    setTimeout(() => {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    }, 0);
  let listed = true;
  let sessions = 0;
  let stoppedOnce = false;
  const detached: string[] = [];
  type Seen = {
    sessionId: string;
    id: number;
    kind: "question" | "call";
    release(value: unknown): void;
  };
  const seen: Seen[] = [];
  const waiters: { match: (m: Seen) => boolean; found: (m: Seen) => void }[] =
    [];
  const deliver = (sessionId: string, id: number, result: unknown) => {
    if (detached.includes(sessionId)) return;
    emit("Target.receivedMessageFromTarget", {
      sessionId,
      message: JSON.stringify({ id, result }),
    });
  };
  const session = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return session;
    },
    async send(method: string, params: Record<string, string> = {}) {
      if (method === "Target.getTargets")
        return {
          targetInfos: listed
            ? [{ targetId: "worker-1", type: "service_worker", url: URL }]
            : [],
        };
      if (method === "Target.attachToTarget")
        return { sessionId: `session-${++sessions}` };
      if (method === "Target.detachFromTarget") {
        detached.push(params.sessionId ?? "");
        emit("Target.detachedFromTarget", { sessionId: params.sessionId });
        return {};
      }
      if (method === "Target.sendMessageToTarget") {
        const sessionId = params.sessionId ?? "";
        const message = JSON.parse(params.message ?? "{}") as {
          id: number;
          method: string;
          params?: { expression?: string };
        };
        if (message.method !== "Runtime.evaluate") return {};
        const kind = message.params?.expression?.endsWith(".state()")
          ? "call"
          : "question";
        const entry: Seen = {
          sessionId,
          id: message.id,
          kind,
          release: (value) =>
            deliver(sessionId, message.id, { result: { value } }),
        };
        seen.push(entry);
        for (const waiter of [...waiters])
          if (waiter.match(entry)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.found(entry);
          }
        if (kind === "question") {
          if (!stoppedOnce) {
            // Le worker s'arrête à la première question, sans y répondre ni se détacher.
            stoppedOnce = true;
            listed = false;
          } else entry.release(true);
        }
        return {};
      }
      throw new Error(`Not expected here: ${method}`);
    },
  };
  const page = { isClosed: () => false };
  const context = {
    pages: () => [page],
    newCDPSession: async () => ({
      async send(method: string) {
        // Démarré par une page, il revient sous la même cible.
        if (method === "ServiceWorker.startWorker") listed = true;
        return {};
      },
      detach: async () => undefined,
    }),
  };
  return {
    session: session as unknown as CDPSession,
    context: context as unknown as BrowserContext,
    detached,
    seen,
    /** Le premier message, déjà reçu ou à venir, qui répond à `match`. */
    next(match: (m: Seen) => boolean): Promise<Seen> {
      const found = seen.find(match);
      if (found) return Promise.resolve(found);
      return new Promise((resolve) => waiters.push({ match, found: resolve }));
    },
  };
}

/*
 * #282, point 3. Une question « le lanceur est-il là ? » qui échoue quittait la session sur laquelle
 * le lanceur se trouvait alors (`drop()` dans le `catch` de `ready()`), même quand un appel concurrent
 * venait d'en ouvrir une neuve : l'appel concurrent perdait sa session, et sa réponse avec elle.
 */
describe("un appel concurrent", () => {
  test("garde la session qu'il vient d'ouvrir quand la question d'un autre appel échoue", async () => {
    const browser = heldBrowser();
    const launcher = createRecorderLauncher({
      session: browser.session,
      context: browser.context,
      recorderId: RECORDER_ID,
    });
    // A : sa question part sur la session 1, et le worker s'arrête sans y répondre.
    const first = launcher.state();
    first.catch(() => undefined);
    await browser.next((m) => m.sessionId === "session-1");
    // B : il trouve le worker arrêté, le fait redémarrer, ouvre la session 2 et y fait son appel.
    const second = launcher.state();
    second.catch(() => undefined);
    const secondCall = await browser.next(
      (m) => m.kind === "call" && m.sessionId === "session-2",
    );
    // La question de A échoue (sa session n'est plus celle du lanceur), puis A la repose.
    const firstCall = await browser.next(
      (m) => m.kind === "call" && m !== secondCall,
    );
    secondCall.release({ phase: "idle" });
    firstCall.release({ phase: "idle" });
    expect(await second).toMatchObject({ phase: "idle" });
    expect(await first).toMatchObject({ phase: "idle" });
    // Seule la session 1, celle du worker arrêté, a été quittée ; A a reposé sa question sur la 2.
    expect(browser.detached).toEqual(["session-1"]);
    expect(firstCall.sessionId).toBe("session-2");
  }, 30_000);
});
