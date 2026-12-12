// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { type BaseEvent, EventType } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import type { RemiseEntreDeuxPas } from "@openbot/toolkit/copilotkit/remise";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { executeNativeApprovalTool } from "@openbot/toolkit/native-approval";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime } from "../src/copilot";
import { testEnvironment } from "./support/environment";
import { runnerSansBase, sseEvents } from "./support/runner-local";

/** Le vrai SDK et son vrai flux. Seule l'horloge du délai de silence avance à la demande. */
function horloge() {
  let maintenant = 0;
  let armements = 0;
  const reveils = new Map<() => void, number>();
  return {
    ms: 60_000,
    maintenant: () => maintenant,
    sansReveil(ms: number) {
      maintenant += ms;
    },
    apres(ms: number, reveil: () => void) {
      armements++;
      reveils.set(reveil, maintenant + ms);
      return () => reveils.delete(reveil);
    },
    avancer(ms: number) {
      maintenant += ms;
      for (const [reveil, quand] of reveils)
        if (maintenant >= quand) {
          reveils.delete(reveil);
          reveil();
        }
    },
    actifs: () => reveils.size,
    armements: () => armements,
  };
}

async function attendre(fait: () => boolean) {
  const limite = performance.now() + 2000;
  while (!fait()) {
    if (performance.now() > limite)
      throw new Error("Étape attendue du modèle fictif non atteinte");
    await Bun.sleep(1);
  }
}

const debut = { type: "stream-start", warnings: [] };
const appel = {
  type: "tool-call",
  toolCallId: "appel",
  toolName: "agenda",
  input: "{}",
};
const fin = (raison = "stop") => ({
  type: "finish",
  finishReason: { unified: raison, raw: raison },
  usage: {
    inputTokens: { total: 15 },
    outputTokens: { total: 3 },
  },
});

function flux(...parties: unknown[]) {
  return new ReadableStream({
    start(sortie) {
      for (const partie of parties) sortie.enqueue(partie);
      sortie.close();
    },
  });
}

function tour(
  modele: (pas: number) => Promise<ReadableStream>,
  options: {
    totalMs?: number;
    silenceMs?: number;
    remise?: RemiseEntreDeuxPas;
    outil?: () => Promise<string>;
  } = {},
) {
  const temps = horloge();
  const signaux: AbortSignal[] = [];
  const evenements: BaseEvent[] = [];
  let executions = 0;
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: {
        specificationVersion: "v3",
        provider: "fictif",
        modelId: "silence",
        supportedUrls: {},
        doGenerate: () => {
          throw new Error("Hors flux");
        },
        async doStream({ abortSignal }: { abortSignal: AbortSignal }) {
          signaux.push(abortSignal);
          return { stream: await modele(signaux.length) };
        },
      } as never,
      prompt: "Réponds.",
      maxSteps: 5,
      tools: [
        {
          name: "agenda",
          description: "Agenda fictif",
          parameters: parametersFor({
            type: "object",
            properties: {},
          } as never),
          execute: async () =>
            executeNativeApprovalTool(
              "agenda",
              {},
              "appel",
              undefined,
              async () => {
                executions++;
                return options.outil ? options.outil() : "Fait";
              },
            ),
        },
      ],
    },
    {
      observe: (source) => source,
      silence: {
        ...temps,
        ms: options.silenceMs ?? temps.ms,
        totalMs: options.totalMs,
      },
      ...(options.remise ? { remise: options.remise } : {}),
    },
  ).clone();
  const termine = new Promise<void>((resolve, reject) => {
    agent
      .run({
        threadId: "sujet",
        runId: "tour",
        state: {},
        tools: [],
        context: [],
        forwardedProps: {},
        messages: [
          { role: "user", id: "q", content: "Organisons ma semaine." },
        ],
      })
      .subscribe({
        next: (event) => evenements.push(event),
        complete: resolve,
        error: reject,
      });
  });
  return {
    agent,
    termine,
    temps,
    signaux,
    executions: () => executions,
    evenements,
    fins: () =>
      evenements.filter(
        (e) =>
          e.type === EventType.RUN_FINISHED || e.type === EventType.RUN_ERROR,
      ),
  };
}

