// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq } from "drizzle-orm";
import { createApprovalQuestions } from "../../src/approvals/questions";
import { createFileDAttente } from "../../src/channels/file-d-attente";
import {
  answersFromQueue,
  channelBotOf,
  createFileServeur,
} from "../../src/channels/file-d-attente-serveur";
import { createDatabase } from "../../src/db/client";
import { localThreads } from "../../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "../support/database";

// #1131 : quitter le processus avant que carry puisse effacer ou rendre la prise.
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const answers = answersFromQueue(
  createApprovalQuestions(database, async () => {}),
);
const stop = process.argv[2];
const drain = createFileServeur({
  database,
  file: createFileDAttente({ database }),
  running: (threadId) => threadId !== process.argv[3],
  ecart: async () => null,
  agentOf: channelBotOf(database),
  ...answers,
  answer: async (...args) => {
    const result = await answers.answer(...args);
    if (stop === result) process.exit(0);
    return result;
  },
  runTurn: async (turn) => {
    if (stop !== "history") throw new Error("Tour inattendu");
    await database
      .update(localThreads)
      .set({
        messages: [{ id: turn.messageId, role: "user", content: turn.content }],
      })
      .where(eq(localThreads.id, turn.threadId));
    process.exit(0);
  },
});
await drain.pass();
await drain.idle();
throw new Error("Le processus n'a pas atteint le point d'arrêt demandé.");
