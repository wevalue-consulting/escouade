// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, spyOn, test } from "bun:test";
import { attachmentUrl } from "@openbot/shared/attachments";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import type { LanceurDesReprises } from "../src/approvals/person-response-sweep";
import {
  answersFromQueue,
  type QueueTurn,
  queueTurn,
  turnContent,
} from "../src/channels/file-d-attente-serveur";

/*
 * Escouade (#427) : le tour que le serveur lance avec les messages que personne n'a pris, sans base.
 * La prise, les 30 secondes et le ménage sont dans `file-d-attente-serveur.integration.test.ts`.
 */

const file = (id: string, name: string, mimeType: string) => ({
  id,
  name,
  mimeType,
  sizeBytes: 3,
});

describe("turnContent", () => {
  test("des mots seuls partent en texte, comme dans la conversation", () => {
    expect(turnContent("Et le budget", [])).toBe("Et le budget");
  });

  test("les pièces jointes partent avec les mots, chacune sous sa forme", () => {
    const image = file(
      "00000000-0000-4000-8000-000000000001",
      "plan.png",
      "image/png",
    );
    const pdf = file(
      "00000000-0000-4000-8000-000000000002",
      "note.pdf",
      "application/pdf",
    );
    expect(turnContent("Regarde", [image, pdf])).toEqual([
      { type: "text", text: "Regarde" },
      {
        type: "image",
        source: { type: "url", value: attachmentUrl(image.id) },
        metadata: { attachmentId: image.id, filename: "plan.png" },
      },
      {
        type: "document",
        source: { type: "url", value: attachmentUrl(pdf.id) },
        metadata: { attachmentId: pdf.id, filename: "note.pdf" },
      },
    ]);
    // Sans mots, pas de partie de texte vide.
    expect(turnContent("", [pdf])).toHaveLength(1);
  });
});

describe("queueTurn", () => {
  const turn: QueueTurn = {
    ownerUserId: "user-1",
    channelId: "c1",
    threadId: "thread-1",
    agentId: "bot-1",
    messageId: "m1",
    reserve: async () => {},
    checkAccess: async () => {},
    remainingMs: async () => 600_000,
    text: "Et le budget",
    content: "Et le budget",
  };

  function harness(runner: (input: unknown) => Promise<{ replyText: string }>) {
    const events: unknown[][] = [];
    const run = queueTurn({
      channels: {
        recordActivity: async (_actor, channelId, activity, source) => {
          events.push(["activity", channelId, activity.text, source?.id]);
          if (source?.startTurn) {
            await source.startTurn.reserve({} as never);
            events.push(["reserve", source.startTurn.threadId]);
          }
        },
        signalBusy: async (threadId, busy, name) => {
          events.push(["busy", threadId, busy, name]);
        },
      },
      forgetTurn: async (threadId, name) => {
        events.push(["forget", threadId, name]);
      },
      actorFor: async (id) => ({ id }) as never,
      runner: (async (input: unknown) => {
        events.push(["run", input]);
        return runner(input);
      }) as unknown as LanceurDesReprises,
    });
    return { run, events };
  }

  test("un tour de la personne, sous l'identifiant de la prise, « travaille » posé puis vidé", async () => {
    const { run, events } = harness(async () => ({ replyText: "C'est noté." }));
    await run(turn);
    expect(events[0]).toEqual([
      "activity",
      "c1",
      "Et le budget",
      "queue-input:m1",
    ]);
    expect(events[1]).toEqual(["reserve", "thread-1"]);
    const input = (events[2] as [string, Record<string, unknown>])[1];
    expect(input).toMatchObject({
      ownerUserId: "user-1",
      agentId: "bot-1",
      threadId: "thread-1",
      userMessage: { id: "m1", role: "user", content: "Et le budget" },
      initiator: { kind: "person" },
    });
    expect(events[3]).toEqual([
      "activity",
      "c1",
      "C'est noté.",
      "queue-reply:m1",
    ]);
    expect(events[4]).toEqual(["busy", "thread-1", false, "file:m1"]);
  });

  for (const reason of ["échéance", "arrêt du serveur"] as const) {
    test(`la préparation peut être interrompue par ${reason}`, async () => {
      const stop = new AbortController();
      const deadline = new AbortController();
      const timer = spyOn(AbortSignal, "timeout").mockReturnValue(
        deadline.signal,
      );
      try {
        const { run } = harness(async (input) => {
          const { signal } = input as { signal: AbortSignal };
          expect(signal.aborted).toBe(false);
          (reason === "échéance" ? deadline : stop).abort();
          expect(signal.aborted).toBe(true);
          return { replyText: "" };
        });
        await run({ ...turn, signal: stop.signal });
        const delay = timer.mock.calls[0]![0];
        expect(delay).toBeGreaterThan(300_000);
        expect(delay).toBeLessThanOrEqual(595_000);
      } finally {
        timer.mockRestore();
      }
    });
  }

  test("un refus de la porte d'admission lève, et le fil ne reste pas « au travail »", async () => {
    const { run, events } = harness(async () => {
      throw new Error("Ce collègue IA est en pause.");
    });
    await expect(run(turn)).rejects.toThrow("en pause");
    expect(events.at(-1)).toEqual(["busy", "thread-1", false, "file:m1"]);
  });

  test("un tour arrêté sur une validation a eu lieu : il ne lève pas, et la conversation dit ce qu'elle attend", async () => {
    const { run, events } = harness(async () => {
      throw new HeadlessToolSuspension("J'attends votre validation.", {
        kind: "approval",
        requestId: "a1",
      });
    });
    await run(turn);
    expect(events.at(-2)).toEqual([
      "activity",
      "c1",
      "J'attends votre validation.",
      "queue-waiting:m1",
    ]);
    expect(events.at(-1)).toEqual(["busy", "thread-1", false, "file:m1"]);
  });
});