test("silence avant les en-têtes : restituer même le message pris, une fois, sans écriture tardive", async () => {
  const tardif = Promise.withResolvers<ReadableStream>();
  const rendus: string[][] = [];
  let lus = 0;
  const t = tour(() => tardif.promise, {
    remise: {
      aRemettre: async () => [{ id: "en-file", text: "Gardez lundi libre." }],
      prendre: async (_fil, ids) => ids,
      rendre: async (_fil, ids) => {
        rendus.push([...ids]);
      },
      remis: async () => {
        lus++;
      },
    },
  });
  await attendre(() => t.signaux.length === 1 && t.evenements.length > 0);
  t.temps.avancer(59_999);
  expect(t.fins()).toEqual([]);
  t.temps.avancer(1);
  await t.termine;
  expect(t.fins()).toHaveLength(1);
  expect(t.fins()[0]).toMatchObject({
    type: EventType.RUN_ERROR,
    code: "conversation.model_stalled",
    message: expect.stringContaining("Le modèle ne répond plus"),
  });
  expect(t.fins()[0]).not.toHaveProperty("usage");
  expect(t.signaux[0]?.aborted).toBe(true);
  expect(rendus).toEqual([["en-file"]]);
  tardif.resolve(flux(debut, appel, fin("tool-calls")));
  await Bun.sleep(10);
  expect(rendus).toEqual([["en-file"]]);
  expect(lus).toBe(0);
  expect(t.executions()).toBe(0);
  expect(t.signaux).toHaveLength(1);
  expect(t.temps.actifs()).toBe(0);
});

test.each(["les en-têtes", "le premier morceau"])(
  "relance dans le même pas, silence avant %s : conserver les jetons de la première réponse sans total",
  async (etape) => {
    let lecture = false;
    const t = tour(async (requete) => {
      if (requete === 1)
        return flux(
          debut,
          { type: "text-start", id: "texte" },
          {
            type: "text-delta",
            id: "texte",
            delta: "I'll fetch the rest now.",
          },
          { type: "text-end", id: "texte" },
          fin(),
        );
      if (etape === "les en-têtes")
        return new Promise<ReadableStream>(() => {});
      return new ReadableStream(
        {
          pull() {
            lecture = true;
          },
        },
        { highWaterMark: 0 },
      );
    });
    await attendre(
      () => t.signaux.length === 2 && (etape === "les en-têtes" || lecture),
    );
    expect(t.temps.actifs()).toBe(1);
    t.temps.avancer(59_999);
    expect(t.fins()).toEqual([]);
    t.temps.avancer(1);
    await t.termine;
    expect(t.fins()).toEqual([
      expect.objectContaining({
        type: EventType.RUN_ERROR,
        code: "conversation.model_stalled",
        usage: [
          {
            provider: "fictif",
            model: "silence",
            inputTokens: 15,
            outputTokens: 3,
          },
        ],
      }),
    ]);
    expect(t.signaux).toHaveLength(2);
    expect(t.signaux[1]?.aborted).toBe(true);
    expect(t.temps.actifs()).toBe(0);
  },
);

test("une écriture puis le silence en cours de réponse : conserver les jetons connus, sans total ni relance", async () => {
  let annule = false;
  const t = tour(async (pas) =>
    pas === 1
      ? flux(debut, appel, fin("tool-calls"))
      : new ReadableStream({
          start(sortie) {
            sortie.enqueue(debut);
            sortie.enqueue({ type: "text-start", id: "texte" });
            sortie.enqueue({ type: "text-delta", id: "texte", delta: "Voilà" });
          },
          cancel() {
            annule = true;
          },
        }),
  );
  await attendre(() =>
    t.evenements.some((e) => e.type === EventType.TEXT_MESSAGE_CONTENT),
  );
  t.temps.avancer(60_000);
  await t.termine;
  expect(t.fins()).toEqual([
    expect.objectContaining({
      type: "RUN_ERROR",
      usage: [
        {
          provider: "fictif",
          model: "silence",
          inputTokens: 15,
          outputTokens: 3,
        },
      ],
    }),
  ]);
  expect(annule).toBe(true);
  expect(t.executions()).toBe(1);
  expect(t.signaux).toHaveLength(2);
  expect(t.temps.actifs()).toBe(0);
});

