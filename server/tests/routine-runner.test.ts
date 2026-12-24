import { describe, expect, test } from "bun:test";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import {
  type TurnRunner,
  TurnStoppedError,
  TurnTimedOutError,
} from "@openbot/toolkit/run-turn";
import type { AgentActor } from "../src/agents/profile-types";
import { type AuditEventInput, DEPLOYMENT_INITIATOR } from "../src/audit";
import type {
  AgentChannel,
  ChannelActivity,
  ChannelStore,
} from "../src/channels/routes";
import { TourRefuseParLeBudget } from "../src/consommation/budget";
import type { Ecart } from "../src/people/ecart";
import { createRoutineRunner } from "../src/routines/runner";
import type {
  RoutineRunContext,
  RoutineRunOutcome,
  RoutineStore,
} from "../src/routines/store";

/**
 * A routine's turn with nobody's browser open, asserted without a database and without a model.
 *
 * The runner is the one place a headless firing does what a browser normally does — record the
 * reply as channel activity — so what is under test is the sequence and the counts: exactly one
 * activity per successful turn, exactly one run row closed, and the fatigue rule speaking once and
 * then shutting up. `runTurn` is injected, which is why nothing here dials a model, and the store
 * halves are recording stubs, which is why nothing here needs Postgres.
 *
 * The person-facing half of RoutineStore throws on contact: the runner acts as the owner but is not
 * the owner asking a question, and reaching for `create` or `listFor` from here would be a bug that
 * a test asserting only outcomes would not see.
 */

const OWNER: AgentActor = { id: "user_owner", role: "user" };

const CONTEXT: RoutineRunContext = {
  routineId: "routine_1",
  ownerUserId: "user_owner",
  agentId: "bot_helper",
  channelId: "channel_1",
  instruction: "Post the standup summary.",
};

const CHANNEL: AgentChannel = {
  id: "channel_1",
  name: "Standup",
  agentIds: ["bot_helper"],
  threadId: "thread_owner_channel_1",
  active: true,
};

const RUN_ID = "routine_run_1";

type Recorded = {
  finished: { runId: string; status: RoutineRunOutcome; error?: string }[];
  activity: {
    actor: AgentActor;
    channelId: string;
    activity: ChannelActivity;
  }[];
  enabled: { ownerUserId: string; id: string; enabled: boolean }[];
  turns: Parameters<TurnRunner>[0][];
  /** Each busy signal, with how many run rows had been closed when it was sent. */
  busy: { threadId: string; busy: boolean; finishedBefore: number }[];
  /** Escouade (#743) : les tours retirés sans dire « a fini » à la place d'un autre. */
  retires: { threadId: string; turn: string }[];
  /** Escouade (#603) : les lignes du registre. */
  audit: AuditEventInput[];
};

function unreachable(method: string): never {
  throw new Error(`the runner must not call ${method}`);
}

