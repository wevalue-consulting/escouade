// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un tour complet relit les PDF de sa conversation dans la voie de sa personne (#40).
 *
 * Le câblage : le chargeur de pièces jointes, construit par personne, porte son identifiant
 * (`LoadAttachment.reader`) ; `inlineAttachments` (copilot.ts) le met dans le budget du tour ;
 * `pdfPart` (attachment-parts.ts) le passe au lecteur. `pdf-attachments.test.ts` tient la seconde
 * moitié depuis `resolveAttachmentParts` ; ce test-ci tient la première, depuis un vrai tour. Sans
 * elle, une personne qui lance des tours en parallèle dans plusieurs conversations relit autant de
 * PDF à la fois dans la file commune, et la remplit seule.
 *
 * Le modèle n'est jamais appelé : `BuiltInAgent.run` est remplacé, et ce qu'il aurait reçu est relevé.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AbstractAgent, RunAgentInput } from "@ag-ui/client";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import { EMPTY } from "rxjs";
import { forgetPdfTexts } from "../src/channels/pdf-attachments";
import { buildAgents, type LoadAttachment } from "../src/copilot";
import { pdfFixtures } from "./fixtures/pdf";
import { fillPdfLane } from "./support/pdf-lane";

const assistant = {
  id: "general-assistant",
  name: "General Assistant",
  type: "built_in" as const,
  systemPrompt: "Be helpful.",
};
const model = { provider: "openai" as const, defaultModel: "gpt-5.6-terra" };

const stored = {
  mimeType: "application/pdf",
  name: "cahier.pdf",
  bytes: Buffer.from(pdfFixtures.text()),
};

/**
 * Un message qui porte le PDF, comme le composeur l'envoie. Un identifiant par personne : le cache
 * du texte est indexé par pièce jointe, et une lecture finie pour l'une servirait l'autre.
 */
const asking = (attachmentId: string) => [
  {
    id: "m1",
    role: "user" as const,
    content: [
      {
        type: "document",
        source: {
          type: "url",
          value: `/api/attachments/${attachmentId}`,
          mimeType: "application/pdf",
        },
        metadata: { attachmentId, filename: "cahier.pdf" },
      },
    ],
  },
];

type Turn = { agent: AbstractAgent; attachmentId: string };

async function turnFor(reader: string): Promise<Turn> {
  const attachmentId = randomUUID();
  const load: LoadAttachment = Object.assign(
    async (id: string) => (id === attachmentId ? stored : null),
    { reader },
  );
  const agents = await buildAgents(
    [assistant],
    model,
    "openai-secret",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    load,
  );
  const agent = agents["general-assistant"];
  if (!agent) throw new Error('buildAgents returned no "general-assistant"');
  return { agent, attachmentId };
}

/**
 * Lance les tours en même temps et rend, pour chacun, ce que le modèle aurait reçu pour le PDF.
 *
 * UN SEUL REMPLACEMENT DE `BuiltInAgent.run` POUR TOUS LES TOURS : posé et retiré par tour, le premier
 * tour fini rétablirait le vrai, et le suivant appellerait le modèle. Chaque tour est retrouvé à son
 * fil (`threadId`), qui porte l'identifiant de sa pièce jointe.
 */
async function pdfAsSeenByTheModel(turns: Turn[]): Promise<string[]> {
  const seen = new Map<string, RunAgentInput>();
  const spy = spyOn(BuiltInAgent.prototype, "run").mockImplementation(
    (received: RunAgentInput) => {
      seen.set(received.threadId, received);
      return EMPTY;
    },
  );
  try {
    await Promise.all(
      turns.map(
        ({ agent, attachmentId }) =>
          new Promise<void>((resolve, reject) => {
            agent
              .run({
                threadId: `thread-${attachmentId}`,
                runId: `run-${randomUUID()}`,
                messages: asking(attachmentId) as RunAgentInput["messages"],
                tools: [],
                context: [],
                forwardedProps: {},
                state: {},
              })
              .subscribe({ complete: resolve, error: reject });
          }),
      ),
    );
  } finally {
    spy.mockRestore();
  }
  return turns.map(({ attachmentId }) => {
    const received = seen.get(`thread-${attachmentId}`);
    const content = (received?.messages[0] as { content?: unknown } | undefined)
      ?.content as Array<{ type: string; text?: string }> | undefined;
    const part = content?.[0];
    if (part?.type !== "text" || typeof part.text !== "string") {
      throw new Error(
        `le modèle n'a pas reçu de texte : ${JSON.stringify(content)}`,
      );
    }
    return part.text;
  });
}

describe("un tour relit ses PDF dans la voie de sa personne", () => {
  test(
    "sa voie pleine, la relecture devient une note pour elle seule ; une autre personne est servie",
    async () => {
      forgetPdfTexts();
      const alice = `alice-${randomUUID()}`;
      const hers = await turnFor(alice);
      const bobs = await turnFor(`bob-${randomUUID()}`);

      const held = fillPdfLane(alice);
      try {
        const [forHer, forBob] = await pdfAsSeenByTheModel([hers, bobs]);
        expect(forHer).toContain(
          "n'a pas pu être relu pour ce tour : trop de PDF sont en cours de lecture",
        );
        expect(forBob.startsWith("PDF joint « cahier.pdf »")).toBe(true);
      } finally {
        await held;
        forgetPdfTexts();
      }
    },
    { timeout: 30_000 },
  );
});
