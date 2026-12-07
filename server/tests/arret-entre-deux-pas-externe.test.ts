// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EventType, type Message, type RunAgentInput } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  NOT_RUN_AFTER_STOP,
  NOT_RUN_AFTER_TURN_STOPPED,
} from "@openbot/shared/approval-outcomes";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { testEnvironment } from "./support/environment";
import {
  runnerSansBase,
  type SseEvent,
  sseEvents,
} from "./support/runner-local";

/**
 * Escouade (#622) : un collègue IA externe parlé depuis le navigateur, arrêté pendant qu'un outil
 * accordé s'exécute sur le serveur, entre deux pas. Aucun appel ne part après l'arrêt : ni celui
 * demandé dans le même pas et pas encore lancé, ni le pas suivant du collègue IA.
 *
 * La sonde de #603 (`support/sonde-arret.ts`), sur ce chemin-ci : le runtime monté comme au
 * démarrage, sur le vrai runner (`PostgresAgentRunner`, sans base) ; le run lancé et arrêté par les
 * routes du navigateur (`agent/<id>/run`, `agent/<id>/stop/<fil>`) ; le collègue IA à une vraie
 * adresse, dans ses deux sortes (AG-UI et Mastra). Au premier pas, il demande une lecture, outil
 * accordé que le serveur exécute (`remoteAgentWithStandingRole`), lente ; au pas suivant, il envoie
 * un courriel lui-même. Dans le cas « même pas », il demande aussi l'envoi d'un courriel par un
 * outil accordé, à côté de la lecture.
 *
 * Avant #622, le middleware des outils accordés de ce chemin n'avait pas le drapeau d'arrêt de #603.
 * Le Stop n'atteignait que le pas en cours du collègue IA : l'envoi du même pas partait une fois la
 * lecture finie, et un collègue IA Mastra était rappelé pour le pas suivant. Un collègue IA AG-UI ne
 * l'était pas, par accident : son transport garde la requête annulée, et le run finissait sur une
 * erreur (« The operation was aborted. ») au lieu d'un arrêt.
 *
 * Le bloc suivant couvre le même middleware dans un tour du serveur : arrêté par lui-même (une
 * pause), l'étape pas encore lancée est répondue comme un tour arrêté, pas comme le Stop d'une
 * personne.
 *
 * Le dernier bloc (#665) met le tour en pause avant que son run ne démarre : pendant sa dernière
 * préparation, puis dès que le runner a lancé le run, avant que la chaîne de l'agent ne l'atteigne.
 * Le run ne part pas. Avant #665, la pause de la préparation n'empêchait pas le lancement du run
 * (`run-turn.ts`), et la remise à zéro du suivi des arrêts au début du run l'effaçait
 * (`suivreLesArrets`) : un collègue IA Mastra faisait son premier pas, sa lecture accordée, puis
 * envoyait le courriel au pas suivant. Un collègue IA AG-UI n'était pas atteint, mais sa requête,
 * annulée, était tentée.
 */

const PERSONNE = "personne_arret_externe";
const AG_UI = "externe_ag_ui_arret";
const MASTRA = "externe_mastra_arret";
const DUREE_LECTURE_MS = 1_500;

/** Ce que le collègue IA et les outils accordés ont fait, pour une conversation. */
type Journal = {
  /** Les requêtes de pas envoyées au collègue IA (le premier pas, puis chaque pas suivant). */
  appels: number;
  /** Les pas que le collègue IA a reçus. */
  pas: number;
  lecturesCommencees: number;
  lecturesFinies: number;
  /** Les courriels que le collègue IA envoie lui-même, au pas suivant. */
  envoisParLeCollegue: number;
  /** Les courriels envoyés par l'outil accordé, sur le serveur. */
  envoisIci: number;
};

const journaux = new Map<string, Journal>();
function journal(fil: string): Journal {
  let lu = journaux.get(fil);
  if (!lu) {
    lu = {
      appels: 0,
      pas: 0,
      lecturesCommencees: 0,
      lecturesFinies: 0,
      envoisParLeCollegue: 0,
      envoisIci: 0,
    };
    journaux.set(fil, lu);
  }
  return lu;
}

/** La conversation du cas en cours : les cas d'un fichier se suivent, un à la fois. */
let filEnCours = "";
const memePas = () => filEnCours.includes("meme-pas");