function harness(options: {
  context?: RoutineRunContext | null;
  channel?: AgentChannel | null;
  failures?: number;
  runTurn?: TurnRunner;
  recordActivity?: () => Promise<void>;
  signalBusy?: () => Promise<void>;
  /** Escouade (#645) : la réponse de la vérification de la personne. Aucune, par défaut. */
  ecart?: Ecart | null;
  /** Escouade (#645) : la vérification lève cette erreur (une panne de la base). */
  ecartLeve?: Error;
  /** Escouade (#645) : qui la vérification a lu, dans l'ordre. */
  ecartsLus?: string[];
}) {
  const recorded: Recorded = {
    finished: [],
    activity: [],
    enabled: [],
    turns: [],
    busy: [],
    retires: [],
    audit: [],
  };

  const routineStore: RoutineStore = {
    create: () => unreachable("create"),
    conversationFor: () => unreachable("conversationFor"),
    linkGoal: () => unreachable("linkGoal"),
    pauseForGroup: () => unreachable("pauseForGroup"),
    startManualRun: () => unreachable("startManualRun"),
    listRuns: () => unreachable("listRuns"),
    routineForFiring: () => unreachable("routineForFiring"),
    reapAbandonedRuns: () => unreachable("reapAbandonedRuns"),
    recordSweep: () => unreachable("recordSweep"),
    lastSweptAt: () => unreachable("lastSweptAt"),
    markUnschedulable: () => unreachable("markUnschedulable"),
    listFor: () => unreachable("listFor"),
    update: () => unreachable("update"),
    remove: () => unreachable("remove"),
    dueRoutines: () => unreachable("dueRoutines"),
    advanceNextRun: () => unreachable("advanceNextRun"),
    insertRun: () => unreachable("insertRun"),

    async runContext(runId) {
      expect(runId).toBe(RUN_ID);
      return options.context === undefined ? CONTEXT : options.context;
    },
    async finishRun(runId, status, error) {
      recorded.finished.push({ runId, status, error });
    },
    async consecutiveFailures(routineId) {
      expect(routineId).toBe(CONTEXT.routineId);
      // Read AFTER the failure is on the row, or the tenth failure reads as the ninth: hoisting
      // this read above `finishRun` in the runner would keep every other assertion here green.
      expect(recorded.finished).toHaveLength(1);
      expect(recorded.finished[0]).toMatchObject({
        runId: RUN_ID,
        status: "failed",
      });
      return options.failures ?? 0;
    },
    async setEnabled(ownerUserId, id, enabled) {
      recorded.enabled.push({ ownerUserId, id, enabled });
    },
  };

  const channelStore: ChannelStore = {
    create: () => unreachable("channels.create"),
    list: () => unreachable("channels.list"),
    colleagues: () => unreachable("channels.colleagues"),
    setColleaguePinned: () => unreachable("channels.setColleaguePinned"),
    setPinned: () => unreachable("channels.setPinned"),
    markRead: () => unreachable("channels.markRead"),
    rename: () => unreachable("channels.rename"),
    softDelete: () => unreachable("channels.softDelete"),
    direct: () => unreachable("channels.direct"),
    // Escouade (#505) : une tâche programmée ne déplace jamais le sujet en cours.
    currentSubject: () => unreachable("channels.currentSubject"),
    markCurrentSubject: () => unreachable("channels.markCurrentSubject"),
    subjectPointer: () => unreachable("channels.subjectPointer"),
    restoreCurrentSubject: () => unreachable("channels.restoreCurrentSubject"),
    signalChannelBusy: () => unreachable("channels.signalChannelBusy"),
    signalWork: () => unreachable("channels.signalWork"),
    workIn: () => unreachable("channels.workIn"),

    async get(actor, channelId) {
      expect(actor).toEqual(OWNER);
      expect(channelId).toBe(CONTEXT.channelId);
      return options.channel === undefined ? CHANNEL : options.channel;
    },
    async recordActivity(actor, channelId, activity) {
      recorded.activity.push({ actor, channelId, activity });
      if (options.recordActivity) await options.recordActivity();
    },
    async signalBusy(threadId, busy) {
      recorded.busy.push({
        threadId,
        busy,
        finishedBefore: recorded.finished.length,
      });
      if (options.signalBusy) await options.signalBusy();
    },
  };

  const runTurn: TurnRunner = async (input) => {
    recorded.turns.push(input);
    if (options.runTurn) return await options.runTurn(input);
    return { replyText: "Three people are blocked." };
  };

  return {
    recorded,
    runner: createRoutineRunner({
      retirerLeTour: async (threadId, turn) => {
        recorded.retires.push({ threadId, turn });
      },
      routineStore,
      channelStore,
      runTurn,
      auditStore: {
        async insert(event) {
          recorded.audit.push(event);
        },
      },
      async ecart(userId) {
        options.ecartsLus?.push(userId);
        if (options.ecartLeve) throw options.ecartLeve;
        return options.ecart ?? null;
      },
    }),
  };
}

const throwingTurn: TurnRunner = async () => {
  throw new Error("the model refused");
};

