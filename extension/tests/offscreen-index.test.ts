// The offscreen document's controller, run with the chrome an offscreen document has, over a fake IndexedDB. Escouade
// (#32, #139): a recording has no destination, so the document keeps every recording in its outbox (keeper.ts) and
// sends nothing anywhere. These tests read what it keeps, and watch that it never fetches or opens a socket.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  CapturedEvent,
  JsonValue,
} from "@openbot/shared/recorder-masking";
import { IDBKeyRange as FakeIDBKeyRange, IDBFactory } from "fake-indexeddb";
import {
  createOffscreenController,
  type OffscreenControllerDeps,
} from "../src/offscreen/index";
import {
  type Outbox,
  type OutboxEvent,
  openOutbox,
  prepareOutboxEvent,
  type TrajectoryMeta,
  trajectoryMetaKey,
} from "../src/offscreen/outbox";
import {
  type BackgroundToOffscreen,
  type OffscreenToBackground,
  PORT_OFFSCREEN,
  type StreamSession,
} from "../src/protocol/messages";
import { KEPT_WITHOUT_DESTINATION } from "../src/shared/destination";
import type { DrainRecord } from "../src/shared/storage";
import { type ChromeFake, installChromeFake } from "./support/chrome-fake";
import { fakeMicrophone, fakeSpeech } from "./support/fake-speech";
import { keptEvents } from "./support/kept-events";

const MINUTE = 60_000;
/** The live recording's status while it records: kept here, with the sentence that says why. */
const KEPT_STATUS = {
  intelligence: "parked",
  intelligenceReason: KEPT_WITHOUT_DESTINATION,
} as const;

