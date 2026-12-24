import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { BotPausedError } from "../src/agents/lifecycle";
import { createBotLifecycleRoutes } from "../src/agents/lifecycle-routes";
import { createWakeUpRunner, type WakeUpPayload } from "../src/agents/wake-up";
import type { AuditEventInput } from "../src/audit";
import type { Inscription } from "../src/trace-obligatoire";

const ACTOR = { id: "u1", email: "person@openbot.test", role: "user" } as const;

function app(options: { auditFails?: boolean } = {}) {
  const rows: AuditEventInput[] = [];
  const calls: string[] = [];
  const state = { paused: false, notify: "all" as string };
  const services = {
    lifecycle: {
      get: async () => ({
        agentId: "bot-1",
        paused: state.paused,
        pausedAt: null,
        notify: state.notify,
      }),
      pause: async (owner: string) => {
        calls.push(`pause:${owner}`);
        state.paused = true;
        return 2;
      },
      // Escouade (#549) : comme le vrai magasin, la trace s'inscrit avant que le changement tienne.
      resume: async (_o: string, _a: string, inscrire?: Inscription) => {
        await inscrire?.({} as never, undefined);
        state.paused = false;
      },
      setNotify: async (
        _o: string,
        _a: string,
        notify: string,
        inscrire?: Inscription,
      ) => {
        await inscrire?.({} as never, undefined);
        state.notify = notify;
      },
      pausedFor: async () => (state.paused ? ["bot-1"] : []),
      notifyFor: async () => ({}),
      routing: async () => ({
        progress: "all",
        decision: "all",
        question: "all",
      }),
      setRouting: async () => {},
    },
    reset: {
      plan: async () => ({ conversations: 3 }),
      execute: async (
        actor: { id: string },
        _agentId: string,
        inscrire?: Inscription<{ conversations: number }>,
      ) => {
        const plan = { conversations: 3 };
        await inscrire?.({} as never, plan);
        calls.push(`reset:${actor.id}`);
        return plan;
      },
    },
    activity: {
      forBot: async () => ({ inProgress: [], scheduled: [], completed: [] }),
      stopHandoff: async (_o: string, _a: string, key: string) =>
        key === "hop-1" ? { key, toBotId: "bot-2" } : null,
      attention: async () => [
        {
          agentId: "bot-1",
          questions: 1,
          approvals: 0,
          handoffs: 0,
          unread: 2,
          items: 3,
        },
        {
          agentId: "hidden-bot",
          questions: 4,
          approvals: 0,
          handoffs: 0,
          unread: 0,
          items: 1,
        },
      ],
      lastPing: async () => "ping-7",
      waitingIn: async () =>
        new Map([
          ["bot-1", "channel-asking"],
          ["hidden-bot", "channel-hidden"],
        ]),
    },
    tasks: {
      counts: async () => [
        { agentId: "bot-1", needsInput: 1, ready: 2, failed: 0 },
        { agentId: "bot-2", needsInput: 0, ready: 0, failed: 0 },
        { agentId: "hidden-bot", needsInput: 1, ready: 0, failed: 0 },
      ],
    },
    wakeUps: { cancel: async () => true },
    profiles: {
      get: async (_actor: unknown, id: string) =>
        id === "bot-1" ? { id: "bot-1", name: "Sales" } : null,
    },
    auditStore: {
      insert: async (event: AuditEventInput) => {
        if (options.auditFails) throw new Error("registre indisponible");
        rows.push(event);
      },
    },
  } as never;
  const requireUser = async (
    context: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>,
  ) => {
    context.set("actor", ACTOR);
    await next();
  };
  const hono = new Hono().route(
    "/api/bots",
    createBotLifecycleRoutes(services, requireUser as never),
  );
  return { rows, calls, hono, state };
}

