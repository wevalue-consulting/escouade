// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { currentApprovalContext } from "../src/continuation";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import { parametersFor } from "../src/granted-tool";
import { HeadlessToolSuspension } from "../src/headless-tools";
import { executeNativeApprovalTool } from "../src/native-approval";

/**
 * Escouade (#2100) : le vrai agent intégré, un modèle simulé qui demande tout un lot d'un coup, dont une
 * action qui attend la personne. Ce que la carte enregistre est ce que la reprise relit : chaque appel
 * du lot doit y être, même celui que le serveur ne lance jamais.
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

type Demande = { nom: "envoyer" | "noter" | "surface"; n: unknown };

const SCHEMA = {
  type: "object",
  properties: { n: { type: "number" } },
  required: ["n"],
} as const;

/** Joue le lot, et rend les appels que la carte a enregistrés. */
async function enregistres(lot: Demande[]): Promise<string[]> {
  let instantane: Message[] | undefined;
  const outil = (name: string, action: () => Promise<string>) => ({
    name,
    description: name,
    parameters: parametersFor(SCHEMA as never),
    execute: async (args: unknown, options: { toolCallId?: string }) =>
      executeNativeApprovalTool(
        name,
        args,
        options.toolCallId,
        undefined,
        action,
      ),
  });
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: {
        specificationVersion: "v3",
        provider: "simule",
        modelId: "modele-simule",
        supportedUrls: {},
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              lot.forEach(({ nom, n }, index) => {
                controller.enqueue({
                  type: "tool-call",
                  toolCallId: `appel-${index + 1}`,
                  toolName: nom,
                  input: JSON.stringify({ n }),
                });
              });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage,
              });
              controller.close();
            },
          }),
        }),
      },
      prompt: "Travaille.",
      maxSteps: 4,
      tools: [
        outil("envoyer", async () => {
          instantane = structuredClone(currentApprovalContext()?.messages);
          throw new HeadlessToolSuspension("Valider ?", {
            kind: "approval",
            requestId: "carte",
          });
        }),
        outil("noter", async () => "Noté."),
      ],
    } as unknown as BuiltInAgentConfiguration,
    { observe: (run) => run },
  );
  agent.threadId = "conversation";
  agent.setMessages([{ id: "q", role: "user", content: "Traite le lot." }]);
  await agent.runAgent({
    tools: [{ name: "surface", description: "surface", parameters: SCHEMA }],
  });
  return (instantane ?? []).flatMap((message) =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).map((call) => call.id)
      : [],
  );
}

const fois = (combien: number, demande: Demande): Demande[] =>
  Array.from({ length: combien }, () => demande);

for (const [fin, lot] of [
  ["des actions lancées", fois(19, { nom: "noter", n: 1 })],
  [
    "des appels aux arguments refusés, jamais lancés",
    [
      ...fois(16, { nom: "noter", n: 1 }),
      ...fois(3, { nom: "noter", n: "zut" }),
    ],
  ],
  [
    "des outils de la surface, que le serveur ne lance pas",
    fois(19, { nom: "surface", n: 1 }),
  ],
] as [string, Demande[]][])
  test(`une carte sur un lot de vingt garde les vingt appels ; à la fin du lot, ${fin}`, async () => {
    const ids = await enregistres([{ nom: "envoyer", n: 1 }, ...lot]);
    expect(ids).toEqual(
      Array.from({ length: 20 }, (_, index) => `appel-${index + 1}`),
    );
  });