type Globals = {
  indexedDB?: IDBFactory;
  IDBKeyRange?: typeof FakeIDBKeyRange;
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
};
const globals = globalThis as unknown as Globals;
let saved: Partial<Globals> = {};
let fake: ChromeFake;
/** Everything the document tried to send over the network while the test ran: nothing, ever. */
let network: { fetches: string[]; sockets: string[] } = {
  fetches: [],
  sockets: [],
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** Fake timers and a fake clock; IndexedDB stays real (fake-indexeddb), so each step lets it run. */
const CLOCK_START = 1_800_000_000_000;
/** The next browser start, an hour on: the sequencer starts above everything issued before it. */
const NEXT_START = CLOCK_START + 60 * MINUTE;

function virtualClock(start = CLOCK_START) {
  let time = start;
  let nextHandle = 1;
  const pending = new Map<number, { fn: () => void; at: number }>();
  return {
    now: () => time,
    timers: {
      set(fn: () => void, ms: number) {
        const handle = nextHandle++;
        pending.set(handle, { fn, at: time + Math.max(0, ms) });
        return handle;
      },
      clear(handle: unknown) {
        pending.delete(handle as number);
      },
    },
    async advance(ms: number) {
      const target = time + ms;
      for (;;) {
        await sleep(2);
        let due: [number, { fn: () => void; at: number }] | undefined;
        for (const entry of pending) {
          if (entry[1].at <= target && (!due || entry[1].at < due[1].at))
            due = entry;
        }
        if (!due) break;
        pending.delete(due[0]);
        time = Math.max(time, due[1].at);
        due[1].fn();
      }
      time = target;
      await sleep(2);
    },
  };
}
type Clock = ReturnType<typeof virtualClock>;

type ServiceWorkerPort = {
  port: chrome.runtime.Port;
  messages: OffscreenToBackground[];
};

type Message<T extends OffscreenToBackground["type"]> = Extract<
  OffscreenToBackground,
  { type: T }
>;

type Harness = {
  dbName: string;
  clock: Clock;
  ports: ServiceWorkerPort[];
  recordings: Set<string>;
  /** Registers the service worker's onConnect listener, as a (re)started worker does. */
  listen(): void;
  /** Opens a document (a controller) with its own clock and waits for its offscreen.ready. */
  open(clock?: Clock, extra?: Partial<OffscreenControllerDeps>): Promise<void>;
  /** Posts on the newest document's port. */
  post(message: BackgroundToOffscreen): void;
  /** Every message of `type` the service worker received, on every port, in order. */
  received<T extends OffscreenToBackground["type"]>(type: T): Message<T>[];
  /** Messages the newest document posted. */
  latest(): OffscreenToBackground[];
  session(overrides?: Partial<StreamSession>): StreamSession;
  drain(session: StreamSession, overrides?: Partial<DrainRecord>): DrainRecord;
  /** What the outbox keeps of a trajectory, in seq order. */
  kept(trajectoryId: string): Promise<CapturedEvent[]>;
  names(trajectoryId: string): Promise<string[]>;
  values(trajectoryId: string): Promise<Record<string, JsonValue>[]>;
  pending(trajectoryId: string): Promise<OutboxEvent[]>;
};

const harnesses: Harness[] = [];
let dbCounter = 0;

async function setup(): Promise<Harness> {
  const h: Harness = {
    dbName: `offscreen-index-test-${Date.now()}-${dbCounter++}`,
    clock: virtualClock(),
    ports: [],
    recordings: new Set(),
    listen() {
      fake.apis["service-worker"].runtime.onConnect.addListener((port) => {
        const entry: ServiceWorkerPort = { port, messages: [] };
        port.onMessage.addListener((message: OffscreenToBackground) => {
          entry.messages.push(message);
          // As the service worker does when it holds no step: a phrase's transcript goes straight back to be kept.
          if (message.type === "offscreen.transcript")
            port.postMessage({
              type: "offscreen.event",
              event: message.event,
            } satisfies BackgroundToOffscreen);
        });
        h.ports.push(entry);
      });
    },
    async open(clock = h.clock, extra = {}) {
      const before = h.ports.length;
      // The deps the extension's own document starts with (offscreen/index.ts), plus the test's clock.
      createOffscreenController({
        openOutbox: () => openOutbox(h.dbName),
        connectPort: () => chrome.runtime.connect({ name: PORT_OFFSCREEN }),
        now: clock.now,
        timers: clock.timers,
        ...extra,
      });
      await until(
        () =>
          h.ports.length > before &&
          h.ports.at(-1)?.messages[0]?.type === "offscreen.ready",
        "the document's offscreen.ready",
      );
    },
    post(message) {
      if (
        message.type === "offscreen.start" ||
        message.type === "offscreen.resume"
      )
        h.recordings.add(message.session.recordingId);
      if (message.type === "offscreen.rotate")
        h.recordings.add(message.recordingId);
      const newest = h.ports.at(-1);
      if (!newest) throw new Error("No document is connected");
      newest.port.postMessage(message);
    },
    received<T extends OffscreenToBackground["type"]>(type: T) {
      return h.ports
        .flatMap((entry) => entry.messages)
        .filter((message): message is Message<T> => message.type === type);
    },
    latest: () => h.ports.at(-1)?.messages ?? [],
    session(overrides = {}) {
      return {
        recordingId: "rec-1",
        title: "File the weekly report",
        trajectoryId: crypto.randomUUID(),
        startedAt: 1_700_000_000_000,
        version: "0.1.0",
        ...overrides,
      };
    },
    drain(session, overrides = {}) {
      return {
        recordingId: session.recordingId,
        title: session.title,
        openbotUrl: "https://openbot.example.test",
        userId: "user-1",
        userName: "Ada",
        trajectoryIds: [session.trajectoryId],
        startedAt: session.startedAt,
        ...overrides,
      };
    },
    kept: (trajectoryId) => keptEvents(h.dbName, trajectoryId),
    names: async (trajectoryId) =>
      (await h.kept(trajectoryId)).map((event) => event.name),
    values: async (trajectoryId) =>
      (await h.kept(trajectoryId)).map(
        (event) => event.value as Record<string, JsonValue>,
      ),
    async pending(trajectoryId) {
      const outbox = await openOutbox(h.dbName);
      return outbox.oldest(trajectoryId, 100_000, Number.MAX_SAFE_INTEGER);
    },
  };
  h.listen();
  harnesses.push(h);
  return h;
}

const click = (i: number): CapturedEvent => ({
  type: "CUSTOM",
  name: "click",
  timestamp: 1_700_000_000_000 + i,
  value: { i },
});

const outcomes = async (h: Harness, trajectoryId: string) => {
  const names = await h.names(trajectoryId);
  return (await h.values(trajectoryId)).filter(
    (_, index) => names[index] === "outcome",
  );
};

/** Waits until the trajectory keeps `count` events. */
async function keeping(h: Harness, trajectoryId: string, count: number) {
  await until(
    async () => (await h.names(trajectoryId)).length >= count,
    `${count} events kept`,
  );
}

const keptFor = (h: Harness, recordingId: string) =>
  h
    .received("offscreen.kept")
    .filter((kept) => kept.recordingId === recordingId);

beforeEach(() => {
  saved = {
    indexedDB: globals.indexedDB,
    IDBKeyRange: globals.IDBKeyRange,
    fetch: globals.fetch,
    WebSocket: globals.WebSocket,
  };
  globals.indexedDB = new IDBFactory();
  globals.IDBKeyRange = FakeIDBKeyRange;
  network = { fetches: [], sockets: [] };
  const realFetch = saved.fetch as typeof fetch;
  globals.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      network.fetches.push(
        input instanceof Request ? input.url : String(input),
      );
      return realFetch(input, init);
    },
    { preconnect: realFetch.preconnect },
  );
  const RealSocket = saved.WebSocket as typeof WebSocket;
  globals.WebSocket = class extends RealSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      network.sockets.push(String(url));
      super(url, protocols);
    }
  } as typeof WebSocket;
  // Every test here runs the document's own code, so `chrome` is what Chrome gives an offscreen document.
  fake = installChromeFake({ context: "offscreen-document" });
});

afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    // Every document drops what it holds, so no keeper outlives its test.
    for (const entry of h.ports) {
      try {
        entry.port.postMessage({
          type: "offscreen.discard",
          recordingIds: [...h.recordings],
        } satisfies BackgroundToOffscreen);
      } catch {
        // That document's port is already gone.
      }
    }
    await sleep(30);
  }
  fake.uninstall();
  if (saved.fetch) globals.fetch = saved.fetch;
  if (saved.WebSocket) globals.WebSocket = saved.WebSocket;
  for (const key of ["indexedDB", "IDBKeyRange"] as const) {
    if (saved[key] === undefined) Reflect.deleteProperty(globals, key);
    else Object.assign(globals, { [key]: saved[key] });
  }
});

