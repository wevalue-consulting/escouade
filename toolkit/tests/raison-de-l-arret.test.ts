// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { Observable } from "rxjs";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import { parametersFor } from "../src/granted-tool";
import {
  HeadlessToolSuspension,
  HeadlessToolsMiddleware,
} from "../src/headless-tools";
import { executeNativeApprovalTool } from "../src/native-approval";
import { coupeParUneAttente } from "../src/run-stop";

/**
 * Escouade (#1995) : deux appels du même pas. L'un attend la personne (sa carte), et le tour coupe
 * l'autre. Le signal de l'appel coupé dit cette raison ; celui d'un vrai Stop ne la dit pas. Joué par
 * le vrai agent intégré de CopilotKit avec un modèle simulé, puis par les outils du tour.
 */

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const DEUX_APPELS = [
  { type: "stream-start", warnings: [] },
  ...["lecture", "depot"].map((nom) => ({
    type: "tool-call",
    toolCallId: `appel-${nom}`,
    toolName: nom,
    input: "{}",
  })),
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage,
  },
];
const modele = {
  specificationVersion: "v3" as const,
  provider: "simule",
  modelId: "modele-simule",
  supportedUrls: {},
  doGenerate: async () => {
    throw new Error("Seulement en flux ici.");
  },
  doStream: async () => ({
    stream: new ReadableStream({
      start(controller) {
        for (const part of DEUX_APPELS) controller.enqueue(part);
        controller.close();
      },
    }),
  }),
};

const carte = () =>
  new HeadlessToolSuspension("Valider le dépôt ?", { kind: "approval" });

/** Tient l'appel jusqu'à ce que son signal tombe, et rend ce signal. */
const jusquaLArret = (signal: AbortSignal) =>
  new Promise<AbortSignal>((fini) => {
    if (signal.aborted) fini(signal);
    else signal.addEventListener("abort", () => fini(signal), { once: true });
  });

/** Le signal de la lecture coupée, par un tour où le dépôt fait `depot`. */
async function agentIntegre(
  depot: (agent: BuiltInAgentWithSaneHistory) => Promise<string>,
): Promise<AbortSignal> {
  const partie = Promise.withResolvers<void>();
  const coupee = Promise.withResolvers<AbortSignal>();
  const outil = (
    name: string,
    faire: (signal: AbortSignal) => Promise<string>,
  ) => ({
    name,
    description: name,
    parameters: parametersFor({ type: "object", properties: {} } as never),
    execute: (
      args: unknown,
      options: { toolCallId?: string; abortSignal: AbortSignal },
    ) =>
      executeNativeApprovalTool(name, args, options.toolCallId, undefined, () =>
        faire(options.abortSignal),
      ),
  });
  const agent: BuiltInAgentWithSaneHistory = new BuiltInAgentWithSaneHistory(
    {
      model: modele as never,
      prompt: "Travaille.",
      maxSteps: 2,
      tools: [
        outil("lecture", async (signal) => {
          partie.resolve();
          coupee.resolve(await jusquaLArret(signal));
          return "Coupée.";
        }),
        outil("depot", async () => {
          await partie.promise;
          return await depot(agent);
        }),
      ],
    } as unknown as BuiltInAgentConfiguration,
    { observe: (run) => run },
  );
  agent.threadId = "conversation";
  agent.setMessages([{ id: "q", role: "user", content: "Dépose." }]);
  await agent.runAgent({}).catch(() => undefined);
  return await coupee.promise;
}

describe("l'agent intégré", () => {
  test("une carte qui attend : le signal du voisin le dit", async () => {
    const signal = await agentIntegre(async () => {
      throw carte();
    });
    expect(coupeParUneAttente(signal)).toBe(true);
    // Reconnu comme un arrêt par ce qui lit le nom de l'erreur, jamais comme une panne.
    expect(signal.reason.name).toBe("AbortError");
  });

  test("un Stop : le signal ne dit pas qu'une carte attend", async () => {
    const signal = await agentIntegre(async (agent) => {
      agent.abortRun();
      return "Fait.";
    });
    expect(signal.aborted).toBe(true);
    expect(coupeParUneAttente(signal)).toBe(false);
  });
});

/** Un pas qui demande la lecture et le dépôt, et finit. */
class Pas extends AbstractAgent {
  run(input: RunAgentInput) {
    return new Observable<BaseEvent>((abonne) => {
      const { threadId, runId } = input;
      const events = [
        { type: EventType.RUN_STARTED, threadId, runId },
        ...["depot", "lecture"].flatMap((nom) => [
          {
            type: EventType.TOOL_CALL_START,
            toolCallId: `appel-${nom}`,
            toolCallName: nom,
            parentMessageId: "pas",
          },
          {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: `appel-${nom}`,
            delta: "{}",
          },
          { type: EventType.TOOL_CALL_END, toolCallId: `appel-${nom}` },
        ]),
        { type: EventType.RUN_FINISHED, threadId, runId },
      ];
      for (const event of events) abonne.next(event as BaseEvent);
      abonne.complete();
    });
  }
}

/** Le signal de la lecture, lancée à côté d'un dépôt qui attend sa carte, ou que l'on arrête. */
async function outilsDuTour(attend: boolean): Promise<AbortSignal> {
  const coupee = Promise.withResolvers<AbortSignal>();
  const partie = Promise.withResolvers<void>();
  const definition = (name: string) => ({
    name,
    description: name,
    parameters: {},
  });
  const middleware = new HeadlessToolsMiddleware([
    {
      definition: definition("lecture"),
      concurrent: true,
      execute: async (_args, { signal }) => {
        partie.resolve();
        coupee.resolve(await jusquaLArret(signal));
        return "Coupée.";
      },
    },
    {
      definition: definition("depot"),
      execute: async () => {
        await partie.promise;
        if (attend) throw carte();
        return await new Promise(() => undefined);
      },
    },
  ]);
  const abonnement = middleware
    .run(
      {
        threadId: "conversation",
        runId: "tour",
        state: {},
        messages: [{ id: "q", role: "user", content: "Dépose." }],
        tools: [],
        context: [],
        forwardedProps: {},
      },
      new Pas(),
    )
    .subscribe();
  await partie.promise;
  if (!attend) abonnement.unsubscribe();
  return await coupee.promise;
}

describe("les outils du tour (HeadlessToolsMiddleware)", () => {
  test("une carte qui attend : le signal du voisin le dit", async () => {
    expect(coupeParUneAttente(await outilsDuTour(true))).toBe(true);
  });
  test("un tour arrêté : le signal ne dit pas qu'une carte attend", async () => {
    expect(coupeParUneAttente(await outilsDuTour(false))).toBe(false);
  });
});