/** Les outils accordés au collègue IA, que le serveur exécute : la lecture, lente, et l'envoi. */
const outilsAccordes: GrantedTool[] = [
  {
    name: "mcp__docs__lire",
    ref: "docs/lire",
    description: "Lire un document.",
    parameters: z.object({}),
    execute: async () => {
      const lu = journal(filEnCours);
      lu.lecturesCommencees += 1;
      await Bun.sleep(DUREE_LECTURE_MS);
      lu.lecturesFinies += 1;
      return '{"ok":true,"lu":true}';
    },
  },
  {
    name: "mcp__mail__envoyer",
    ref: "mail/envoyer",
    description: "Envoyer un courriel.",
    parameters: z.object({}),
    execute: async () => {
      journal(filEnCours).envoisIci += 1;
      return '{"sent":true}';
    },
  },
];

const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

/** Un collègue IA AG-UI : un pas par requête. */
function collegueAgUi(input: RunAgentInput): Response {
  const lu = journal(filEnCours);
  lu.pas += 1;
  const ids = { threadId: input.threadId, runId: input.runId };
  const events: Record<string, unknown>[] = [
    { type: EventType.RUN_STARTED, ...ids },
  ];
  const appel = (id: string, nom: string) =>
    events.push(
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: id,
        toolCallName: nom,
        parentMessageId: `pas1-${filEnCours}`,
      },
      { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: "{}" },
      { type: EventType.TOOL_CALL_END, toolCallId: id },
    );
  if (lu.pas === 1) {
    appel(`lecture-${filEnCours}`, "mcp__docs__lire");
    if (memePas()) appel(`envoi-${filEnCours}`, "mcp__mail__envoyer");
  } else {
    lu.envoisParLeCollegue += 1;
    const texte = `texte-${filEnCours}`;
    events.push(
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: texte,
        role: "assistant",
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: texte,
        delta: "Courriel envoyé.",
      },
      { type: EventType.TEXT_MESSAGE_END, messageId: texte },
    );
  }
  events.push({ type: EventType.RUN_FINISHED, ...ids });
  return sse(events);
}

/** Un collègue IA Mastra (son protocole natif, que `@ag-ui/mastra` traduit) : un pas par requête. */
function collegueMastra(): Response {
  const lu = journal(filEnCours);
  lu.pas += 1;
  const morceau = (type: string, payload: unknown) => ({
    type,
    runId: `mastra-${filEnCours}`,
    from: "AGENT",
    payload,
  });
  const appel = (id: string, nom: string) =>
    morceau("tool-call", { toolCallId: id, toolName: nom, args: {} });
  if (lu.pas === 1)
    return sse([
      appel(`lecture-${filEnCours}`, "mcp__docs__lire"),
      ...(memePas()
        ? [appel(`envoi-${filEnCours}`, "mcp__mail__envoyer")]
        : []),
      morceau("finish", { stepResult: { reason: "tool-calls" } }),
    ]);
  lu.envoisParLeCollegue += 1;
  return sse([
    morceau("text-delta", { text: "Courriel envoyé." }),
    morceau("finish", { stepResult: { reason: "stop" } }),
  ]);
}

let collegues: ReturnType<typeof Bun.serve>;
const runner = runnerSansBase();
let resolver: ReturnType<typeof createActorAgentResolver>;
let runtime: ReturnType<typeof mountCopilotRuntime>;
const telemetrieDuRuntime = process.env.COPILOTKIT_TELEMETRY_DISABLED;

beforeAll(() => {
  // Rien ne sort d'un test : la télémétrie du runtime est coupée, comme dans les autres tests du runtime.
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
  collegues = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/ag-ui")
        return collegueAgUi((await request.json()) as RunAgentInput);
      if (pathname === "/mastra/api/agents")
        return Response.json({ openbot: { name: "OpenBot" } });
      if (pathname === "/mastra/api/agents/openbot/stream")
        return collegueMastra();
      return new Response("not found", { status: 404 });
    },
  });
  const adresse = `http://127.0.0.1:${collegues.port}`;
  const collegue = (
    id: string,
    type: "remote_ag_ui" | "remote_mastra",
    endpoint: string,
  ) => {
    const registered = registeredAgentFromRow({
      id,
      name: id,
      type,
      configuration: { endpoint, remoteAgentId: "openbot" },
      title: "Collègue IA externe",
      roleDescription: "Lire, puis prévenir l'équipe.",
    });
    if (!registered) throw new Error(`${id} ne s'est pas construit`);
    return registered;
  };
  const enregistres = [
    collegue(AG_UI, "remote_ag_ui", `${adresse}/ag-ui`),
    collegue(MASTRA, "remote_mastra", `${adresse}/mastra`),
  ];
  const composer = createAgentFetch({ allowPrivateHosts: true });
  resolver = createActorAgentResolver({
    model: { provider: "openai", defaultModel: "gpt-test" },
    loadAgents: async () => enregistres,
    resolveModelApiKey: async () => "model-key",
    // Chaque pas envoyé au collègue IA, même une requête que l'arrêt annule avant qu'elle ne parte.
    agentFetch: (url, init) => {
      if (init.method === "POST") journal(filEnCours).appels += 1;
      return composer(url, init);
    },
    // Le cas « sans outil accordé » n'en reçoit aucun.
    loadToolsForActor: () => async () =>
      filEnCours.includes("sans-outil") ? [] : outilsAccordes,
  });
  runtime = mountCopilotRuntime(
    loadConfig(testEnvironment()),
    resolver,
    async () => ({ id: PERSONNE, name: "Personne" }),
    async () => ({ id: PERSONNE, role: "user" }),
    { runner },
  );
});