describe("offscreen controller", () => {
  test("start keeps events that arrive before its keeper exists after the recording's first events, in order", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    // Arrives while the keeper is created: held until it exists, then kept in order.
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.event", event: click(2) });

    await keeping(h, t, 4);
    expect(await h.names(t)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "click",
    ]);
    const seqs = (await h.pending(t)).map((entry) => entry.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("stop keeps the outcome last, then reports the recording stopped and kept; nothing is sent, so it is never done", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.event", event: click(2) });
    await keeping(h, t, 4);
    // While it records, its status says it is kept; offscreen.kept waits for Stop.
    expect(h.received("offscreen.status").at(-1)).toMatchObject({
      trajectoryId: t,
      capture: KEPT_STATUS,
    });
    expect(h.received("offscreen.kept")).toEqual([]);

    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(
      () => h.received("offscreen.stopped").length === 1,
      "offscreen.stopped",
    );
    // Stopped is reported only once the outcome is kept, after every event.
    expect(await h.names(t)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "click",
      "outcome",
    ]);
    expect((await outcomes(h, t)).at(-1)).toMatchObject({
      workflow: "File the weekly report",
      phase: "succeeded",
    });
    expect(h.received("offscreen.stopped")).toEqual([
      { type: "offscreen.stopped", recordingId: "rec-1", trajectoryIds: [t] },
    ]);
    expect(h.received("offscreen.kept")).toEqual([
      {
        type: "offscreen.kept",
        recordingId: "rec-1",
        reason: KEPT_WITHOUT_DESTINATION,
        parked: true,
        events: 5,
      },
    ]);

    // An hour on, it is still all here: nothing tries to send it, and nothing says it is done.
    await h.clock.advance(60 * MINUTE);
    expect(await h.pending(t)).toHaveLength(5);
    expect(h.received("offscreen.done")).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("a stop that is not the person's keeps a failed outcome naming why the recording ended", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.stop", outcome: "failed", reason: "signed-out" });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");
    expect((await outcomes(h, t)).at(-1)).toMatchObject({
      phase: "failed",
      reason: "signed-out",
    });
  });

  test("a keeper that never starts says so while it records, counts what it drops, and Stop reports nothing kept", async () => {
    const h = await setup();
    await h.open(h.clock, {
      openOutbox: async () => {
        throw new Error("IndexedDB could not be opened");
      },
    });
    const session = h.session();
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    // Let the failed keeper start settle before more events and Stop arrive.
    await sleep(100);
    h.post({ type: "offscreen.event", event: click(2) });
    await until(
      () =>
        h
          .received("offscreen.status")
          .some((status) => status.capture.events?.dropped === 2),
      "both events counted as dropped",
    );
    expect(h.received("offscreen.status").at(-1)).toEqual({
      type: "offscreen.status",
      trajectoryId: session.trajectoryId,
      capture: {
        intelligence: "off",
        intelligenceReason:
          "The Recorder could not open its storage in this browser, so it keeps no new event of this recording.",
        events: { sent: 0, pending: 0, rejected: 0, dropped: 2 },
      },
    });

    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(
      () => h.received("offscreen.done").length === 1,
      "offscreen.done",
    );
    expect(h.received("offscreen.stopped")).toEqual([
      { type: "offscreen.stopped", recordingId: "rec-1", trajectoryIds: [] },
    ]);
    expect(h.received("offscreen.done")).toEqual([
      {
        type: "offscreen.done",
        recordingId: "rec-1",
        failed:
          "Nothing of this recording was kept: the Recorder could not open its storage in this browser. Try recording again.",
      },
    ]);
    const types = h.latest().map((message) => message.type);
    expect(types.indexOf("offscreen.stopped")).toBeLessThan(
      types.indexOf("offscreen.done"),
    );
  });

  test("a resumed recording whose keeper never starts keeps what it stored, parked, instead of reporting done", async () => {
    const h = await setup();
    await h.open(h.clock, {
      openOutbox: async () => {
        throw new Error("IndexedDB could not be opened");
      },
    });
    h.post({ type: "offscreen.resume", session: h.session() });
    await sleep(100);
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => h.received("offscreen.kept").length === 1, "kept");
    expect(h.received("offscreen.kept")).toEqual([
      {
        type: "offscreen.kept",
        recordingId: "rec-1",
        reason:
          "The Recorder could not open its storage in this browser, so it keeps no new event of this recording.",
        parked: true,
        events: 0,
      },
    ]);
    expect(h.received("offscreen.done")).toEqual([]);
  });

  test("Start over keeps the replaced recording, ended and linked to the one that replaces it, and reports it kept", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    await keeping(h, t, 3);
    const next = crypto.randomUUID();
    h.post({
      type: "offscreen.rotate",
      recordingId: "rec-2",
      trajectoryId: next,
    });
    await until(() => keptFor(h, "rec-1").length === 1, "rec-1 kept");
    expect(keptFor(h, "rec-1")).toEqual([
      {
        type: "offscreen.kept",
        recordingId: "rec-1",
        reason: KEPT_WITHOUT_DESTINATION,
        parked: true,
        events: 5,
      },
    ]);
    expect(await h.names(t)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "recording.restarted",
      "outcome",
    ]);
    expect((await h.values(t)).at(-2)).toMatchObject({
      nextTrajectoryId: next,
      nextRecordingId: "rec-2",
    });
    expect((await outcomes(h, t)).at(-1)).toMatchObject({
      phase: "failed",
      reason: "restarted",
    });

    // The new recording records on, kept in its own trajectory, which names the one it replaced.
    h.post({ type: "offscreen.event", event: click(2) });
    await keeping(h, next, 3);
    expect(await h.names(next)).toEqual([
      "recording.started",
      "outcome",
      "click",
    ]);
    expect((await h.values(next))[0]).toMatchObject({
      recordingId: "rec-2",
      previousTrajectoryId: t,
    });
    await until(
      () =>
        h
          .received("offscreen.status")
          .some((status) => status.trajectoryId === next),
      "the new recording's status",
    );
    // While it records, the new recording is not reported kept.
    expect(keptFor(h, "rec-2")).toEqual([]);

    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-2").length === 1, "rec-2 kept");
    expect(h.received("offscreen.stopped")).toEqual([
      {
        type: "offscreen.stopped",
        recordingId: "rec-2",
        trajectoryIds: [next],
      },
    ]);
    expect(h.received("offscreen.done")).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("a discarded recording's records leave the outbox, Start over's replaced one included", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    const next = crypto.randomUUID();
    h.post({
      type: "offscreen.rotate",
      recordingId: "rec-2",
      trajectoryId: next,
    });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-2").length === 1, "rec-2 kept");
    h.post({ type: "offscreen.discard", recordingIds: ["rec-1", "rec-2"] });
    await until(() => h.received("offscreen.done").length === 2, "both done");
    const outbox = await openOutbox(h.dbName);
    await until(
      async () => (await outbox.trajectories()).length === 0,
      "no trajectory record left",
    );
    expect(await outbox.getMeta(trajectoryMetaKey(t))).toBeUndefined();
    expect(await outbox.getMeta(trajectoryMetaKey(next))).toBeUndefined();
  });

  test("a recover for a recording whose records are gone keeps nothing, writes nothing back, and reports it done", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    h.post({
      type: "offscreen.recover",
      version: "0.1.0",
      drains: [h.drain(session)],
    });
    await until(() => h.received("offscreen.done").length === 1, "done");
    await sleep(30);
    expect(h.received("offscreen.done")).toEqual([
      { type: "offscreen.done", recordingId: "rec-1" },
    ]);
    expect(h.received("offscreen.kept")).toEqual([]);
    const outbox = await openOutbox(h.dbName);
    expect(await outbox.trajectories()).toEqual([]);
  });

  test("resume keeps on in the outbox the first document kept, above every seq it issued", async () => {
    const h = await setup();
    await h.open(virtualClock());
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    for (let i = 0; i < 5; i++)
      h.post({ type: "offscreen.event", event: click(i) });
    await keeping(h, t, 7);

    // The service worker restarted and found no document: a new one resumes the same session.
    await h.open(virtualClock(NEXT_START));
    h.post({ type: "offscreen.resume", session });
    h.post({ type: "offscreen.event", event: click(5) });
    await keeping(h, t, 8);
    expect(await h.names(t)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "click",
      "click",
      "click",
      "click",
      "click",
    ]);
    const seqs = (await h.pending(t)).map((entry) => entry.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  test("a second stop for an already stopped recording only re-posts stopped", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");

    // The service worker restarted mid-Stop and asks again.
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(
      () => h.received("offscreen.stopped").length === 2,
      "stopped again",
    );
    await sleep(50);
    expect(h.received("offscreen.stopped")).toEqual([
      { type: "offscreen.stopped", recordingId: "rec-1", trajectoryIds: [t] },
      { type: "offscreen.stopped", recordingId: "rec-1", trajectoryIds: [t] },
    ]);
    expect((await outcomes(h, t)).map((value) => value.phase)).toEqual([
      "started",
      "succeeded",
    ]);
    expect(keptFor(h, "rec-1")).toHaveLength(1);
  });

  test("a stopped recording is kept, and the next browser start's recover reports it kept again, as it was", async () => {
    const h = await setup();
    await h.open(virtualClock());
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    for (let i = 0; i < 3; i++)
      h.post({ type: "offscreen.event", event: click(i) });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");
    expect(keptFor(h, "rec-1")[0]).toMatchObject({ events: 6 });

    // The next browser start: a new document recovers the kept recording.
    await h.open(virtualClock(NEXT_START));
    h.post({
      type: "offscreen.recover",
      version: "0.1.0",
      drains: [h.drain(session)],
    });
    await until(() => keptFor(h, "rec-1").length === 2, "kept again");
    expect(keptFor(h, "rec-1")[1]).toEqual({
      type: "offscreen.kept",
      recordingId: "rec-1",
      reason: KEPT_WITHOUT_DESTINATION,
      parked: true,
      events: 6,
    });
    expect(h.received("offscreen.done")).toEqual([]);
    // Its outcome already said how it ended: nothing is added.
    expect(await h.names(t)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "click",
      "click",
      "outcome",
    ]);
    expect((await outcomes(h, t)).at(-1)).toMatchObject({
      phase: "succeeded",
    });
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("recover keeps a stopped recording as it was, and adds an interrupted outcome only to the one a quit cut short", async () => {
    const h = await setup();
    await h.open(virtualClock());
    const stopped = h.session({ recordingId: "rec-stopped" });
    h.post({ type: "offscreen.start", session: stopped });
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(
      () => keptFor(h, "rec-stopped").length === 1,
      "the stopped recording kept",
    );
    // Then the browser quit during the next recording.
    const interrupted = h.session({ recordingId: "rec-interrupted" });
    h.post({ type: "offscreen.start", session: interrupted });
    h.post({ type: "offscreen.event", event: click(2) });
    h.post({ type: "offscreen.event", event: click(3) });
    await keeping(h, interrupted.trajectoryId, 4);

    await h.open(virtualClock(NEXT_START));
    h.post({
      type: "offscreen.recover",
      version: "0.1.0",
      drains: [h.drain(stopped), h.drain(interrupted)],
    });
    await until(
      () =>
        keptFor(h, "rec-stopped").length === 2 &&
        keptFor(h, "rec-interrupted").length === 1,
      "both recordings kept",
    );
    expect(await h.names(stopped.trajectoryId)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "outcome",
    ]);
    expect(await h.names(interrupted.trajectoryId)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "click",
      "outcome",
    ]);
    expect(
      (await outcomes(h, stopped.trajectoryId)).map((value) => value.phase),
    ).toEqual(["started", "succeeded"]);
    expect((await outcomes(h, interrupted.trajectoryId)).at(-1)).toEqual(
      expect.objectContaining({
        workflow: "File the weekly report",
        phase: "failed",
        reason: "interrupted",
      }),
    );
    expect(keptFor(h, "rec-interrupted")[0]).toMatchObject({ events: 5 });
    expect(h.received("offscreen.done")).toEqual([]);
  });

  test("a recover for a recording this document already keeps leaves it to its keeper, which reports it kept again", async () => {
    // The service worker forgets what it knew of a drain when it asks for it again (the person connected again): without
    // a second offscreen.kept, the drain would look as if it were still on its way somewhere, for ever.
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");

    h.post({
      type: "offscreen.recover",
      version: "0.1.0",
      drains: [h.drain(session)],
    });
    await until(() => keptFor(h, "rec-1").length === 2, "kept again");
    await sleep(50);
    expect(keptFor(h, "rec-1")).toEqual([
      expect.objectContaining({ events: 4 }),
      {
        type: "offscreen.kept",
        recordingId: "rec-1",
        reason: KEPT_WITHOUT_DESTINATION,
        parked: true,
        events: 4,
      },
    ]);
    // The keeper that holds it goes on: no second keeper, no interrupted outcome, no done.
    expect((await outcomes(h, t)).map((value) => value.phase)).toEqual([
      "started",
      "succeeded",
    ]);
    expect(h.received("offscreen.done")).toEqual([]);
  });

  test("discard clears a recording's events, and is posted only for the person's own discard or disconnect", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");
    await h.clock.advance(30 * MINUTE);
    // Nothing was cleared on its own: the kept events wait for the person.
    expect(await h.pending(t)).toHaveLength(4);

    h.post({ type: "offscreen.discard", recordingIds: ["rec-1"] });
    await until(() => h.received("offscreen.done").length === 1, "done");
    expect(h.received("offscreen.done")).toEqual([
      { type: "offscreen.done", recordingId: "rec-1" },
    ]);
    expect(await h.pending(t)).toEqual([]);
    const outbox = await openOutbox(h.dbName);
    expect(await outbox.getMeta(trajectoryMetaKey(t))).toBeUndefined();
    expect(await outbox.trajectories()).not.toContain(t);
  });

  test("discarding a replaced recording's kept events leaves the recording that replaced it recording", async () => {
    const h = await setup();
    const first = h.session();
    await h.open();
    h.post({ type: "offscreen.start", session: first });
    h.post({ type: "offscreen.event", event: click(1) });
    await keeping(h, first.trajectoryId, 3);

    // Start over: the replaced recording is reported kept.
    const second = crypto.randomUUID();
    h.post({
      type: "offscreen.rotate",
      recordingId: "rec-2",
      trajectoryId: second,
    });
    await until(
      () => keptFor(h, "rec-1").length === 1,
      "the replaced recording kept",
    );
    await keeping(h, second, 2);

    h.post({ type: "offscreen.discard", recordingIds: ["rec-1"] });
    await until(
      () =>
        h
          .received("offscreen.done")
          .some((done) => done.recordingId === "rec-1"),
      "done for the discarded recording",
    );
    expect(await h.pending(first.trajectoryId)).toEqual([]);

    h.post({ type: "offscreen.event", event: click(2) });
    await until(
      async () => (await h.names(second)).includes("click"),
      "the new recording still recording",
    );
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-2").length === 1, "rec-2 kept");
    expect(await h.names(second)).toEqual([
      "recording.started",
      "outcome",
      "click",
      "outcome",
    ]);
    expect(
      h.received("offscreen.done").some((done) => done.recordingId === "rec-2"),
    ).toBe(false);
  });

  test("a disconnected port is reconnected, and what ends a recording's work is posted again with the last status", async () => {
    const h = await setup();
    // The outcome's write waits until the test lets it go, so what Stop reports comes while the service worker is away.
    let holding = false;
    const waiting: (() => void)[] = [];
    const held = async (): Promise<Outbox> => {
      const outbox = await openOutbox(h.dbName);
      return {
        ...outbox,
        async put(item, stepKey) {
          if (holding) await new Promise<void>((go) => waiting.push(go));
          return outbox.put(item, stepKey);
        },
      };
    };
    await h.open(h.clock, { openOutbox: held });
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    await keeping(h, t, 3);
    holding = true;
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => waiting.length === 1, "the outcome's write held");

    // The service worker restarts while the outcome is written: kept and stopped cannot be delivered yet.
    fake.restartServiceWorker();
    holding = false;
    for (const go of waiting.splice(0)) go();
    await keeping(h, t, 4);
    await sleep(30);
    const connects = () =>
      fake.calls.filter((call) => call === "runtime.connect").length;
    const before = connects();

    // The restarted worker has not registered its listener yet: the first attempt fails.
    await h.clock.advance(500);
    await until(() => connects() === before + 1, "the first reconnect attempt");
    await h.clock.advance(999);
    expect(connects()).toBe(before + 1);
    h.listen();
    await h.clock.advance(1);
    await until(
      () => (h.ports.at(-1)?.messages.length ?? 0) >= 4 && h.ports.length === 2,
      "the reconnected port's messages",
    );
    const resent = h.ports[1].messages;
    expect(resent[0]).toEqual({ type: "offscreen.ready" });
    // The status it last had, then what Stop reported while the port was down.
    expect(resent[1]).toEqual({
      type: "offscreen.status",
      capture: expect.objectContaining(KEPT_STATUS),
      trajectoryId: t,
    });
    expect(resent.slice(2)).toEqual(
      expect.arrayContaining([
        {
          type: "offscreen.kept",
          recordingId: "rec-1",
          reason: KEPT_WITHOUT_DESTINATION,
          parked: true,
          events: 4,
        },
        { type: "offscreen.stopped", recordingId: "rec-1", trajectoryIds: [t] },
      ]),
    );
    expect(h.received("offscreen.kept")).toHaveLength(1);
    expect(h.received("offscreen.stopped")).toHaveLength(1);
  });

  test("messages in, statuses out", async () => {
    const h = await setup();
    await h.open();
    expect(h.latest()[0]).toEqual({ type: "offscreen.ready" });
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    await keeping(h, t, 2);
    expect(h.received("offscreen.status")[0]).toEqual({
      type: "offscreen.status",
      trajectoryId: t,
      capture: {
        ...KEPT_STATUS,
        events: { sent: 0, pending: 0, rejected: 0, dropped: 0 },
      },
    });

    // Start over, then Stop.
    const next = crypto.randomUUID();
    h.post({
      type: "offscreen.rotate",
      recordingId: "rec-2",
      trajectoryId: next,
    });
    await until(() => keptFor(h, "rec-1").length === 1, "rec-1 kept");
    await keeping(h, next, 2);
    expect(h.received("offscreen.status").at(-1)).toMatchObject({
      trajectoryId: next,
      capture: KEPT_STATUS,
    });
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => keptFor(h, "rec-2").length === 1, "rec-2 kept");
    expect(h.received("offscreen.stopped")).toEqual([
      {
        type: "offscreen.stopped",
        recordingId: "rec-2",
        trajectoryIds: [next],
      },
    ]);
    // Every status says the recording is kept here; none says it streams, retries or was sent.
    for (const status of h.received("offscreen.status"))
      if (status.capture.intelligence !== undefined)
        expect(status.capture).toMatchObject(KEPT_STATUS);
    expect(
      h
        .received("offscreen.status")
        .every((status) => (status.capture.events?.sent ?? 0) === 0),
    ).toBe(true);
    expect(h.received("offscreen.done")).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });
});

