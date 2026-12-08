// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  createLocalThreadLock,
  createLocalThreadPlatform,
  serverRunnerView,
  ThreadBusyError,
  ThreadLockLostError,
  ThreadLocks,
  ThreadOwnedElsewhereError,
  toThreadMessage,
} from "../src/runtime/local-thread-platform";

const ids = () => ({
  threadId: `t-${randomUUID()}`,
  runId: `r-${randomUUID()}`,
  userId: `u-${randomUUID()}`,
  agentId: "general",
});

describe("verrou local des conversations", () => {
  test("un seul run à la fois par conversation ; le même run peut reprendre son verrou", () => {
    const locks = new ThreadLocks();
    const run = ids();
    expect(locks.acquire(run)).toEqual({
      threadId: run.threadId,
      runId: run.runId,
    });
    expect(locks.acquire(run).runId).toBe(run.runId);
    expect(() => locks.acquire({ ...run, runId: "un-autre" })).toThrow(
      ThreadBusyError,
    );
    expect(locks.blocks(run.threadId, "un-autre")).toBe(true);
    expect(locks.blocks(run.threadId, run.runId)).toBe(false);
    expect(locks.ownerOf(run.threadId)).toBe(run.userId);

    locks.release({ threadId: run.threadId, runId: "un-autre" });
    expect(locks.blocks(run.threadId, "un-autre")).toBe(true);
    locks.release(run);
    expect(locks.blocks(run.threadId, "un-autre")).toBe(false);
  });

  test("un verrou non renouvelé expire, et son run l'apprend au renouvellement", () => {
    let now = 1_000_000;
    const locks = new ThreadLocks({ now: () => now });
    const run = ids();
    locks.acquire({ ...run, ttlSeconds: 10 });
    now += 5_000;
    locks.renew({ ...run, ttlSeconds: 10 });
    now += 9_000;
    expect(locks.blocks(run.threadId, "un-autre")).toBe(true);
    now += 2_000;
    expect(locks.blocks(run.threadId, "un-autre")).toBe(false);
    expect(() => locks.renew({ ...run, ttlSeconds: 10 })).toThrow(
      ThreadLockLostError,
    );
    const next = { ...run, runId: "suivant" };
    expect(locks.acquire(next).runId).toBe("suivant");
  });

  test("une conversation déjà en cours dans le runtime refuse le verrou", () => {
    const locks = new ThreadLocks();
    const run = ids();
    const store = ɵGLOBAL_STORE.getOrCreate(run.threadId, run.userId);
    store.isRunning = true;
    store.currentRunId = "run-du-navigateur";
    try {
      expect(() => locks.acquire(run)).toThrow(ThreadBusyError);
    } finally {
      store.isRunning = false;
      store.currentRunId = null;
    }
    expect(locks.acquire(run).runId).toBe(run.runId);
  });

  test("la conversation d'une autre personne est refusée", () => {
    const locks = new ThreadLocks();
    const run = ids();
    ɵGLOBAL_STORE.getOrCreate(run.threadId, "quelqu-un-d-autre");
    expect(() => locks.acquire(run)).toThrow(ThreadOwnedElsewhereError);
  });

  test("le verrou des relais rend null pour une conversation occupée, et signale l'activité", async () => {
    const locks = new ThreadLocks();
    const busy: boolean[] = [];
    const lock = createLocalThreadLock({
      locks,
      onRunBusy: ({ busy: value }) => busy.push(value),
    });
    const run = ids();
    expect(await lock.acquire(run)).toEqual({ runId: run.runId });
    expect(await lock.acquire({ ...run, runId: "autre" })).toBeNull();
    await lock.renew(run);
    await lock.release(run);
    expect(busy).toEqual([true, false]);
    expect(await lock.acquire({ ...run, runId: "autre" })).toEqual({
      runId: "autre",
    });
  });
});

describe("face plateforme locale", () => {
  test("relit les messages du runner au format d'Intelligence, pour leur seul propriétaire", async () => {
    const locks = new ThreadLocks();
    const seen: { threadId: string; ownerId?: string }[] = [];
    const message: Message = {
      id: "m1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "lire", arguments: '{"a":1}' },
        },
      ],
    };
    const platform = createLocalThreadPlatform({
      locks,
      getThreadMessages: (threadId, scope) => {
        seen.push({ threadId, ownerId: scope?.ownerId });
        return [message];
      },
    });
    const read = await platform.getThreadMessages({
      threadId: "t",
      userId: "u",
    });
    expect(seen).toEqual([{ threadId: "t", ownerId: "u" }]);
    expect(read.messages).toEqual([
      {
        id: "m1",
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "lire", args: '{"a":1}' }],
      },
    ]);
    expect("ɵrecordRunStop" in platform).toBe(false);
  });

  test("getOrCreateThread refuse la conversation d'un autre", async () => {
    const run = ids();
    const platform = createLocalThreadPlatform({
      locks: new ThreadLocks(),
      getThreadMessages: () => [],
    });
    expect((await platform.getOrCreateThread(run)).thread.id).toBe(
      run.threadId,
    );
    ɵGLOBAL_STORE.getOrCreate(run.threadId, "autre-personne");
    await expect(platform.getOrCreateThread(run)).rejects.toBeInstanceOf(
      ThreadOwnedElsewhereError,
    );
  });

  test("toThreadMessage garde l'identifiant d'appel d'un résultat d'outil", () => {
    expect(
      toThreadMessage({
        id: "m2",
        role: "tool",
        content: "ok",
        toolCallId: "c1",
      }),
    ).toEqual({ id: "m2", role: "tool", content: "ok", toolCallId: "c1" });
  });
});

describe("vue serveur du runner", () => {
  test("donne au run et à l'arrêt le propriétaire du verrou", async () => {
    const locks = new ThreadLocks();
    const calls: { kind: string; ownerId?: string }[] = [];
    const view = serverRunnerView({
      locks,
      run: (request) => {
        calls.push({ kind: "run", ownerId: request.ownerId });
        return { subscribe: () => undefined };
      },
      stop: async (request) => {
        calls.push({ kind: "stop", ownerId: request.ownerId });
        return true;
      },
    });
    const run = ids();
    locks.acquire(run);
    view.run({
      threadId: run.threadId,
      agent: {} as never,
      input: { runId: run.runId } as never,
    });
    await view.stop({ threadId: run.threadId, runId: run.runId });
    expect(calls).toEqual([
      { kind: "run", ownerId: run.userId },
      { kind: "stop", ownerId: run.userId },
    ]);
  });
});