afterAll(() => {
  runner.dispose();
  collegues.stop(true);
  if (telemetrieDuRuntime === undefined)
    delete process.env.COPILOTKIT_TELEMETRY_DISABLED;
  else process.env.COPILOTKIT_TELEMETRY_DISABLED = telemetrieDuRuntime;
});

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** Le run est clos : aucun run n'y tourne ni ne s'arrête. */
function runClos(fil: string): boolean {
  const store = ɵGLOBAL_STORE.peek(fil);
  return !store?.isRunning && !store?.stopRequested;
}

const nouveauFil = (cas: string) => {
  filEnCours = `fil-${cas}-${randomUUID()}`;
  return filEnCours;
};

/** Un run du navigateur, par la route du runtime. Ses événements arrivent à la fin du run. */
async function lancer(collegue: string, fil: string) {
  const response = await runtime.handler.fetch(
    new Request(`http://127.0.0.1/api/copilotkit/agent/${collegue}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: fil,
        runId: `run-${fil}`,
        state: {},
        messages: [
          {
            id: `demande-${fil}`,
            role: "user",
            content: "Lis le document, puis préviens l'équipe par courriel.",
          },
        ],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(response.status).toBe(200);
  return sseEvents(response);
}

/** Le Stop du navigateur : la route d'arrêt du runtime, pour ce run. */
async function stop(collegue: string, fil: string) {
  const response = await runtime.handler.fetch(
    new Request(
      `http://127.0.0.1/api/copilotkit/agent/${collegue}/stop/${fil}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: `run-${fil}` }),
      },
    ),
  );
  return (await response.json()) as { stopped?: boolean };
}

/** La réponse que le flux du run donne à un appel. */
const reponseA = (events: SseEvent[], toolCallId: string) =>
  events.find(
    (event) =>
      event.type === EventType.TOOL_CALL_RESULT &&
      event.toolCallId === toolCallId,
  )?.content;

/** La réponse que l'instantané de la conversation garde pour un appel. */
const reponseGardee = (fil: string, toolCallId: string) =>
  (
    runner.getThreadMessages(fil, { ownerId: PERSONNE }) as {
      role?: string;
      toolCallId?: string;
      content?: unknown;
    }[]
  ).find(
    (message) => message.role === "tool" && message.toolCallId === toolCallId,
  )?.content;

const LU = '{"ok":true,"lu":true}';