describe("queueTurn refusé par le verrou", () => {
  test("il ne retire que son propre tour, sans éteindre le point « au travail » de l'autre", async () => {
    const events: unknown[][] = [];
    const run = queueTurn({
      channels: {
        recordActivity: async (_actor, _channelId, _activity, source) => {
          if (source?.startTurn) {
            await source.startTurn.reserve({} as never);
            events.push(["reserve", source.startTurn.threadId]);
          }
        },
        signalBusy: async (threadId, busy, name) => {
          events.push(["busy", threadId, busy, name]);
        },
      },
      forgetTurn: async (threadId, name) => {
        events.push(["forget", threadId, name]);
      },
      actorFor: async (id) => ({ id }) as never,
      runner: (async () => {
        throw new ThreadBusyError("thread-1");
      }) as unknown as LanceurDesReprises,
    });
    await expect(
      run({
        ownerUserId: "user-1",
        channelId: "c1",
        threadId: "thread-1",
        agentId: "bot-1",
        messageId: "m1",
        reserve: async () => {},
        checkAccess: async () => {},
        remainingMs: async () => 600_000,
        text: "Et le budget",
        content: "Et le budget",
      }),
    ).rejects.toBeInstanceOf(ThreadBusyError);
    expect(events).toEqual([
      ["reserve", "thread-1"],
      ["forget", "thread-1", "file:m1"],
    ]);
  });
});

describe("answersFromQueue", () => {
  const thread = { channelId: "c1", threadId: "thread-1", userId: "user-1" };

  test("la question ouverte de ce fil, pas celle d'une autre conversation", async () => {
    const answers = answersFromQueue({
      list: async () =>
        [
          {
            id: "q-ailleurs",
            channelId: "c2",
            threadId: "t2",
            question: "Ailleurs ?",
          },
          {
            id: "q1",
            channelId: "c1",
            threadId: "thread-1",
            question: "Lequel ?",
          },
        ] as never,
      respond: async () => ({ id: "q1", continueHere: true }) as never,
    });
    expect(await answers.openQuestion(thread)).toEqual({
      id: "q1",
      question: "Lequel ?",
    });
  });

  test("répond comme dans la conversation, et dit qui porte la suite", async () => {
    const calls: unknown[][] = [];
    const here = answersFromQueue({
      list: async () => [],
      respond: async (...args) => {
        calls.push(args);
        return { id: "q1", continueHere: true as const };
      },
    });
    expect(
      await here.answer(
        thread,
        { id: "q1", question: "Lequel ?" },
        "Le second",
        "prise",
      ),
    ).toBe("here");
    expect(calls).toEqual([
      [
        "user-1",
        "q1",
        "Le second",
        {
          inConversation: true,
          queueMessageId: "prise",
          queueSource: "server",
        },
      ],
    ]);
    const resumed = answersFromQueue({
      list: async () => [],
      respond: async () => ({ id: "q1", queued: true as const }),
    });
    expect(
      await resumed.answer(
        thread,
        { id: "q1", question: "Lequel ?" },
        "Le second",
        "prise",
      ),
    ).toBe("resumed");
  });
});