const post = (body?: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("Bot lifecycle routes", () => {
  /*
   * Escouade (#549, décision du 10 décembre 2026) : la pause est un geste d'arrêt. Une ligne que le
   * registre refuse ne l'empêche pas : la pause est faite, la réponse le dit, et l'échec part au
   * journal du serveur. Reprendre, choisir ses notifications et réinitialiser sont des changements :
   * le registre en panne les refuse (503 `audit.write_failed`), et rien n'est fait.
   */
  test("a pause the trail cannot record is still made, and the failure goes to the server log", async () => {
    const { hono, state, calls } = app({ auditFails: true });
    const errors: string[] = [];
    const realError = console.error;
    console.error = (line: string) => errors.push(line);
    try {
      const paused = await hono.request(
        "http://t/api/bots/bot-1/pause",
        post(),
      );
      expect(paused.status).toBe(200);
    } finally {
      console.error = realError;
    }
    expect(state.paused).toBe(true);
    expect(calls).toContain("pause:u1");
    expect(errors.join("\n")).toContain("bot-audit-write-failed");
  });

  test("a resume, a notification choice or a reset the trail cannot record is not made: 503 audit.write_failed", async () => {
    const { hono, state, calls } = app({ auditFails: true });
    state.paused = true;
    const realError = console.error;
    console.error = () => undefined;
    try {
      for (const [path, init] of [
        ["resume", post()],
        [
          "notifications",
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ notify: "none" }),
          },
        ],
        ["reset", post({ confirm: true })],
      ] as const) {
        const response = await hono.request(
          `http://t/api/bots/bot-1/${path}`,
          init,
        );
        expect(response.status).toBe(503);
        expect(((await response.json()) as { code: string }).code).toBe(
          "audit.write_failed",
        );
      }
    } finally {
      console.error = realError;
    }
    expect(state.paused).toBe(true);
    expect(state.notify).toBe("all");
    expect(calls).not.toContain("reset:u1");
  });

  test("pause and resume act for the caller and are audited", async () => {
    const { rows, calls, hono } = app();
    const paused = await hono.request("http://t/api/bots/bot-1/pause", post());
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({
      lifecycle: { paused: true },
      stoppedTurns: 2,
    });
    expect(calls).toEqual(["pause:u1"]);
    await hono.request("http://t/api/bots/bot-1/resume", post());
    expect(rows.map((row) => row.eventType)).toEqual([
      "bot.paused",
      "bot.resumed",
    ]);
    expect(rows[0]?.payload.stoppedTurns).toBe(2);
  });

  test("a Bot the caller cannot reach is not found, and nothing happens", async () => {
    const { rows, calls, hono } = app();
    const response = await hono.request(
      "http://t/api/bots/someone-elses/pause",
      post(),
    );
    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
    expect(rows).toEqual([]);
  });

  test("reset shows its notice first and refuses without an explicit confirm", async () => {
    const { rows, calls, hono } = app();
    const notice = await hono.request("http://t/api/bots/bot-1/reset");
    expect(await notice.json()).toEqual({ plan: { conversations: 3 } });
    const refused = await hono.request(
      "http://t/api/bots/bot-1/reset",
      post({}),
    );
    expect(refused.status).toBe(400);
    expect(calls).toEqual([]);
    const done = await hono.request(
      "http://t/api/bots/bot-1/reset",
      post({ confirm: true }),
    );
    expect(done.status).toBe(200);
    expect(calls).toEqual(["reset:u1"]);
    expect(rows[0]?.eventType).toBe("bot.reset");
  });

  test("notification preference is validated and audited", async () => {
    const { rows, hono } = app();
    const bad = await hono.request("http://t/api/bots/bot-1/notifications", {
      ...post({ notify: "loud" }),
      method: "PUT",
    });
    expect(bad.status).toBe(400);
    const good = await hono.request("http://t/api/bots/bot-1/notifications", {
      ...post({ notify: "needs_input" }),
      method: "PUT",
    });
    expect(await good.json()).toMatchObject({
      lifecycle: { notify: "needs_input" },
    });
    expect(rows[0]?.eventType).toBe("bot.notifications_changed");
  });

  test("attention lists only Bots the caller can still reach", async () => {
    const { hono } = app();
    const response = await hono.request("http://t/api/bots/attention");
    const { bots } = (await response.json()) as { bots: { agentId: string }[] };
    expect(bots.map((row) => row.agentId)).toEqual(["bot-1"]);
  });

  test("attention carries each Bot's open items and the tasks that need the person, and the newest ping", async () => {
    const { hono } = app();
    const response = await hono.request("http://t/api/bots/attention");
    expect(await response.json()).toEqual({
      bots: [
        {
          agentId: "bot-1",
          name: "Sales",
          questions: 1,
          approvals: 0,
          handoffs: 0,
          unread: 2,
          paused: false,
          notify: "all",
          items: 3,
          tasks: { needsInput: 1, ready: 2, failed: 0 },
          waitingIn: "channel-asking",
        },
      ],
      lastPingId: "ping-7",
    });
  });

  test("stopping a delegated task is audited; an unknown one is a 404", async () => {
    const { rows, hono } = app();
    const missing = await hono.request(
      "http://t/api/bots/bot-1/activity/handoffs/stop",
      post({ id: "nope" }),
    );
    expect(missing.status).toBe(404);
    // Escouade (#955) : la phrase d'avant, et le code que l'interface traduit.
    expect(await missing.json()).toEqual({
      error: "That delegated task is not running or queued.",
      code: "handoff.not_stoppable",
      params: {},
    });
    const unnamed = await hono.request(
      "http://t/api/bots/bot-1/activity/handoffs/stop",
      post({}),
    );
    expect(unnamed.status).toBe(400);
    expect(await unnamed.json()).toEqual({
      error: "Which delegated task?",
      code: "request.invalid",
      params: {},
    });
    const stopped = await hono.request(
      "http://t/api/bots/bot-1/activity/handoffs/stop",
      post({ id: "hop-1" }),
    );
    expect(stopped.status).toBe(200);
    expect(rows[0]).toMatchObject({
      eventType: "bot.handoff_stopped",
      payload: { hop: "hop-1", to: "bot-2" },
    });
  });
});

