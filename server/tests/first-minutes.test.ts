// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { attachmentUrl } from "@openbot/shared/attachments";
import {
  MINUTES_REQUEST_EN,
  MINUTES_REQUEST_FR,
} from "@openbot/shared/meeting-minutes";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { PERSON_INITIATOR } from "../src/audit";
import { minutesAttachment } from "../src/channels/first-minutes";

const file = {
  type: "document" as const,
  source: { type: "url" as const, value: attachmentUrl("piece") },
};
const text = { type: "text" as const, text: MINUTES_REQUEST_FR };
const first = { id: "1", role: "user" as const, content: [text, file] };

describe("#1303. Première demande de compte rendu", () => {
  test("la file vérifie le premier message, un sous-agent de la même personne garde seulement la lecture", async () => {
    const calls: string[] = [];
    const resolver = createActorAgentResolver({
      loadAgents: async () => [
        { id: "bot", name: "Bot", type: "built_in", systemPrompt: "Rédige." },
      ],
      model: { provider: "openai", defaultModel: "unused" },
      resolveModelApiKey: async () => "synthetic-key",
      loadAttachmentForActor: (reader) =>
        Object.assign(
          async () => {
            calls.push("lecture");
            return null;
          },
          {
            reader,
            firstTranscript: async () => {
              calls.push("vérification");
              throw Error("Vérification indisponible");
            },
          },
        ),
    });
    const run = async (subagent: boolean, request: string) => {
      const agent = await resolver.resolveAgentForActor(
        { id: "a", role: "user" },
        "bot",
        { initiator: PERSON_INITIATOR, subagent },
      );
      agent.threadId = "fil";
      agent.messages = [
        { ...first, content: [{ ...text, text: request }, file] },
      ];
      await agent.runAgent();
    };
    await expect(run(false, text.text)).rejects.toThrow(
      "Vérification indisponible",
    );
    expect(calls).toEqual(["vérification"]);
    await expect(run(true, text.text)).rejects.toThrow("Attachment");
    await expect(run(false, "Autre demande")).rejects.toThrow("Attachment");
    expect(calls).toEqual(["vérification", "lecture", "lecture"]);
  });
  test.each([MINUTES_REQUEST_FR, MINUTES_REQUEST_EN])(
    "la demande du bouton %s",
    (request) => {
      const user = { ...first, content: [{ ...text, text: request }, file] };
      expect(minutesAttachment({ messages: [user] })).toBe("piece");
      const memory = {
        id: "openbot:personal-memory",
        role: "system" as const,
        content: "Contexte",
      };
      expect(minutesAttachment({ messages: [memory, user] })).toBe("piece");
    },
  );
  test("une demande retouchée, un fichier seul ou une autre pièce laissent le tour ordinaire", () => {
    for (const content of [
      [{ ...text, text: `${text.text} Dépose-le.` }, file],
      [{ ...text, source: file.source }, file],
      [file],
      [file, text],
      [text, file, file],
      [text, file, { ...text, text: "Ajoute un rappel" }],
      [
        text,
        {
          ...file,
          source: {
            ...file.source,
            value: "https://example.invalid/brief.vtt",
          },
        },
      ],
      [text, { ...file, type: "image" as const }],
      [
        { ...text, text: "Bonjour" },
        { ...file, metadata: { filename: MINUTES_REQUEST_FR } },
      ],
    ]) {
      expect(
        minutesAttachment({ messages: [{ ...first, content }] }),
      ).toBeUndefined();
    }
  });
  test("un échange antérieur ou une reprise ne sont pas un premier message", () => {
    expect(
      minutesAttachment({ messages: [{ ...first, id: "0" }, first] }),
    ).toBeUndefined();
    expect(
      minutesAttachment({
        messages: [first],
        resume: [{ interruptId: "accord", status: "resolved", payload: {} }],
      }),
    ).toBeUndefined();
  });
});