describe("createRoutineRunner", () => {
  test("runs the owner's thread and records the reply exactly once", async () => {
    const { runner, recorded } = harness({});

    await runner.run(RUN_ID);

    expect(recorded.turns).toEqual([
      {
        ownerUserId: CONTEXT.ownerUserId,
        // Carried so the turn's audit rows say a routine ran this, not that the owner did.
        routineId: CONTEXT.routineId,
        telemetry: {
          trigger: "routine",
          surface: "unknown",
          rootTaskId: RUN_ID,
        },
        agentId: CONTEXT.agentId,
        threadId: CHANNEL.threadId,
        instruction: CONTEXT.instruction,
      },
    ]);
    // The count, not merely that one happened: a second record would ring a second unread dot.
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.actor).toEqual(OWNER);
    expect(recorded.activity[0]?.channelId).toBe(CONTEXT.channelId);
    expect(recorded.activity[0]?.activity.text).toBe(
      "Three people are blocked.",
    );
    expect(recorded.activity[0]?.activity.agentId).toBe(CONTEXT.agentId);
    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "succeeded", error: undefined },
    ]);
    expect(recorded.enabled).toEqual([]);
  });

  test("records a thrown turn as a failure carrying its message", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "failed", error: "the model refused" },
    ]);
  });

  test("says so once on the first failure after a success", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine failed: the model refused",
    );
    expect(recorded.activity[0]?.activity.agentId).toBe(CONTEXT.agentId);
    expect(recorded.enabled).toEqual([]);
  });

  test("says nothing on the second consecutive failure", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 2,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toEqual([]);
    expect(recorded.enabled).toEqual([]);
    expect(recorded.finished).toHaveLength(1);
  });

  test("switches the routine off after ten consecutive failures", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 10,
    });

    await runner.run(RUN_ID);

    expect(recorded.enabled).toEqual([
      {
        ownerUserId: CONTEXT.ownerUserId,
        id: CONTEXT.routineId,
        enabled: false,
      },
    ]);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.",
    );
  });

  // #69 : une tâche n'est pas coupée parce que sa personne a atteint son plafond de jetons du jour.
  test("skips a firing over its person's token budget, which the fatigue rule never counts", async () => {
    const sentence =
      "Vous avez atteint votre plafond de 1 000 jetons sur 24 heures glissantes (1 000 consommés) : ce tour n'a pas été lancé.";
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new TourRefuseParLeBudget(sentence);
      },
      failures: 10,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "skipped", error: sentence },
    ]);
    expect(recorded.enabled).toEqual([]);
    expect(recorded.activity).toEqual([]);
  });

  /*
   * Escouade (#603) : arrêtée par une personne, une routine n'a pas échoué. Sautée, sans rien dire
   * dans la conversation, et la règle de fatigue ne la compte pas : `failures: 10` l'éteindrait si
   * elle était comptée. Le registre dit l'arrêt.
   */
  test("skips a firing whose turn a person stopped, says nothing and records the stop", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new TurnStoppedError("The turn was stopped.", "person");
      },
      failures: 10,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "skipped",
        error: "The turn was stopped, so the routine did not finish.",
      },
    ]);
    expect(recorded.enabled).toEqual([]);
    expect(recorded.activity).toEqual([]);
    expect(recorded.audit).toEqual([
      {
        eventType: "agent.turn_stopped",
        targetType: "agent",
        targetId: CONTEXT.agentId,
        actorUserId: CONTEXT.ownerUserId,
        payload: {
          bot: CONTEXT.agentId,
          stoppedBy: "person",
          work: "routine",
          thread: CHANNEL.threadId,
          ref: RUN_ID,
        },
      },
    ]);
  });

  /*
   * Escouade (#603, revue de la PR 616) : arrêtée par son délai, une routine a échoué pour la règle
   * de fatigue, comme avant #603. Le tour a tourné tout son délai, et le refera à chaque passage :
   * sans la règle, une routine qui dépasse toujours son délai tournait sans fin, sans que personne
   * en soit averti. Rien n'est relancé, et le registre dit l'arrêt.
   */
  test("counts a firing whose turn reached its time limit as a failure, said on the first one", async () => {
    let turns = 0;
    const { runner, recorded } = harness({
      runTurn: async () => {
        turns += 1;
        throw new TurnTimedOutError(
          "The routine's turn was stopped after 600s.",
        );
      },
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(turns).toBe(1);
    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error:
          "The turn reached its time limit and was stopped, so the routine did not finish.",
      },
    ]);
    expect(recorded.activity.map((line) => line.activity.text)).toEqual([
      "This routine failed: The turn reached its time limit and was stopped, so the routine did not finish.",
    ]);
    expect(recorded.enabled).toEqual([]);
    expect(recorded.audit).toHaveLength(1);
    expect(recorded.audit[0]).toMatchObject({
      eventType: "agent.turn_stopped",
      initiator: DEPLOYMENT_INITIATOR,
      payload: { stoppedBy: "deadline", work: "routine", ref: RUN_ID },
    });
  });

  test("switches the routine off when its tenth failure in a row is its time limit", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new TurnTimedOutError(
          "The routine's turn was stopped after 600s.",
        );
      },
      failures: 10,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "failed",
        error:
          "The turn reached its time limit and was stopped, so the routine did not finish.",
      },
    ]);
    expect(recorded.enabled).toEqual([
      {
        ownerUserId: CONTEXT.ownerUserId,
        id: CONTEXT.routineId,
        enabled: false,
      },
    ]);
    expect(recorded.activity.map((line) => line.activity.text)).toEqual([
      "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.",
    ]);
    expect(recorded.audit).toHaveLength(1);
    expect(recorded.audit[0]).toMatchObject({
      eventType: "agent.turn_stopped",
      payload: { stoppedBy: "deadline", work: "routine", ref: RUN_ID },
    });
  });

  test("skips a firing whose channel is gone without running a turn", async () => {
    const { runner, recorded } = harness({ channel: null });

    await runner.run(RUN_ID);

    expect(recorded.turns).toEqual([]);
    expect(recorded.activity).toEqual([]);
    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "skipped", error: "the channel is gone" },
    ]);
  });

  test("does nothing at all for a run row that is gone", async () => {
    const { runner, recorded } = harness({ context: null });

    await runner.run(RUN_ID);

    expect(recorded).toEqual({
      finished: [],
      activity: [],
      enabled: [],
      turns: [],
      busy: [],
      retires: [],
      audit: [],
    });
  });

  test("keeps a succeeded run recorded when the channel cannot be written to", async () => {
    const { runner, recorded } = harness({
      recordActivity: async () => {
        throw new Error("that channel is gone");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "succeeded", error: undefined },
    ]);
  });

  test("keeps a failed run recorded when the notification cannot be posted", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 1,
      recordActivity: async () => {
        throw new Error("that channel is gone");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "failed", error: "the model refused" },
    ]);
  });

  test("truncates a failure reason at the code-point cap without splitting an emoji", async () => {
    // 170 code points: an ASCII run long enough to push the cut (at code point 159) into the
    // middle of the run of astral emoji that follows, so the cut has to land between code points,
    // never inside one of their surrogate pairs.
    const longReason = `${"a".repeat(150)}${"\u{1F600}".repeat(20)}`;
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new Error(longReason);
      },
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.activity).toHaveLength(1);
    const posted = recorded.activity[0]?.activity.text ?? "";
    expect(posted.startsWith("This routine failed: ")).toBe(true);
    const reasonPart = posted.slice("This routine failed: ".length);

    // Capped at MAX_NOTIFIED_REASON (160) code points: 159 kept, plus the implementation's own
    // ellipsis character — read runner.ts's `shorten` rather than assume a format here.
    expect(Array.from(reasonPart)).toHaveLength(160);
    expect(reasonPart).toBe(`${"a".repeat(150)}${"\u{1F600}".repeat(9)}…`);

    // The cut is measured in code points, not UTF-16 units, so no emoji is split into a lone
    // surrogate: the string stays well-formed and a code-point split round-trips cleanly.
    expect(reasonPart.isWellFormed()).toBe(true);
    expect(Array.from(reasonPart).join("")).toBe(reasonPart);
  });

  test("posts a thrown non-Error value with String(error)", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw "not an Error object";
      },
      failures: 1,
    });

    await runner.run(RUN_ID);

    expect(recorded.finished).toEqual([
      { runId: RUN_ID, status: "failed", error: "not an Error object" },
    ]);
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity[0]?.activity.text).toBe(
      "This routine failed: not an Error object",
    );
  });
  /*
   * The conversation reads "a routine is running" from the open run row, so the signal that says
   * it is over has to come after the row is closed. Sent before, the event would still list the
   * routine and the row would stay on screen until something else happened in the conversation.
   */
  test("shows the conversation working while it fires, and clears it after the run is closed", async () => {
    const { runner, recorded } = harness({});

    await runner.run(RUN_ID);

    expect(recorded.busy).toEqual([
      { threadId: CHANNEL.threadId, busy: true, finishedBefore: 0 },
      { threadId: CHANNEL.threadId, busy: false, finishedBefore: 1 },
    ]);
  });

  test("clears the working signal when the turn fails", async () => {
    const { runner, recorded } = harness({
      runTurn: throwingTurn,
      failures: 2,
    });

    await runner.run(RUN_ID);

    expect(recorded.busy.map((signal) => signal.busy)).toEqual([true, false]);
    expect(recorded.busy.at(-1)?.finishedBefore).toBe(1);
  });

  test("#743 : refusé par le verrou, le passage ne dit pas « a fini » à la place de l'autre tour", async () => {
    const { runner, recorded } = harness({
      runTurn: async () => {
        throw new ThreadBusyError(CHANNEL.threadId);
      },
      failures: 2,
    });

    await runner.run(RUN_ID);

    expect(recorded.busy.map((signal) => signal.busy)).toEqual([true]);
    expect(recorded.retires).toEqual([
      { threadId: CHANNEL.threadId, turn: `routine:${RUN_ID}` },
    ]);
    expect(recorded.finished).toMatchObject([{ status: "failed" }]);
  });

  test("still runs and records the firing when the working signal cannot be sent", async () => {
    const { runner, recorded } = harness({
      signalBusy: async () => {
        throw new Error("the socket is down");
      },
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.finished).toEqual([{ runId: RUN_ID, status: "succeeded" }]);
  });

  /*
   * Escouade (#645) : une personne écartée n'a plus de passage. Sauté, avec sa raison, avant tout
   * le reste : ni tour, ni conversation lue, ni signal, ni ligne dans la conversation, et la règle
   * des dix échecs ne le lit pas (`consecutiveFailures` vérifie qu'il n'est lu qu'après un échec).
   */
  test("#645 : skips the firing of an owner whose access was removed, before anything else", async () => {
    const ecartsLus: string[] = [];
    const { runner, recorded } = harness({
      ecart: "person_removed",
      ecartsLus,
      // Ni la conversation ni la pause ne sont lues : la raison est celle du retrait.
      channel: null,
      context: { ...CONTEXT, enabled: false },
    });

    await runner.run(RUN_ID);

    expect(ecartsLus).toEqual([CONTEXT.ownerUserId]);
    expect(recorded).toEqual({
      finished: [
        {
          runId: RUN_ID,
          status: "skipped",
          error: "Its owner's access was removed, so the routine did not run.",
        },
      ],
      activity: [],
      enabled: [],
      turns: [],
      busy: [],
      retires: [],
      audit: [],
    });
  });

  test("#645 : skips the firing of an owner who has no role any more", async () => {
    const { runner, recorded } = harness({ ecart: "no_role" });

    await runner.run(RUN_ID);

    expect(recorded.turns).toEqual([]);
    expect(recorded.activity).toEqual([]);
    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "skipped",
        error:
          "Its owner has no role on this deployment any more, so the routine did not run.",
      },
    ]);
  });

  // Revue de la PR 662 : une panne n'est pas une réponse, et ne laisse rien partir non plus.
  test("#645 : skips the firing when the owner cannot be checked, without a turn or a failure", async () => {
    const { runner, recorded } = harness({
      ecartLeve: new Error("the database is down"),
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toEqual([]);
    expect(recorded.activity).toEqual([]);
    expect(recorded.busy).toEqual([]);
    expect(recorded.finished).toEqual([
      {
        runId: RUN_ID,
        status: "skipped",
        error:
          "Its owner's access could not be checked, so the routine did not run.",
      },
    ]);
  });

  test("#645 : an owner who is not removed is asked about once, and the firing runs", async () => {
    const ecartsLus: string[] = [];
    const { runner, recorded } = harness({ ecartsLus });

    await runner.run(RUN_ID);

    expect(ecartsLus).toEqual([CONTEXT.ownerUserId]);
    expect(recorded.turns).toHaveLength(1);
    expect(recorded.finished).toEqual([{ runId: RUN_ID, status: "succeeded" }]);
  });

  test("signals nothing for a firing that never runs", async () => {
    const { runner, recorded } = harness({ channel: null });

    await runner.run(RUN_ID);

    expect(recorded.busy).toEqual([]);
  });
});

/*
 * Escouade (#1764) : le tour d'une routine reçoit son fuseau, celui de son heure de lancement. Sans
 * lui, le collègue IA lisait la date du jour en UTC : entre minuit et une heure à Paris, « aujourd'hui »
 * était la veille, et « 9 h » se lisait en UTC.
 */
describe("#1764 : the routine's time zone reaches its turn", () => {
  test("a routine set in Europe/Paris runs its turn in Europe/Paris", async () => {
    const { runner, recorded } = harness({
      context: { ...CONTEXT, timezone: "Europe/Paris" },
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.turns[0]?.timeZone).toBe("Europe/Paris");
  });

  test("UTC, the default of a routine set without a zone, gives the turn none", async () => {
    const { runner, recorded } = harness({
      context: { ...CONTEXT, timezone: "UTC" },
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.turns[0]).not.toHaveProperty("timeZone");
  });

  test("a zone that is not one gives the turn none", async () => {
    const { runner, recorded } = harness({
      context: { ...CONTEXT, timezone: "+05:00" },
    });

    await runner.run(RUN_ID);

    expect(recorded.turns).toHaveLength(1);
    expect(recorded.turns[0]).not.toHaveProperty("timeZone");
  });
});
