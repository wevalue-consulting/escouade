// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
} from "@openbot/shared/approval-outcomes";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import { ThreadLockLostError } from "@openbot/toolkit/lease";
import {
  createTurnRunner,
  sanitizeSeededHistory,
} from "@openbot/toolkit/run-turn";
import { Observable, type Subscriber } from "rxjs";
import { attributeBotAnswers, botAnswerTurn } from "../src/agents/bot-answers";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { runnerSansBase } from "./support/runner-local";

/**
 * Escouade (#535, point 1) : un tour sans navigateur arrêté répond lui-même aux appels qu'il avait
 * en cours, dans son propre flux, avant de finir (`AppelsEnCoursMiddleware`).
 *
 * Par le vrai runner (`PostgresAgentRunner`, sans base), le vrai lanceur de tour et la vraie vue
 * serveur, avec un collègue IA factice : il ouvre un appel qu'il exécute lui-même, puis travaille
 * jusqu'à ce qu'on l'arrête, et l'arrêt ferme son flux comme `NativeApprovalMiddleware` le ferme
 * (un appel natif encore en cours n'est pas attendu).
 *
 * Trois lectures doivent dire la même chose de l'appel :
 * - l'instantané des messages (`getThreadMessages`), que relisent le tour suivant, la route des
 *   messages et la base ;
 * - le rejeu des événements (`connect`), ce qu'un onglet tient en ouvrant la conversation ;
 * - et aucune réponse du runtime « Run stopped by user » (`stop_requested`) pour lui.
 *
 * Avant #535, sans outil du tour, l'onglet tenait l'appel répondu par la phrase du runtime ; avec,
 * il le tenait sans réponse ; et l'instantané n'en avait aucune.
 */

const OWNER = "owner_tour_arrete";
const AGENT = "bot_tour_arrete";
const runner = runnerSansBase();
const platform = createLocalThreadPlatform(runner);

afterAll(() => {
  runner.dispose();
});

/** Un appel ouvert puis fermé par le collègue IA, qu'il exécute lui-même. */
type Called = { id: string; name: string };

/**
 * Un collègue IA qui ouvre ses appels, puis travaille jusqu'à ce qu'on l'arrête. `attend` annonce
 * d'abord une attente, comme un outil retenu pour validation.
 */
class AppelEnCours extends AbstractAgent {
  static started = 0;
  private working: Subscriber<BaseEvent> | undefined;
  constructor(
    private readonly calls: Called[],
    private readonly attend = false,
  ) {
    super({ agentId: AGENT });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.working = subscriber;
      const ids = { threadId: input.threadId, runId: input.runId };
      subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
      for (const call of this.calls) {
        subscriber.next({
          type: EventType.TOOL_CALL_START,
          toolCallId: call.id,
          toolCallName: call.name,
          parentMessageId: "a1",
        } as BaseEvent);
        subscriber.next({
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: call.id,
          delta: "{}",
        } as BaseEvent);
        subscriber.next({
          type: EventType.TOOL_CALL_END,
          toolCallId: call.id,
        } as BaseEvent);
      }
      if (this.attend)
        subscriber.next({
          type: EventType.CUSTOM,
          name: "openbot.headless.waiting",
          value: { kind: "approval", message: "Waiting." },
        } as BaseEvent);
      AppelEnCours.started += 1;
    });
  }
  override abortRun(): void {
    this.working?.complete();
    super.abortRun();
  }
}

/** Un onglet qui ouvre la conversation : il la rejoue par ses événements (`connectAgent`). */
class Onglet extends AbstractAgent {
  constructor(private readonly events: Observable<BaseEvent>) {
    super();
  }
  run(): Observable<BaseEvent> {
    throw new Error("Un onglet qui ouvre la conversation ne lance pas de run.");
  }
  protected override connect(): Observable<BaseEvent> {
    return this.events;
  }
}

/** Un outil du tour, comme l'ordinateur dans un tour sans navigateur. */
const ordinateur = [
  {
    definition: { name: "computer_click", description: "", parameters: {} },
    execute: async () => '{"ok":true}',
  },
];

