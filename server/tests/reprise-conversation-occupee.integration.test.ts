// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction, currentApprovalContext } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue, DEFAULT_MAX_ATTEMPTS } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#603, point 3) : une reprise de validation refusée parce que sa conversation est occupée.
 *
 * Un tour arrêté (le Stop d'une personne, son délai) finit l'outil qu'il avait en cours, et ne rend
 * le verrou de la conversation qu'une fois clos (`run-turn.ts`). Une reprise qui tombe pendant ce
 * temps est refusée à la prise du verrou (`ThreadBusyError`), avant que rien ne tourne. Avant #603,
 * ce refus comptait un essai : retentée toutes les 10 s, la reprise était abandonnée au cinquième, et
 * la conversation pouvait ne jamais reprendre. Elle attend maintenant, sans essai compté, comme la
 * réponse à une question (`person-response-sweep.ts`), et reprend quand la conversation est libre.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `reprise-occupee-${randomUUID()}`;
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const approvalStore = createApprovalStore(database);
const approvalService = createApprovalService(approvalStore);
const queue = createWorkQueue(database);
const people: string[] = [];
const bots: string[] = [];
const conversations: string[] = [];
const requests: string[] = [];

afterAll(async () => {
  if (requests.length)
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, requests),
        ),
      );
  for (const id of conversations) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  if (people.length)
    await database.delete(users).where(inArray(users.id, people));
  if (bots.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, bots));
    await database.delete(agents).where(inArray(agents.id, bots));
  }
  await database.$client.close();
});