test.each(["text", "reasoning"])(
  "le flux %s continue au-delà d'une minute si le modèle écrit",
  async (type) => {
    let ecrire!: ReadableStreamDefaultController;
    const t = tour(
      async () =>
        new ReadableStream({
          start(sortie) {
            ecrire = sortie;
            sortie.enqueue(debut);
            sortie.enqueue({ type: `${type}-start`, id: "texte" });
          },
        }),
    );
    await attendre(() => t.temps.armements() >= 4);
    for (const delta of ["Lundi ", "matin."]) {
      t.temps.avancer(59_000);
      const avant = t.temps.armements();
      ecrire.enqueue({ type: `${type}-delta`, id: "texte", delta });
      await attendre(() => t.temps.armements() > avant);
    }
    ecrire.enqueue({ type: `${type}-end`, id: "texte" });
    if (type === "reasoning") {
      ecrire.enqueue({ type: "text-start", id: "reponse" });
      ecrire.enqueue({
        type: "text-delta",
        id: "reponse",
        delta: "Mercredi matin.",
      });
      ecrire.enqueue({ type: "text-end", id: "reponse" });
    }
    ecrire.enqueue(fin());
    ecrire.close();
    await t.termine;
    expect(t.fins().map((e) => e.type)).toEqual([EventType.RUN_FINISHED]);
    expect(t.temps.actifs()).toBe(0);
  },
);

test("un outil lent puis une demande de validation conservent leur propre issue", async () => {
  const attendreAccord = Promise.withResolvers<string>();
  // Le fournisseur laisse son flux ouvert pendant que le SDK exécute déjà l'outil.
  const t = tour(
    async () =>
      new ReadableStream({
        start(sortie) {
          sortie.enqueue(debut);
          sortie.enqueue(appel);
          sortie.enqueue(fin("tool-calls"));
        },
      }),
    {
      outil: () => attendreAccord.promise,
    },
  );
  await attendre(() => t.executions() > 0);
  t.temps.avancer(330_000);
  expect(t.fins()).toEqual([]);
  attendreAccord.reject(
    new HeadlessToolSuspension("Accord demandé", {
      kind: "approval",
      requestId: "demande",
      approvalId: "accord",
    }),
  );
  await t.termine;
  t.temps.avancer(330_000);
  expect(t.fins()).toEqual([
    expect.objectContaining({
      type: "RUN_FINISHED",
      outcome: expect.objectContaining({ type: "interrupt" }),
    }),
  ]);
  expect(t.executions()).toBe(1);
  expect(t.temps.actifs()).toBe(0);
});

test("un arrêt manuel désarme le délai même si le fournisseur ignore le signal", async () => {
  const t = tour(() => new Promise(() => {}));
  await attendre(() => t.signaux.length > 0);
  t.agent.abortRun();
  await t.termine;
  t.temps.avancer(330_000);
  expect(t.temps.actifs()).toBe(0);
  expect(t.fins()).toEqual([]);
  expect(t.signaux[0]?.aborted).toBe(true);
});