function tour(
  agent: () => AbstractAgent,
  options: {
    outilsDuTour?: boolean;
    turnTimeoutMs?: number;
    heartbeatMs?: number;
    renewFails?: boolean;
  } = {},
) {
  return createTurnRunner({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: options.renewFails
      ? {
          ...platform,
          ɵrenewThreadLock: async (params: { threadId: string }) => {
            throw new ThreadLockLostError(params.threadId);
          },
        }
      : platform,
    runner: serverRunnerView(runner),
    buildAgentFor: async () => agent(),
    toolsForTurn: async () => (options.outilsDuTour ? ordinateur : []),
    heartbeatMs: options.heartbeatMs ?? 60_000,
    turnTimeoutMs: options.turnTimeoutMs ?? 60_000,
    abortGraceMs: 2_000,
  });
}

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** La conversation est rendue : aucun verrou ne la tient, et aucun run n'y tourne ni ne s'arrête. */
function rendue(threadId: string): boolean {
  const store = ɵGLOBAL_STORE.peek(threadId);
  return (
    !runner.locks.blocks(threadId, "un-run-suivant") &&
    !store?.isRunning &&
    !store?.stopRequested
  );
}

type Lu = {
  id?: string;
  role?: string;
  toolCallId?: string;
  content?: unknown;
};

/** Les trois lectures de la conversation, une fois le run clos. */
async function lectures(threadId: string) {
  await until(() => rendue(threadId), "the thread to be released");
  const instantane = runner.getThreadMessages(threadId, {
    ownerId: OWNER,
  }) as Lu[];
  const onglet = new Onglet(
    runner.connect({ threadId, ownerId: OWNER } as never) as never,
  );
  await onglet.connectAgent();
  const evenements = (ɵGLOBAL_STORE.peek(threadId)?.historicRuns ?? []).flatMap(
    (run) => run.events,
  ) as { type: string; toolCallId?: string; content?: unknown }[];
  return {
    instantane,
    onglet: onglet.messages as Lu[],
    reponsesDuRuntime: evenements.filter(
      (event) =>
        event.type === EventType.TOOL_CALL_RESULT &&
        typeof event.content === "string" &&
        event.content.includes("stop_requested"),
    ),
  };
}

/** Les réponses aux appels, dans l'ordre, comme `[toolCallId, id, contenu]`. */
const reponses = (messages: Lu[]) =>
  messages
    .filter((message) => message.role === "tool")
    .map((message) => [message.toolCallId, message.id, message.content]);

/** Juste après l'appel : la réponse suit le message qui l'a fait. */
const suitLAppel = (messages: Lu[], callId: string) => {
  const caller = messages.findIndex((message) =>
    (message as { toolCalls?: { id: string }[] }).toolCalls?.some(
      (call) => call.id === callId,
    ),
  );
  const answer = messages.findIndex(
    (message) => message.role === "tool" && message.toolCallId === callId,
  );
  return caller !== -1 && answer > caller;
};

function fil() {
  return `thread-tour-arrete-${randomUUID()}`;
}

const lancer = (
  turn: ReturnType<typeof tour>,
  threadId: string,
  signal?: AbortSignal,
) =>
  turn({
    ownerUserId: OWNER,
    routineId: "routine_tour_arrete",
    agentId: AGENT,
    threadId,
    runId: `run-${threadId}`,
    instruction: "Préviens l'équipe.",
    ...(signal ? { signal } : {}),
  }).then(
    () => "fini",
    (error: unknown) => (error instanceof Error ? error.name : "échec"),
  );