describe("the recording's start", () => {
  test("recording.started and its started outcome are stamped when Record began, so they come before the recording's first page in time as in seq", async () => {
    // Every trajectory of the end-to-end run had its first page stamped 7 to 25 ms before recording.started. Run 5:
    // Record at .836, the service worker stamped the tab's page at .846 when it made the recording live, and the document
    // stamped the start when it got to it, at .857.
    const h = await setup();
    await h.open();
    const startedAt = h.clock.now() - 21;
    const session = h.session({ startedAt });
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({
      type: "offscreen.event",
      event: {
        type: "CUSTOM",
        name: "navigation",
        timestamp: startedAt + 10,
        value: {
          step: "navigate",
          from: "",
          to: "http://127.0.0.1:7420/orders/1043",
          navigationType: "start",
          frameId: 0,
          parentFrameId: -1,
        },
      },
    });
    await keeping(h, t, 3);
    const stored = await h.kept(t);
    expect(stored.map((event) => event.name)).toEqual([
      "recording.started",
      "outcome",
      "navigation",
    ]);
    expect(stored.map((event) => event.timestamp)).toEqual([
      startedAt,
      startedAt,
      startedAt + 10,
    ]);
  });
});

describe("voice", () => {
  /** A document whose voice listens through a fake speech recognition and microphone. */
  async function withVoice() {
    const h = await setup();
    const speech = fakeSpeech();
    const microphone = fakeMicrophone();
    await h.open(h.clock, {
      voice: {
        Recognition: speech.Recognition,
        getUserMedia: microphone.getUserMedia,
      },
    });
    const recognition = async (count = 1) => {
      await until(
        () => speech.instances.length >= count,
        "the speech recognition",
      );
      const found = speech.instances[count - 1];
      if (!found) throw new Error("no recognition");
      return found;
    };
    return { h, speech, microphone, recognition };
  }
  /** The voice states the service worker was told, each change once (the words heard update a state in place). */
  const voiceStates = (h: Harness) =>
    h
      .received("offscreen.status")
      .flatMap((status) =>
        status.capture.voice ? [status.capture.voice.state] : [],
      )
      .filter((state, index, all) => state !== all[index - 1]);
  const heardWords = (h: Harness) =>
    h
      .received("offscreen.status")
      .flatMap((status) => status.capture.voice?.heard ?? []);
  const spoken = async (h: Harness, trajectoryId: string) => {
    const names = await h.names(trajectoryId);
    return (await h.values(trajectoryId)).filter(
      (_, index) => names[index] === "transcript",
    );
  };

  test("each final phrase is a masked transcript event in the recording, in order with its other events, and Stop keeps the phrase in progress before the outcome", async () => {
    const { h, microphone, recognition } = await withVoice();
    const session = h.session({ voice: { language: "en-GB", muted: false } });
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    const listening = await recognition();
    expect(listening.lang).toBe("en-GB");
    expect(listening.track as unknown).toBe(microphone.tracks[0]);
    listening.begin();
    await keeping(h, t, 2);
    h.post({ type: "offscreen.event", event: click(1) });
    await until(
      async () => (await h.names(t)).includes("click"),
      "the first click",
    );
    listening.say([["my card number is 4242 4242 4242 4242", true]]);
    // The phrase goes through the service worker, which places it among its steps and sends it back.
    await until(
      async () => (await spoken(h, t)).length === 1,
      "the first phrase",
    );
    h.post({ type: "offscreen.event", event: click(2) });
    await until(
      async () =>
        (await h.names(t)).filter((name) => name === "click").length === 2,
      "the second click",
    );
    listening.say(
      [
        ["my card number is 4242 4242 4242 4242", true],
        [" now I press send", false],
      ],
      1,
    );
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => listening.stops === 1, "the recognition asked to stop");
    listening.say(
      [
        ["my card number is 4242 4242 4242 4242", true],
        [" now I press send", true],
      ],
      1,
    );
    listening.end();
    await until(() => keptFor(h, session.recordingId).length === 1, "kept");
    expect(
      (await h.names(t))
        .filter((name) => ["click", "transcript", "outcome"].includes(name))
        .slice(1),
    ).toEqual(["click", "transcript", "click", "transcript", "outcome"]);
    expect(await spoken(h, t)).toEqual([
      expect.objectContaining({
        text: "my card number is [redacted]",
        language: "en-GB",
      }),
      expect.objectContaining({ text: "now I press send" }),
    ]);
    expect(JSON.stringify(await h.kept(t))).not.toContain("4242");
    expect(microphone.tracks[0]?.readyState).toBe("ended");
    expect(voiceStates(h)).toEqual(["starting", "listening"]);
    expect(heardWords(h)).toEqual(["my card number is [redacted]"]);
    // The phrase finished after Stop went into the recording from here, so the service worker never placed it: it
    // hears of it with stopped, and counts it among the recording's phrases.
    expect(h.received("offscreen.stopped")).toEqual([
      {
        type: "offscreen.stopped",
        recordingId: session.recordingId,
        trajectoryIds: [t],
        phrases: 1,
      },
    ]);
  });

  test("a stop that is not the person's (Disconnect, a sign-out, the policy) ends the voice too and lets go of the microphone", async () => {
    for (const reason of ["disconnected", "signed-out"] as const) {
      const { h, microphone, recognition } = await withVoice();
      const session = h.session({
        recordingId: `rec-${reason}`,
        voice: { language: "en-US", muted: false },
      });
      h.post({ type: "offscreen.start", session });
      const listening = await recognition();
      listening.begin();
      h.post({ type: "offscreen.stop", outcome: "failed", reason });
      await until(() => listening.stops === 1, "the recognition asked to stop");
      listening.end();
      await until(
        () => microphone.tracks[0]?.readyState === "ended",
        "the microphone let go",
      );
      await until(
        () => h.received("offscreen.stopped").length === 1,
        "offscreen.stopped",
      );
    }
  });

  test("a stop the speech service never answers still ends the recording after the flush wait", async () => {
    const { h, microphone, recognition } = await withVoice();
    const session = h.session({ voice: { language: "en-US", muted: false } });
    h.post({ type: "offscreen.start", session });
    const listening = await recognition();
    listening.begin();
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => listening.stops === 1, "the recognition asked to stop");
    expect(h.received("offscreen.stopped")).toHaveLength(0);
    await h.clock.advance(1_500);
    await until(
      () => h.received("offscreen.stopped").length === 1,
      "offscreen.stopped",
    );
    expect(listening.aborts).toBe(1);
    expect(microphone.tracks[0]?.readyState).toBe("ended");
  });

  test("offscreen.voice mutes and unmutes the live recording's voice, and its states reach the service worker", async () => {
    const { h, microphone, recognition } = await withVoice();
    const session = h.session({ voice: { language: "en-US", muted: false } });
    h.post({ type: "offscreen.start", session });
    const first = await recognition();
    first.begin();
    h.post({ type: "offscreen.voice", muted: true });
    await until(() => first.stops === 1, "the recognition asked to stop");
    first.end();
    await until(
      () => microphone.tracks[0]?.readyState === "ended",
      "the microphone let go",
    );
    h.post({ type: "offscreen.voice", muted: false });
    const second = await recognition(2);
    second.begin();
    await until(() => voiceStates(h).at(-1) === "listening", "listening again");
    expect(voiceStates(h)).toEqual([
      "starting",
      "listening",
      "muted",
      "starting",
      "listening",
    ]);
    expect(microphone.constraints).toHaveLength(2);
  });

  test("a recording that starts muted opens no microphone, and a session without voice has none", async () => {
    const { h, microphone, speech } = await withVoice();
    h.post({
      type: "offscreen.start",
      session: h.session({ voice: { language: "en-US", muted: true } }),
    });
    await until(() => voiceStates(h).includes("muted"), "muted");
    h.post({
      type: "offscreen.start",
      session: h.session({ recordingId: "rec-2" }),
    });
    await sleep(30);
    expect(microphone.constraints).toHaveLength(0);
    expect(speech.instances).toHaveLength(0);
  });

  test("a value typed into a sensitive field is masked when it is spoken", async () => {
    const { h, recognition } = await withVoice();
    const session = h.session({ voice: { language: "en-US", muted: false } });
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({
      type: "offscreen.digests",
      digests: [new Bun.CryptoHasher("sha256").update("hunter2").digest("hex")],
    });
    const listening = await recognition();
    listening.begin();
    await keeping(h, t, 2);
    listening.say([["my password is hunter2", true]]);
    await until(
      async () => (await spoken(h, t)).length === 1,
      "the transcript",
    );
    expect((await spoken(h, t))[0]).toMatchObject({
      text: "my password is [redacted]",
    });
  });

  test("a Record that never went live and is discarded lets go of the microphone", async () => {
    const { h, microphone, recognition } = await withVoice();
    const session = h.session({ voice: { language: "en-US", muted: false } });
    h.post({ type: "offscreen.start", session });
    const listening = await recognition();
    listening.begin();
    h.post({ type: "offscreen.discard", recordingIds: [session.recordingId] });
    await until(() => listening.stops === 1, "the recognition asked to stop");
    listening.end();
    await until(
      () => microphone.tracks[0]?.readyState === "ended",
      "the microphone let go",
    );
  });
});