async function person(): Promise<AgentActor> {
  const id = `${prefix}-person-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Reprise occupée" });
  people.push(id);
  return { id, role: "user" };
}

/** Une conversation directe avec un collègue IA. */
async function directConversation(owner: AgentActor) {
  const bot = await profileStore.create(owner, {
    name: "Ada",
    title: "Tester",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  bots.push(bot.id);
  const channel = await channelStore.direct(owner, bot.id);
  conversations.push(channel.id);
  return { botId: bot.id, channelId: channel.id, threadId: channel.threadId };
}

/** Une demande d'envoi dans ce fil, ouverte puis validée : sa reprise est en file. */
async function decidedRequest(
  owner: AgentActor,
  botId: string,
  threadId: string,
) {
  const request = await approvalStore.open(
    approvalAction({
      actorId: owner.id,
      botId,
      toolRef: "mail/send",
      effect: "send",
      scope: "*",
      args: { objet: "Le devis" },
      continuation: {
        runId: randomUUID(),
        threadId,
        toolCallId: randomUUID(),
        toolName: "mail_send",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    }),
  );
  requests.push(request.id);
  await approvalService.decide(owner.id, request.id, "allow_once");
  return request;
}

/** Due avant tout ce qu'un autre fichier aurait laissé dans la même base. */
async function dueFirst(approvalId: string) {
  await database
    .update(workItems)
    .set({ runAt: new Date("1980-01-01T00:00:00Z") })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, approvalId)),
    );
}

async function resumeRow(approvalId: string) {
  const [row] = await database
    .select()
    .from(workItems)
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, approvalId)),
    );
  if (!row) throw new Error("The resume is not on the queue.");
  return row;
}

describe("#603 : une reprise refusée par une conversation occupée", () => {
  test("elle attend sans compter d'essai, au-delà de cinq refus, puis reprend la conversation une fois libre, sans refaire l'action", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const request = await decidedRequest(
      owner,
      conversation.botId,
      conversation.threadId,
    );
    // Le tour arrêté tient la conversation pendant plus de refus que les cinq essais d'une reprise.
    const refus = DEFAULT_MAX_ATTEMPTS + 2;
    let tentatives = 0;
    const repris: string[] = [];
    const executees: unknown[] = [];
    const runner: TurnRunner = async (input) => {
      tentatives += 1;
      if (tentatives <= refus) throw new ThreadBusyError(input.threadId);
      repris.push(input.continuation?.messageId ?? "");
      return { replyText: "Repris." };
    };
    const tick = createApprovalResumeTick({
      recordDeadlineLine: async () => {},
      // Escouade (#645) : personne n'est écartée ici.
      ecart: async () => null,
      approvalQueue: queue,
      approvalOwner: `${prefix}-replica`,
      approvalService,
      // Par le portail, comme l'outil réel (`reprise-coupee.integration.test.ts`).
      executeApprovedAction: async (action) => {
        await approvalService.gate({
          actorId: action.actorId,
          botId: action.botId,
          toolRef: action.toolRef,
          effect: action.effect,
          scope: action.scope,
          args: action.args,
          continuation: currentApprovalContext(),
        });
        executees.push(action);
        return "Envoyé.";
      },
      database,
      auditStore: createAuditStore(database),
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
          run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: runner,
      channelStore,
      actorFor: async (id) => ({ id, role: "user" }),
      sourceForCoordinationRun:
        createRunSources(database).sourceForCoordinationRun,
      notify: async () => undefined,
      busyRetry: { firstMs: 1, maxMs: 1, tries: 12 },
    });

    for (let passage = 0; passage < refus; passage++) {
      await dueFirst(request.id);
      await tick();
      const ligne = await resumeRow(request.id);
      // Toujours en file, jamais abandonnée, et aucun essai compté.
      expect(ligne.finishedAt).toBeNull();
      expect(ligne.attempts).toBe(0);
      expect(ligne.payload).toMatchObject({ busyRetries: passage + 1 });
    }
    expect(tentatives).toBe(refus);
    expect(repris).toEqual([]);
    // L'action validée, faite au premier passage, garde sa réponse : jamais « not carried out ».
    expect(executees).toHaveLength(1);
    expect((await approvalStore.get(owner.id, request.id)).result).toEqual({
      content: "Envoyé.",
    });

    // La conversation libre : la reprise passe, une fois, sans refaire l'action.
    await dueFirst(request.id);
    await tick();
    expect(repris).toEqual([`approval:${request.id}`]);
    expect(executees).toHaveLength(1);
    const decided = await approvalStore.get(owner.id, request.id);
    expect(decided.status).toBe("completed");
    expect(decided.result).toEqual({ content: "Envoyé." });
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
  });

  test("au bout de ses attentes, ses essais comptent comme avant", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const request = await decidedRequest(
      owner,
      conversation.botId,
      conversation.threadId,
    );
    const runner: TurnRunner = async (input) => {
      throw new ThreadBusyError(input.threadId);
    };
    const tick = createApprovalResumeTick({
      recordDeadlineLine: async () => {},
      // Escouade (#645) : personne n'est écartée ici.
      ecart: async () => null,
      approvalQueue: queue,
      approvalOwner: `${prefix}-replica`,
      approvalService,
      executeApprovedAction: async () => "Envoyé.",
      database,
      auditStore: createAuditStore(database),
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
          run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: runner,
      channelStore,
      actorFor: async (id) => ({ id, role: "user" }),
      sourceForCoordinationRun:
        createRunSources(database).sourceForCoordinationRun,
      notify: async () => undefined,
      busyRetry: { firstMs: 1, maxMs: 1, tries: 1 },
    });

    await dueFirst(request.id);
    await tick();
    expect(await resumeRow(request.id)).toMatchObject({
      attempts: 0,
      payload: expect.objectContaining({ busyRetries: 1 }),
    });
    await dueFirst(request.id);
    await tick();
    const ligne = await resumeRow(request.id);
    expect(ligne.attempts).toBe(1);
    expect(ligne.finishedAt).toBeNull();
    expect(ligne.lastError).toContain("est déjà en cours");
    // Rendue comme un échec : son prochain essai attend 10 s.
    expect(ligne.runAt.getTime()).toBeGreaterThan(Date.now() + 5_000);
  });
});