describe.each([
  ["AG-UI", AG_UI],
  ["Mastra", MASTRA],
])(
  "un collègue IA externe %s parlé depuis le navigateur, arrêté entre deux pas (#622)",
  (_sorte, collegue) => {
    test("sans arrêt : la lecture, puis le courriel au pas suivant (le témoin)", async () => {
      const fil = nouveauFil("temoin");
      const events = await lancer(collegue, fil);
      expect(journal(fil)).toMatchObject({
        appels: 2,
        pas: 2,
        lecturesFinies: 1,
        envoisParLeCollegue: 1,
      });
      expect(reponseA(events, `lecture-${fil}`)).toBe(LU);
    });

    test("par le Stop d'une personne, en pleine lecture : le collègue IA n'est pas rappelé, et le courriel ne part pas", async () => {
      const fil = nouveauFil("pas-suivant");
      const fin = lancer(collegue, fil);
      await until(
        () => journal(fil).lecturesCommencees > 0,
        "the read to start",
      );
      expect(await stop(collegue, fil)).toMatchObject({ stopped: true });
      const events = await fin;
      await until(() => runClos(fil), "the stopped run to close");

      // La lecture va à son terme, et garde sa vraie réponse.
      expect(journal(fil).lecturesFinies).toBe(1);
      expect(reponseA(events, `lecture-${fil}`)).toBe(LU);
      // Aucun pas ne suit : le collègue IA n'est pas rappelé, pas même par une requête annulée.
      expect(journal(fil)).toMatchObject({
        appels: 1,
        pas: 1,
        envoisParLeCollegue: 0,
      });
      // Un arrêt, pas une erreur : le run ne finit pas sur une requête annulée.
      expect(
        events.filter((event) => event.type === EventType.RUN_ERROR),
      ).toEqual([]);
      // Rien ne repart ensuite.
      await Bun.sleep(50);
      expect(journal(fil)).toMatchObject({ appels: 1, envoisParLeCollegue: 0 });
    });

    test("un envoi demandé dans le même pas que la lecture, pas encore lancé à l'arrêt, ne part pas : il est répondu « non exécuté »", async () => {
      const fil = nouveauFil("meme-pas");
      const fin = lancer(collegue, fil);
      await until(
        () => journal(fil).lecturesCommencees > 0,
        "the read to start",
      );
      expect(await stop(collegue, fil)).toMatchObject({ stopped: true });
      const events = await fin;
      await until(() => runClos(fil), "the stopped run to close");

      expect(journal(fil)).toMatchObject({
        appels: 1,
        pas: 1,
        lecturesFinies: 1,
        envoisIci: 0,
        envoisParLeCollegue: 0,
      });
      expect(reponseA(events, `lecture-${fil}`)).toBe(LU);
      // Une personne a arrêté le tour : le collègue IA ne refait l'étape que si elle la redemande.
      expect(reponseA(events, `envoi-${fil}`)).toBe(NOT_RUN_AFTER_STOP);
      expect(reponseGardee(fil, `envoi-${fil}`)).toBe(NOT_RUN_AFTER_STOP);
    });
  },
);

/**
 * Un tour sans navigateur sur un collègue IA externe, comme une routine, sur le même runner.
 * - `prepareRunInput` : la dernière préparation du tour avant le lancement de son run, comme celle du
 *   serveur (`prepareProductRunInput`, index.ts).
 * - `apresLancement` : appelé dès que le runner a lancé le run, avant que la chaîne de l'agent ne
 *   l'atteigne (`AbstractAgent.runAgent` attend `onInitialize` avant d'appeler ses middlewares).
 */
function tour(
  fil: string,
  admission: AbortSignal,
  options: {
    collegue?: string;
    prepareRunInput?: (input: RunAgentInput) => Promise<RunAgentInput>;
    apresLancement?: () => void;
  } = {},
) {
  const collegue = options.collegue ?? MASTRA;
  const vue = serverRunnerView(runner);
  const { prepareRunInput, apresLancement } = options;
  return createTurnRunner({
    admission: async () => admission,
    intelligence: createLocalThreadPlatform(runner),
    runner: apresLancement
      ? {
          ...vue,
          run: (request) => {
            const lance = vue.run(request);
            apresLancement();
            return lance;
          },
        }
      : vue,
    buildAgentFor: () =>
      resolver.resolveAgentForActor({ id: PERSONNE, role: "user" }, collegue),
    ...(prepareRunInput ? { prepareRunInput } : {}),
    heartbeatMs: 60_000,
    turnTimeoutMs: 60_000,
    abortGraceMs: 2_000,
  })({
    ownerUserId: PERSONNE,
    routineId: "routine_arret_externe",
    agentId: collegue,
    threadId: fil,
    runId: `run-${fil}`,
    instruction: "Lis le document, puis préviens l'équipe par courriel.",
    userMessage: {
      id: randomUUID(),
      role: "user",
      content: "Lis le document, puis préviens l'équipe par courriel.",
    } as Message,
  }).then(
    () => "fini",
    (error: unknown) => (error instanceof Error ? error.name : "échec"),
  );
}