/*
 * Escouade (#32, #139): the document as production starts it (offscreen/index.ts), with nothing but its outbox and its
 * port. Nothing is asked of anyone and no socket opens, for a recording, a recording resumed after a service worker
 * restart, or a recording kept by an earlier version and recovered at a browser start: every one is kept here, events
 * and all, until the person discards it.
 */
describe("with no destination, as production starts the document", () => {
  test("a recording is kept, parked with the sentence that says why, and nothing is asked or opened", async () => {
    const h = await setup();
    await h.open();
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    await until(
      () =>
        h
          .received("offscreen.status")
          .some(
            (status) =>
              status.trajectoryId === t &&
              status.capture.intelligence === "parked" &&
              status.capture.intelligenceReason === KEPT_WITHOUT_DESTINATION,
          ),
      "parked with the sentence",
    );
    h.post({ type: "offscreen.stop", outcome: "succeeded" });
    await until(() => h.received("offscreen.kept").length > 0, "kept");
    expect(h.received("offscreen.kept")).toEqual([
      {
        type: "offscreen.kept",
        recordingId: session.recordingId,
        reason: KEPT_WITHOUT_DESTINATION,
        parked: true,
        events: 4,
      },
    ]);
    // An hour on, nothing has tried to send it: it is kept until the person discards it.
    await h.clock.advance(60 * MINUTE);
    expect(await h.pending(t)).toHaveLength(4);
    expect(h.received("offscreen.done")).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  /** Stores a trajectory as an earlier version kept it: its events in the outbox's own form, and its record. */
  async function storeAsEarlierVersion(
    h: Harness,
    trajectoryId: string,
    events: CapturedEvent[],
    meta: TrajectoryMeta,
    firstSeq: number,
  ): Promise<void> {
    const outbox = await openOutbox(h.dbName);
    let seq = firstSeq;
    for (const event of events) {
      const prepared = prepareOutboxEvent(event, seq, CLOCK_START);
      if (!prepared) throw new Error("an event too large to store");
      await outbox.put({ trajectoryId, seq, ...prepared });
      seq += 1;
    }
    await outbox.setMeta(trajectoryMetaKey(trajectoryId), meta);
  }

  const custom = (
    name: string,
    value: Record<string, JsonValue>,
  ): CapturedEvent => ({
    type: "CUSTOM",
    name,
    timestamp: 1_700_000_000_000,
    value,
  });

  test("a recording an earlier version kept, rolled over and stopped, is recovered as it was: its events stay, nothing is added or sent", async () => {
    const h = await setup();
    const session = h.session();
    const first = session.trajectoryId;
    const second = crypto.randomUUID();
    const record = {
      recordingId: session.recordingId,
      title: session.title,
      droppedPending: 0,
      stopped: true,
    };
    // A long recording an earlier version rolled over to a second trajectory, then stopped; its pass was refused, so
    // all of it waited in the outbox.
    await storeAsEarlierVersion(
      h,
      first,
      [
        custom("recording.started", {
          recordingId: session.recordingId,
          source: "openbot-recorder",
          version: "0.0.9",
        }),
        custom("outcome", { workflow: session.title, phase: "started" }),
        click(1),
      ],
      { ...record, pushed: 3, outcomeQueued: false, next: second },
      1,
    );
    await storeAsEarlierVersion(
      h,
      second,
      [
        click(2),
        custom("outcome", { workflow: session.title, phase: "succeeded" }),
      ],
      { ...record, pushed: 2, outcomeQueued: true },
      4,
    );

    // This version, at the next browser start.
    await h.open(virtualClock(NEXT_START));
    h.post({
      type: "offscreen.recover",
      version: "0.3.0",
      drains: [h.drain(session, { trajectoryIds: [first, second] })],
    });
    await until(() => keptFor(h, "rec-1").length === 1, "kept");
    await sleep(50);
    expect(keptFor(h, "rec-1")).toEqual([
      {
        type: "offscreen.kept",
        recordingId: "rec-1",
        reason: KEPT_WITHOUT_DESTINATION,
        parked: true,
        events: 5,
      },
    ]);
    expect(await h.names(first)).toEqual([
      "recording.started",
      "outcome",
      "click",
    ]);
    expect(await h.names(second)).toEqual(["click", "outcome"]);
    expect(h.received("offscreen.done")).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("a recording an earlier version had sent in full is done at once, and its record leaves the outbox", async () => {
    const h = await setup();
    const session = h.session();
    await storeAsEarlierVersion(
      h,
      session.trajectoryId,
      [],
      {
        recordingId: session.recordingId,
        title: session.title,
        pushed: 4,
        outcomeQueued: true,
        droppedPending: 0,
        stopped: true,
        closed: true,
      },
      1,
    );
    await h.open(virtualClock(NEXT_START));
    h.post({
      type: "offscreen.recover",
      version: "0.3.0",
      drains: [h.drain(session)],
    });
    await until(() => h.received("offscreen.done").length === 1, "done");
    expect(h.received("offscreen.done")).toEqual([
      { type: "offscreen.done", recordingId: "rec-1" },
    ]);
    expect(h.received("offscreen.kept")).toEqual([]);
    const outbox = await openOutbox(h.dbName);
    expect(await outbox.trajectories()).toEqual([]);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });

  test("a recording resumed after the service worker restarted is kept too, and asks no one", async () => {
    const h = await setup();
    await h.open(virtualClock());
    const session = h.session();
    const t = session.trajectoryId;
    h.post({ type: "offscreen.start", session });
    h.post({ type: "offscreen.event", event: click(1) });
    await keeping(h, t, 3);

    await h.open(virtualClock(NEXT_START));
    h.post({ type: "offscreen.resume", session });
    await until(
      () =>
        h.ports[1]?.messages.some(
          (message) =>
            message.type === "offscreen.status" &&
            message.trajectoryId === t &&
            message.capture.intelligenceReason === KEPT_WITHOUT_DESTINATION,
        ) === true,
      "parked with the sentence",
    );
    await sleep(50);
    expect(await h.pending(t)).toHaveLength(3);
    expect(network).toEqual({ fetches: [], sockets: [] });
  });
});
