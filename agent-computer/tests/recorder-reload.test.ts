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
 * comme Chromium 151 et Chrome 158 le font.
 */
function fakeBrowser(
  options: { freshAnswersAfterMs?: number; oldStopsWhenAsked?: boolean } = {},
) {
  const listeners = new Map<string, Listener[]>();
  const emit = (event: string, payload: Record<string, unknown>, afterMs = 0) =>
    setTimeout(() => {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    }, afterMs);
  const workers = { old: "worker-old", fresh: "worker-fresh" };
  let reloaded = false;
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

  const answer = (worker: string, sessionId: string, message: string) => {
    const { id, method } = JSON.parse(message) as {
      id: number;
      method: string;
    };
    // L'ancien worker, une fois remplacé, est encore listé mais ne répond plus.
    if (reloaded && worker === workers.old) return;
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
    const source = worker === workers.old ? EARLIER : REBUILT;
    const afterMs =
      worker === workers.fresh ? (options.freshAnswersAfterMs ?? 0) : 0;
    const reply = (result: unknown) =>
      emit(
        "Target.receivedMessageFromTarget",
        { sessionId, message: JSON.stringify({ id, result }) },
        afterMs,
      );
    if (method === "Debugger.enable") {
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
      reply({ scriptSource: source });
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
    woken: () => woken,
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

    expect(browser.askedSinceReload.length).toBeGreaterThan(0);
    expect(browser.askedSinceReload).not.toContain(browser.workers.old);
    expect(browser.askedSinceReload).not.toContain("unknown");
    expect(await launcher.workerSource(URL)).toBe(REBUILT);
  }, 30_000);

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
});