test.each([true, false])(
  "le navigateur garde le motif, la limite ne concerne pas les routines (cumul %s)",
  async (cumul) => {
    const origine = process.env.OPENAI_BASE_URL;
    const telemetrie = process.env.COPILOTKIT_TELEMETRY_DISABLED;
    const modele = new LLMock({ host: "127.0.0.1", port: 0 });
    const runner = runnerSansBase();
    try {
      process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
      process.env.OPENAI_BASE_URL = await modele.start();
      modele.onMessage(
        /.*/,
        { content: "La semaine est libre." },
        { latency: 200 },
      );
      const config = loadConfig(
        testEnvironment({
          MODEL_STALL_TIMEOUT_MS: cumul ? "0" : "50",
          MODEL_TURN_TIMEOUT_MS: cumul ? "50" : "0",
        }),
      );
      const resolver = createActorAgentResolver({
        model: {
          provider: "openai",
          defaultModel: "gpt-test",
          modelStallTimeoutMs: config.modelStallTimeoutMs,
          modelTurnTimeoutMs: config.modelTurnTimeoutMs,
        },
        loadAgents: async () => [
          {
            id: "ada",
            name: "Ada",
            type: "built_in",
            systemPrompt: "Réponds.",
          },
        ],
        resolveModelApiKey: async () => "synthetique",
      });
      const acteur = { id: "test", role: "user" as const };
      const runtime = mountCopilotRuntime(
        config,
        resolver,
        async () => ({ id: "test", name: "Test" }),
        async () => acteur,
        { runner },
      );
      const threadId = crypto.randomUUID();
      const messages = [
        { role: "user" as const, id: "q", content: "Organisons ma semaine." },
      ];
      const reponse = await runtime.handler.fetch(
        new Request("http://127.0.0.1/api/copilotkit/agent/ada/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            threadId,
            runId: crypto.randomUUID(),
            messages,
            state: {},
            context: [],
            tools: [],
            forwardedProps: {},
          }),
        }),
      );
      expect(reponse.status).toBe(200);
      const evenements = await sseEvents(reponse);
      expect(evenements.map((e) => e.type)).toContain("RUN_STARTED");
      expect(evenements.at(-1)).toMatchObject({
        type: "RUN_ERROR",
        code: cumul
          ? "conversation.model_turn_timeout"
          : "conversation.model_stalled",
      });
      const fil = ɵGLOBAL_STORE.peek(threadId);
      expect(fil?.isRunning).toBe(false);
      expect(fil?.historicRuns.at(-1)?.events.at(-1)).toMatchObject({
        type: "RUN_ERROR",
        message: expect.stringContaining(
          cumul ? "Le temps prévu" : "Le modèle ne répond plus",
        ),
      });

      const serveur = await resolver.resolveAgentForActor(acteur, "ada", {
        initiator: { kind: "routine", id: "matin" },
      });
      serveur.threadId = crypto.randomUUID();
      serveur.setMessages(messages);
      await serveur.runAgent();
      expect(serveur.messages.at(-1)).toMatchObject({
        content: "La semaine est libre.",
      });
    } finally {
      runner.dispose();
      await modele.stop();
      if (origine === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = origine;
      if (telemetrie === undefined)
        delete process.env.COPILOTKIT_TELEMETRY_DISABLED;
      else process.env.COPILOTKIT_TELEMETRY_DISABLED = telemetrie;
    }
  },
);

test.each(["text", "reasoning"])(
  "durée cumulée du modèle en flux %s, sans silence",
  async (type) => {
    let ecrire!: ReadableStreamDefaultController;
    const t = tour(
      async () =>
        new ReadableStream({
          start(sortie) {
            ecrire = sortie;
            sortie.enqueue(debut);
            sortie.enqueue({ type: `${type}-start`, id: "texte" });
          },
        }),
      { totalMs: 90_000 },
    );
    await attendre(() => t.temps.armements() >= 4);
    for (const delta of ["Lundi ", "matin."]) {
      t.temps.avancer(40_000);
      const avant = t.temps.armements();
      ecrire.enqueue({ type: `${type}-delta`, id: "texte", delta });
      await attendre(() => t.temps.armements() > avant);
    }
    t.temps.avancer(9_999);
    expect(t.fins()).toEqual([]);
    t.temps.avancer(1);
    expect(t.fins()).toMatchObject([
      { type: "RUN_ERROR", code: "conversation.model_turn_timeout" },
    ]);
    await t.termine;
    expect(t.signaux[0]?.aborted).toBe(true);
    expect(t.temps.actifs()).toBe(0);
    expect(t.executions()).toBe(0);
  },
);