describe("follow-up runner", () => {
  const payload: WakeUpPayload = {
    ownerUserId: "u1",
    agentId: "bot-1",
    reason: "check the build",
    dueAt: new Date().toISOString(),
    scheduledAt: new Date().toISOString(),
  };
  function runner(runTurn: () => Promise<{ replyText: string }>) {
    const settled: string[] = [];
    const said: string[] = [];
    const notified: string[] = [];
    const instructions: string[] = [];
    const wake = createWakeUpRunner({
      queue: {
        claim: async () => [
          { kind: "bot.wakeup", key: "w1", payload, attempts: 1 },
        ],
        finish: async () => true,
        purge: async () => 0,
      },
      store: {
        settle: async (_id: string, outcome: { status: string }) =>
          void settled.push(outcome.status),
      } as never,
      owner: "replica",
      actorFor: async (id) => ({ id, role: "user" }),
      channels: {
        get: async () => null,
        direct: async () => ({
          id: "c1",
          threadId: "t1",
          name: "",
          agentIds: [],
          active: true,
          lastMessageAt: null,
        }),
        recordActivity: async (_a, _c, activity) =>
          void said.push(activity.text),
      },
      runTurn: async (input) => {
        instructions.push(input.instruction);
        return runTurn();
      },
      notify: async (_scope, input) => void notified.push(input.text),
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
    });
    return { wake, settled, said, notified, instructions };
  }

  test("a due follow-up runs one turn in the person's conversation and tells them", async () => {
    const { wake, settled, said, notified, instructions } = runner(
      async () => ({
        replyText: "The build is green.",
      }),
    );
    expect(await wake.sweep()).toEqual({ ran: ["w1"], skipped: [] });
    expect(instructions[0]).toContain("check the build");
    expect(said).toEqual(["The build is green."]);
    expect(notified).toEqual(["The build is green."]);
    expect(settled).toEqual(["succeeded"]);
  });

  test("a paused Bot's follow-up is skipped and nothing is said", async () => {
    const { wake, settled, said, notified } = runner(async () => {
      throw new BotPausedError();
    });
    expect(await wake.sweep()).toEqual({ ran: [], skipped: ["w1"] });
    expect(settled).toEqual(["skipped"]);
    expect(said).toEqual([]);
    expect(notified).toEqual([]);
  });

  test("a failed turn is recorded once and never retried", async () => {
    const { wake, settled } = runner(async () => {
      throw new Error("model refused");
    });
    await wake.sweep();
    expect(settled).toEqual(["failed"]);
  });
});