describe("un tour sans navigateur arrêté répond à ses appels en cours (#535)", () => {
  test("par son délai, sans outil du tour : un relais en cours est « peut-être exécuté, ou encore en cours », partout pareil", async () => {
    const threadId = fil();
    const relais = { id: `call-${randomUUID()}`, name: "message_bot" };
    expect(
      await lancer(
        tour(() => new AppelEnCours([relais]), { turnTimeoutMs: 100 }),
        threadId,
      ),
    ).toBe("TurnTimedOutError");

    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const attendu = [
      [relais.id, `maybe-run:${relais.id}`, MAYBE_STILL_RUNNING],
    ];
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
    expect(suitLAppel(instantane, relais.id)).toBe(true);
    expect(suitLAppel(onglet, relais.id)).toBe(true);
    // Avant : l'onglet tenait l'appel répondu « Run stopped by user ».
    expect(reponsesDuRuntime).toEqual([]);
  });

  test("par son délai, avec les outils du tour : une écriture d'application en cours est « peut-être exécutée »", async () => {
    const threadId = fil();
    const ecriture = { id: `call-${randomUUID()}`, name: "mcp__mail__send" };
    await lancer(
      tour(() => new AppelEnCours([ecriture]), {
        turnTimeoutMs: 100,
        outilsDuTour: true,
      }),
      threadId,
    );

    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const attendu = [[ecriture.id, `maybe-run:${ecriture.id}`, MAYBE_RUN]];
    expect(reponses(instantane)).toEqual(attendu);
    // Avant : l'onglet tenait l'appel sans réponse, et le réparait sans savoir que le serveur l'avait lancé.
    expect(reponses(onglet)).toEqual(attendu);
    expect(reponsesDuRuntime).toEqual([]);
  });

  test("par une pause ou une annulation (le signal du tour)", async () => {
    const threadId = fil();
    const sousAgent = { id: `call-${randomUUID()}`, name: "run_subagent" };
    const controller = new AbortController();
    const started = AppelEnCours.started;
    const fin = lancer(
      tour(() => new AppelEnCours([sousAgent])),
      threadId,
      controller.signal,
    );
    await until(() => AppelEnCours.started > started, "the Bot to start");
    controller.abort();
    expect(await fin).toBe("Error");

    const { instantane, onglet } = await lectures(threadId);
    const attendu = [
      [sousAgent.id, `maybe-run:${sousAgent.id}`, MAYBE_STILL_RUNNING],
    ];
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
  });

  test("par un verrou perdu", async () => {
    const threadId = fil();
    const ecriture = { id: `call-${randomUUID()}`, name: "mcp__mail__send" };
    expect(
      await lancer(
        tour(() => new AppelEnCours([ecriture]), {
          heartbeatMs: 20,
          renewFails: true,
        }),
        threadId,
      ),
    ).toBe("ThreadLockLostError");

    const { instantane, onglet } = await lectures(threadId);
    const attendu = [[ecriture.id, `maybe-run:${ecriture.id}`, MAYBE_RUN]];
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
  });

  test("par le Stop d'une personne, que la route d'arrêt du runtime passe au runner", async () => {
    const threadId = fil();
    const relais = { id: `call-${randomUUID()}`, name: "message_bot" };
    const started = AppelEnCours.started;
    const fin = lancer(
      tour(() => new AppelEnCours([relais])),
      threadId,
    );
    await until(() => AppelEnCours.started > started, "the Bot to start");
    // Ce que fait la route `agent/stop` du runtime.
    expect(
      await runner.stop({ threadId, runId: `run-${threadId}`, ownerId: OWNER }),
    ).toBe(true);
    await fin;

    const { instantane, onglet, reponsesDuRuntime } = await lectures(threadId);
    const attendu = [
      [relais.id, `maybe-run:${relais.id}`, MAYBE_STILL_RUNNING],
    ];
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
    expect(reponsesDuRuntime).toEqual([]);
  });

  test("plusieurs appels d'un même pas : chacun le sien, dans l'ordre, et rien pour une lecture", async () => {
    const threadId = fil();
    const relais = { id: `call-${randomUUID()}`, name: "message_bot" };
    const lecture = { id: `call-${randomUUID()}`, name: "list_goals" };
    const ecriture = { id: `call-${randomUUID()}`, name: "mcp__mail__send" };
    await lancer(
      tour(() => new AppelEnCours([relais, lecture, ecriture]), {
        turnTimeoutMs: 100,
        outilsDuTour: true,
      }),
      threadId,
    );

    const { instantane, onglet } = await lectures(threadId);
    const attendu = [
      [relais.id, `maybe-run:${relais.id}`, MAYBE_STILL_RUNNING],
      [ecriture.id, `maybe-run:${ecriture.id}`, MAYBE_RUN],
    ];
    // Une lecture refaite ne fait rien deux fois : elle reste sans réponse, et la relecture du fil
    // la retire, comme avant.
    expect(reponses(instantane)).toEqual(attendu);
    expect(reponses(onglet)).toEqual(attendu);
  });
});