describe("le même collègue IA dans un tour du serveur (#622)", () => {
  test("arrêté par lui-même (une pause) en pleine lecture : l'envoi du même pas ne part pas, répondu comme un tour arrêté", async () => {
    const fil = nouveauFil("meme-pas-tour-pause");
    const pause = new AbortController();
    const fin = tour(fil, pause.signal);
    await until(() => journal(fil).lecturesCommencees > 0, "the read to start");
    pause.abort();
    expect(await fin).not.toBe("fini");
    await until(() => runClos(fil), "the stopped run to close");

    expect(journal(fil)).toMatchObject({
      appels: 1,
      pas: 1,
      lecturesFinies: 1,
      envoisIci: 0,
      envoisParLeCollegue: 0,
    });
    expect(reponseGardee(fil, `envoi-${fil}`)).toBe(NOT_RUN_AFTER_TURN_STOPPED);
  });

  test("arrêté par le Stop d'une personne en pleine lecture : l'envoi du même pas ne part pas, répondu comme le Stop d'une personne", async () => {
    const fil = nouveauFil("meme-pas-tour-stop");
    const fin = tour(fil, new AbortController().signal);
    await until(() => journal(fil).lecturesCommencees > 0, "the read to start");
    // Ce que fait la route `agent/stop` du runtime.
    expect(
      await runner.stop({
        threadId: fil,
        runId: `run-${fil}`,
        ownerId: PERSONNE,
      }),
    ).toBe(true);
    expect(await fin).toBe("TurnStoppedError");
    await until(() => runClos(fil), "the stopped run to close");

    expect(journal(fil)).toMatchObject({
      appels: 1,
      pas: 1,
      lecturesFinies: 1,
      envoisIci: 0,
      envoisParLeCollegue: 0,
    });
    expect(reponseGardee(fil, `envoi-${fil}`)).toBe(NOT_RUN_AFTER_STOP);
  });
});

/** Les runs que le runner a gardés pour cette conversation. */
const runsGardes = (fil: string) =>
  (ɵGLOBAL_STORE.peek(fil) as { historicRuns?: unknown[] } | undefined)
    ?.historicRuns?.length ?? 0;

/** Rien n'a été fait : le collègue IA n'a pas été appelé, et aucun outil n'est parti. */
const RIEN = {
  appels: 0,
  pas: 0,
  lecturesCommencees: 0,
  envoisIci: 0,
  envoisParLeCollegue: 0,
};

describe.each([
  ["Mastra", MASTRA],
  ["AG-UI", AG_UI],
])(
  "un tour du serveur sur un collègue IA externe %s, mis en pause avant le démarrage de son run (#665)",
  (_sorte, collegue) => {
    test("sans pause : la lecture, puis le courriel au pas suivant (le témoin)", async () => {
      const fil = nouveauFil("tour-temoin");
      expect(await tour(fil, new AbortController().signal, { collegue })).toBe(
        "fini",
      );
      await until(() => runClos(fil), "the run to close");
      expect(journal(fil)).toMatchObject({
        appels: 2,
        pas: 2,
        lecturesFinies: 1,
        envoisParLeCollegue: 1,
      });
      expect(runsGardes(fil)).toBe(1);
    });

    test("une pause pendant la dernière préparation du tour : aucun run n'est lancé, et aucun outil ne part", async () => {
      const fil = nouveauFil("tour-pause-preparation");
      const pause = new AbortController();
      const fin = tour(fil, pause.signal, {
        collegue,
        prepareRunInput: async (input) => {
          // Après le dernier contrôle du tour, avant le lancement de son run.
          pause.abort();
          return input;
        },
      });
      expect(await fin).not.toBe("fini");
      await until(() => runClos(fil), "the run to close");
      await Bun.sleep(50);

      expect(journal(fil)).toMatchObject(RIEN);
      // Le runner n'a lancé aucun run sur cette conversation.
      expect(runsGardes(fil)).toBe(0);
    });

    test("une pause dès le lancement du run, avant que la chaîne de l'agent ne l'atteigne : aucun outil ne part", async () => {
      const fil = nouveauFil("tour-pause-lancement");
      const pause = new AbortController();
      const fin = tour(fil, pause.signal, {
        collegue,
        apresLancement: () => pause.abort(),
      });
      expect(await fin).not.toBe("fini");
      await until(() => runClos(fil), "the stopped run to close");
      await Bun.sleep(50);

      expect(journal(fil)).toMatchObject(RIEN);
    });

    test("la même pause, sans outil accordé : le collègue IA n'est pas appelé", async () => {
      const fil = nouveauFil("tour-pause-lancement-sans-outil");
      const pause = new AbortController();
      const fin = tour(fil, pause.signal, {
        collegue,
        apresLancement: () => pause.abort(),
      });
      expect(await fin).not.toBe("fini");
      await until(() => runClos(fil), "the stopped run to close");
      await Bun.sleep(50);

      expect(journal(fil)).toMatchObject(RIEN);
    });
  },
);