test("cumuler les pas sans imputer le temps de l'outil au modèle", async () => {
  const livraison = Promise.withResolvers<ReadableStream>();
  const outil = Promise.withResolvers<string>();
  const t = tour(
    (pas) => (pas === 1 ? livraison.promise : new Promise(() => {})),
    { totalMs: 1000, silenceMs: 0, outil: () => outil.promise },
  );
  await attendre(() => t.signaux.length === 1);
  t.temps.avancer(750);
  livraison.resolve(flux(debut, appel, fin("tool-calls")));
  await attendre(() => t.executions() === 1);
  t.temps.avancer(300_000);
  expect(t.fins()).toEqual([]);
  outil.resolve("Fait");
  await attendre(() => t.signaux.length === 2);
  t.temps.avancer(249);
  expect(t.fins()).toEqual([]);
  t.temps.avancer(1);
  expect(t.fins()).toMatchObject([
    {
      type: "RUN_ERROR",
      code: "conversation.model_turn_timeout",
      usage: [{ inputTokens: 15, outputTokens: 3 }],
    },
  ]);
  expect(t.fins()[0]).not.toHaveProperty("usage.0.totalTokens");
  await t.termine;
  expect(t.executions()).toBe(1);
  expect(t.signaux[1]?.aborted).toBe(true);
  expect(t.temps.actifs()).toBe(0);
});

for (const entetes of [false, true]) {
  for (const [totalMs, retard, code] of [
    [500, 500, "conversation.model_turn_timeout"],
    [0, 1000, "conversation.model_stalled"],
    [2000, 1500, "conversation.model_stalled"],
    [2000, 2000, "conversation.model_stalled"],
    [2000, 2600, "conversation.model_stalled"],
    [1000, 1000, "conversation.model_turn_timeout"],
  ] as const) {
    test(`minuterie retardée : écriture à ${retard} ms, cumul ${totalMs} ms, en-têtes tardifs ${entetes}`, async () => {
      const livraison = Promise.withResolvers<ReadableStream>();
      let ecrire!: ReadableStreamDefaultController;
      const fluxOuvert = new ReadableStream({
        start(sortie) {
          ecrire = sortie;
          sortie.enqueue(debut);
        },
      });
      const t = tour(() => livraison.promise, { totalMs, silenceMs: 1000 });
      if (!entetes) livraison.resolve(fluxOuvert);
      await attendre(() => t.temps.armements() >= (entetes ? 1 : 3));
      t.temps.sansReveil(retard);
      ecrire.enqueue(appel);
      ecrire.enqueue(fin("tool-calls"));
      ecrire.close();
      if (entetes) livraison.resolve(fluxOuvert);
      await attendre(() => t.fins().length > 0 || t.executions() > 0);
      expect(t.executions()).toBe(0);
      expect(t.fins()).toMatchObject([{ type: "RUN_ERROR", code }]);
      expect(t.temps.actifs()).toBe(0);
    });
  }
}

test("deux tours indépendants, le premier délai atteint décide du motif", async () => {
  const silencieux = tour(() => new Promise(() => {}), {
    totalMs: 2000,
    silenceMs: 1000,
  });
  const lent = tour(() => new Promise(() => {}), {
    totalMs: 1000,
    silenceMs: 2000,
  });
  await attendre(
    () => silencieux.signaux.length === 1 && lent.signaux.length === 1,
  );
  silencieux.temps.avancer(1000);
  expect(silencieux.fins()).toMatchObject([
    { code: "conversation.model_stalled" },
  ]);
  expect(lent.fins()).toEqual([]);
  lent.temps.avancer(1000);
  await Promise.all([lent.termine, silencieux.termine]);
  expect(lent.fins()).toMatchObject([
    { code: "conversation.model_turn_timeout" },
  ]);
  expect(silencieux.temps.actifs() + lent.temps.actifs()).toBe(0);
});
