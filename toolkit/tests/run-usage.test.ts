// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { type BaseEvent, EventType } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { of } from "rxjs";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import {
  completerUsage,
  nouveauCompteur,
  usageDuCompteur,
} from "../src/copilotkit/run-usage";
import { parametersFor } from "../src/granted-tool";

/**
 * Les jetons d'une exécution sont sur son événement de fin, même quand le runtime ne les y met pas
 * (#69) : une exécution en erreur, suspendue pour une validation ou arrêtée garde les jetons de ses
 * premiers pas. Le serveur les lit là (`server/src/consommation/enregistrement.ts`).
 */

const usage = (entree: number | undefined, sortie: number | undefined) => ({
  inputTokens: {
    total: entree,
    noCache: entree,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: sortie, text: sortie, reasoning: undefined },
});

type Pas = unknown[];

const chercher = (u: ReturnType<typeof usage>): Pas => [
  { type: "stream-start", warnings: [] },
  { type: "tool-call", toolCallId: "call-1", toolName: "search", input: "{}" },
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: u,
  },
];

const repondre = (u: ReturnType<typeof usage>): Pas => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "text" },
  { type: "text-delta", id: "text", delta: "Voici." },
  { type: "text-end", id: "text" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: u },
];

const casser: Pas = [
  { type: "stream-start", warnings: [] },
  { type: "error", error: new Error("Le fournisseur a coupé le flux.") },
];

/** Un modèle qui joue ses pas dans l'ordre, un par appel. */
function scripte(pas: Pas[]) {
  let appel = 0;
  return {
    specificationVersion: "v3" as const,
    provider: "simule",
    modelId: "modele-simule",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Seulement en flux ici.");
    },
    doStream: async () => {
      const parts = pas[appel] ?? repondre(usage(0, 0));
      appel += 1;
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

function configuration(pas: Pas[]): BuiltInAgentConfiguration {
  return {
    model: scripte(pas) as never,
    prompt: "Cherche.",
    maxSteps: 4,
    tools: [
      {
        name: "search",
        description: "Chercher.",
        parameters: parametersFor({ type: "object", properties: {} } as never),
        execute: async () => "Un résultat.",
      },
    ],
  } as BuiltInAgentConfiguration;
}

/** Les événements de fin d'une exécution, qu'elle finisse ou échoue. */
async function fins(
  agent: BuiltInAgentWithSaneHistory,
): Promise<(BaseEvent & { usage?: unknown })[]> {
  agent.threadId = "conversation";
  agent.setMessages([{ id: "q", role: "user", content: "Cherche." }]);
  const vus: BaseEvent[] = [];
  await agent
    .runAgent(
      {},
      {
        onEvent: ({ event }: { event: BaseEvent }) => {
          if (
            event.type === EventType.RUN_FINISHED ||
            event.type === EventType.RUN_ERROR
          )
            vus.push(event);
        },
      },
    )
    .catch(() => undefined);
  return vus;
}

describe("les jetons d'une exécution", () => {
  test("une exécution qui finit porte la somme de ses pas", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), repondre(usage(150, 30))]),
      { observe: (run) => run },
    );
    const [fin] = await fins(agent);
    expect(fin?.type).toBe(EventType.RUN_FINISHED);
    expect(fin?.usage).toEqual([
      expect.objectContaining({ inputTokens: 250, outputTokens: 50 }),
    ]);
  });

  test("une exécution en erreur garde les jetons des pas déjà faits", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), casser]),
      { observe: (run) => run },
    );
    const [fin] = await fins(agent);
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(fin?.usage).toEqual([
      expect.objectContaining({
        provider: "simule",
        model: "modele-simule",
        inputTokens: 100,
        outputTokens: 20,
      }),
    ]);
  });

  test("un tour refusé avant tout appel au modèle n'a rien consommé, et le dit", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([repondre(usage(100, 20))]),
      { observe: (run) => run, admitTools: () => "Trop d'outils." },
    );
    const [fin] = await fins(agent);
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(fin?.usage).toEqual([
      expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
    ]);
  });

  test("un modèle qui ne rend aucun usage laisse l'usage inconnu, jamais zéro", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([
        chercher(usage(undefined, undefined)),
        casser,
      ]),
      { observe: (run) => run },
    );
    const [fin] = await fins(agent);
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(fin?.usage).toBeUndefined();
  });

  test("chaque exécution compte à partir de rien", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), casser, casser]),
      { observe: (run) => run },
    );
    await fins(agent);
    // La deuxième exécution n'a qu'un pas cassé : rien de mesuré, pas les 100 de la première.
    const [fin] = await fins(agent);
    expect(fin?.usage).toBeUndefined();
  });

  test("l'usage que le runtime a mis sur l'événement est gardé tel quel", async () => {
    const compteur = nouveauCompteur();
    compteur.actif = true;
    compteur.appels = 1;
    compteur.mesures = 1;
    compteur.entree = 999;
    const porte = [{ inputTokens: 1, outputTokens: 2 }];
    const vus: BaseEvent[] = [];
    completerUsage(
      of({
        type: EventType.RUN_FINISHED,
        threadId: "t",
        runId: "r",
        usage: porte,
      } as BaseEvent),
      compteur,
    ).subscribe((event) => vus.push(event));
    expect((vus[0] as { usage?: unknown }).usage).toBe(porte);
  });

  test("un compteur inactif, faute de modèle enveloppé, n'affirme rien", () => {
    expect(usageDuCompteur(nouveauCompteur())).toBeUndefined();
  });
});
