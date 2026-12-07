// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : un tour complet donne au modèle le texte d'un document Word joint, dans
 * l'enveloppe des contenus non fiables, et le relit dans la voie de sa personne. Le pendant de
 * `pdf-turn-reader.test.ts`.
 *
 * Le câblage : le chargeur de pièces jointes, construit par personne, porte son identifiant
 * (`LoadAttachment.reader`) ; `inlineAttachments` (copilot.ts) le met dans le budget du tour ;
 * `officePart` (attachment-parts.ts) le passe au lecteur. La route d'envoi et le contrôle d'accès du
 * tour sont tenus par `office-attachments-routes.test.ts`.
 *
 * Le modèle n'est jamais appelé : `BuiltInAgent.run` est remplacé, et ce qu'il aurait reçu est relevé.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AbstractAgent, RunAgentInput } from "@ag-ui/client";
import { DOCX_MIME } from "@openbot/shared/attachments";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import { EMPTY } from "rxjs";
import { forgetOfficeTexts } from "../src/channels/office-attachments";
import { buildAgents, type LoadAttachment } from "../src/copilot";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { docx, wp } from "./fixtures/office";
import { fillOfficeLane } from "./support/office-lane";

const assistant = {
  id: "general-assistant",
  name: "General Assistant",
  type: "built_in" as const,
  systemPrompt: "Be helpful.",
};
const model = { provider: "openai" as const, defaultModel: "gpt-5.6-terra" };

const stored = {
  mimeType: DOCX_MIME,
  name: "note.docx",
  bytes: Buffer.from(
    docx(
      `${wp("Note au conseil", '<w:outlineLvl w:val="0"/>')}${wp("Le budget de la voirie passe à 12 000 euros.")}`,
    ),
  ),
};

/** Un message qui porte le document, et une question, comme le composeur l'envoie. */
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
          mimeType: DOCX_MIME,
        },
        metadata: { attachmentId, filename: "note.docx" },
      },
      { type: "text", text: "Fais-en la synthèse." },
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

/** Lance les tours en même temps et rend, pour chacun, les parties du message que le modèle aurait reçues. */
async function asSeenByTheModel(
  turns: Turn[],
): Promise<Array<Array<{ type: string; text?: string }>>> {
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
      ?.content;
    if (!Array.isArray(content))
      throw new Error(`le modèle n'a rien reçu : ${JSON.stringify(content)}`);
    return content as Array<{ type: string; text?: string }>;
  });
}

describe("un tour et le document Word joint à sa question", () => {
  test("le modèle reçoit le texte du document, en Markdown, dans l'enveloppe, puis la question", async () => {
    forgetOfficeTexts();
    try {
      const [parts] = await asSeenByTheModel([
        await turnFor(`alice-${randomUUID()}`),
      ]);
      expect(parts.map((part) => part.type)).toEqual(["text", "text"]);
      const document = parts[0].text ?? "";
      const head = "Document Word joint « note.docx » :\n\n";
      expect(document.startsWith(head)).toBe(true);
      expect(
        isMarkedUntrusted(document.slice(head.length), "document attachment"),
      ).toBe(true);
      expect(document).toContain(
        "# Note au conseil\n\nLe budget de la voirie passe à 12 000 euros.",
      );
      expect(parts[1].text).toBe("Fais-en la synthèse.");
    } finally {
      forgetOfficeTexts();
    }
  });

  test(
    "sa voie pleine, la relecture devient une note pour elle seule ; une autre personne est servie",
    async () => {
      forgetOfficeTexts();
      const alice = `alice-${randomUUID()}`;
      const hers = await turnFor(alice);
      const bobs = await turnFor(`bob-${randomUUID()}`);
      const held = fillOfficeLane(alice);
      try {
        const [forHer, forBob] = await asSeenByTheModel([hers, bobs]);
        expect(forHer[0].text).toContain(
          "n'a pas pu être relu pour ce tour : trop de documents sont en cours de lecture",
        );
        expect(
          forBob[0].text?.startsWith("Document Word joint « note.docx »"),
        ).toBe(true);
      } finally {
        await held;
        forgetOfficeTexts();
      }
    },
    { timeout: 30_000 },
  );
});