describe("ce que le tour arrêté ne répond pas (#535)", () => {
  test("une action d'ordinateur d'un pas coupé : l'outil du tour ne l'a pas lancée", async () => {
    const threadId = fil();
    const clic = { id: `call-${randomUUID()}`, name: "computer_click" };
    await lancer(
      tour(() => new AppelEnCours([clic]), {
        turnTimeoutMs: 100,
        outilsDuTour: true,
      }),
      threadId,
    );

    const { instantane, onglet } = await lectures(threadId);
    expect(reponses(instantane)).toEqual([]);
    expect(reponses(onglet)).toEqual([]);
  });

  test("un run qui attend une validation : la réponse de l'étape viendra de la reprise", async () => {
    const threadId = fil();
    const ecriture = { id: `call-${randomUUID()}`, name: "mcp__mail__send" };
    await lancer(
      tour(() => new AppelEnCours([ecriture], true), { turnTimeoutMs: 100 }),
      threadId,
    );

    const { instantane } = await lectures(threadId);
    expect(
      reponses(instantane).filter(([, id]) =>
        String(id).startsWith("maybe-run:"),
      ),
    ).toEqual([]);
  });

  test("un run du navigateur sur le même runner, arrêté par la personne : il répare ses propres appels", async () => {
    const threadId = fil();
    const ecriture = { id: `call-${randomUUID()}`, name: "mcp__mail__send" };
    const agent = new AppelEnCours([ecriture]);
    const started = AppelEnCours.started;
    const runId = `run-${threadId}`;
    const events: BaseEvent[] = [];
    runner
      .run({
        threadId,
        ownerId: OWNER,
        agent,
        input: {
          threadId,
          runId,
          messages: [
            { id: randomUUID(), role: "user", content: "Préviens l'équipe." },
          ] as Message[],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .subscribe({ next: (event: BaseEvent) => events.push(event) });
    await until(() => AppelEnCours.started > started, "the Bot to start");
    await runner.stop({ threadId, runId, ownerId: OWNER });

    const { instantane } = await lectures(threadId);
    expect(reponses(instantane)).toEqual([]);
  });
});

/**
 * Point 3 : un relais coupé, mais parti. Le tour qui a passé la main s'arrête ; l'autre collègue IA,
 * lui, n'écoute pas cet arrêt et répond plus tard. Sa réponse entre dans la conversation comme un
 * message à son nom (`answerMessageId`), après la réponse que le tour arrêté a donnée à l'appel :
 * `MAYBE_STILL_RUNNING`, qui dit de ne pas relancer et de dire qu'on ne sait pas.
 *
 * Ce que lit alors le collègue IA, dans l'ordre de `agents.ts` (`sanitizeSeededHistory`, puis
 * l'attribution) : l'appel, la consigne restée sur l'appel, puis la réponse de l'autre, en tour de la
 * personne, nommée et entre les marques des données non fiables, qui dit qu'elle répond au travail
 * confié par `message_bot`. La consigne ne masque pas la réponse et la réponse ne remplace pas la
 * consigne : rien n'est relancé, et le collègue IA lit, plus bas, ce que l'autre a fait.
 */
describe("la réponse d'un relais coupé qui est parti quand même (#535, point 3)", () => {
  test("le collègue IA lit l'appel, la consigne, puis la réponse de l'autre, à sa place", () => {
    const relais = "call-relais-parti";
    const retour = answerMessageId("bot_knowledge", "run-retour");
    const conversation = [
      { id: "u1", role: "user", content: "Demande le point à Knowledge." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: relais,
            type: "function",
            function: { name: "message_bot", arguments: "{}" },
          },
        ],
      },
      {
        id: `maybe-run:${relais}`,
        role: "tool",
        toolCallId: relais,
        content: MAYBE_STILL_RUNNING,
      },
      {
        id: retour,
        role: "assistant",
        content: "Le point est prêt : trois dossiers en retard.",
      },
      { id: "u2", role: "user", content: "Alors, ce point ?" },
    ] as Message[];

    const lu = attributeBotAnswers(
      sanitizeSeededHistory(conversation, new Set()),
      new Map([["bot_knowledge", "Knowledge"]]),
    ) as Lu[];

    expect(lu.map((message) => [message.id, message.role])).toEqual([
      ["u1", "user"],
      ["a1", "assistant"],
      [`maybe-run:${relais}`, "tool"],
      [retour, "user"],
      ["u2", "user"],
    ]);
    expect(lu[2]?.content).toBe(MAYBE_STILL_RUNNING);
    expect(lu[3]?.content).toBe(
      botAnswerTurn(
        "Knowledge",
        "Le point est prêt : trois dossiers en retard.",
      ),
    );
    expect(String(lu[3]?.content)).toContain(
      "answered work that was handed to it with message_bot",
    );
  });
});
