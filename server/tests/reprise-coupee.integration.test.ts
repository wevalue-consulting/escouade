// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createApprovalResumeTick,
  RESUME_CUT_OFF_LINE,
} from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { type ApprovalAction, approvalAction } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import {
  createGroupConversations,
  createGroupStore,
  groupSourceForRun,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  responsibilityRuns,
  users,
  workItems,
} from "../src/db/schema";
import { createResponsibilityStore } from "../src/responsibilities/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#457, revue de la PR 489) : une reprise de validation coupée par un redémarrage, hors
 * d'une conversation directe.
 *
 * - Dans une conversation de groupe, l'avis ne cherchait la conversation que parmi les fils directs
 *   (`channel_threads`) : la personne n'était jamais prévenue, et la ligne du groupe qui attendait la
 *   validation restait « en attente » pour toujours. La conversation se cherche maintenant comme pour
 *   une réponse reprise (`sourceForCoordinationRun`), et la ligne du groupe est close.
 * - Pour un objectif, la suite d'une validation n'est qu'une écriture en base (`resumeWaiting`), pas
 *   un tour : la refaire est sûr, et l'objectif ne reste plus « en attente ».
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `reprise-coupee-${randomUUID()}`;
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
const groupChannels: string[] = [];
const requests: string[] = [];
const goalRuns: string[] = [];

afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      sql`${workItems.key} like ${`${prefix}%`} or ${workItems.key} in ${requests.length ? requests : [""]} or ${workItems.payload}->>'runId' in ${goalRuns.length ? goalRuns : [""]}`,
    );
  for (const id of groupChannels) {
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
    .values({ id, email: `${id}@example.test`, name: "Reprise coupée" });
  people.push(id);
  return { id, role: "user" };
}

/** Une demande d'envoi dans ce fil, au nom de ce collègue IA, ouverte et en attente. */
async function openRequest(
  owner: AgentActor,
  botId: string,
  threadId: string,
): Promise<ApprovalAction & { id: string; actionDigest: string }> {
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
  return { ...request.action, id: request.id };
}

/**
 * Ce que laisse un serveur arrêté pendant le tour repris : la reprise prise, l'action validée faite
 * et son résultat enregistré, jamais rendue, son bail passé. Due avant tout ce qu'un autre fichier
 * aurait laissé dans la même base : la boucle prend la plus ancienne d'abord.
 */
async function cutOffDuringTurn(
  owner: AgentActor,
  request: { id: string; actionDigest: string },
) {
  const [item] = await queue.claim({
    kind: "approval.resume",
    owner: `${prefix}-arrete`,
    leaseMs: 60_000,
    only: sql`"work_items"."key" = ${request.id}`,
  });
  if (!item) throw new Error("The resume was not queued.");
  expect(
    await approvalStore.consume(owner.id, request.id, request.actionDigest),
  ).toBe(true);
  await approvalStore.saveResult(owner.id, request.id, { content: "Envoyé." });
  await database
    .update(workItems)
    .set({
      leaseUntil: sql`now() - interval '1 second'`,
      updatedAt: sql`now() - interval '1 second'`,
      runAt: new Date("1980-01-01T00:00:00Z"),
    })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, request.id)),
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

/** Ce que la boucle a refait : rien, si la reprise coupée a pu agir. */
const carriedOn: string[] = [];
const executed: unknown[] = [];
const told: { channelId: string; id: string; text: string }[] = [];
const runner: TurnRunner = async (input) => {
  carriedOn.push(input.continuation?.messageId ?? "");
  return { replyText: "Repris." };
};

function resumeTick(deps: {
  groupConversations: Parameters<
    typeof createApprovalResumeTick
  >[0]["groupConversations"];
  responsibilityStore?: ResponsibilityStore;
}) {
  return createApprovalResumeTick({
    approvalQueue: queue,
    approvalOwner: `${prefix}-replica`,
    approvalService,
    executeApprovedAction: async (action) => {
      executed.push(action);
      return "Envoyé.";
    },
    database,
    auditStore: createAuditStore(database),
    responsibilityStore:
      deps.responsibilityStore ?? ({} as ResponsibilityStore),
    groupConversations: deps.groupConversations,
    approvalContinuationRunner: runner,
    channelStore,
    actorFor: async (id) => ({ id, role: "user" }),
    // Ce que fait `index.ts` pour une conversation de groupe (`groupSourceForRun`).
    sourceForCoordinationRun: (run) => groupSourceForRun(database, run),
    notify: async (scope, input) => {
      told.push({ channelId: scope.channelId, id: input.id, text: input.text });
    },
  });
}

describe("#457 : une reprise de validation coupée, hors d'une conversation directe", () => {
  test("dans une conversation de groupe, la ligne qui attendait est close, et la personne l'apprend une fois, dans le groupe", async () => {
    const owner = await person();
    const ada = (
      await profileStore.create(owner, {
        name: "Ada",
        title: "Tester",
        roleDescription: "Answer briefly.",
        visibility: "private",
      })
    ).id;
    const grace = (
      await profileStore.create(owner, {
        name: "Grace",
        title: "Tester",
        roleDescription: "Answer briefly.",
        visibility: "private",
      })
    ).id;
    bots.push(ada, grace);
    let request: Awaited<ReturnType<typeof openRequest>> | undefined;
    const conversations = createGroupConversations({
      store: createGroupStore(database, () => threadIdentity.mint()),
      queue,
      owner: `${prefix}-groupe`,
      roster: async (ownerUserId, channelId) => {
        const actor: AgentActor = { id: ownerUserId, role: "user" };
        const channel = await channelStore.get(actor, channelId);
        if (!channel || channel.agentIds.length < 2) return null;
        const found = [];
        for (const agentId of channel.agentIds) {
          const profile = await profileStore.get(actor, agentId);
          if (profile) found.push({ id: agentId, name: profile.name });
        }
        return found;
      },
      // Grace demande à envoyer, dans son fil du groupe, et s'arrête sur la validation.
      runTurn: async (input) => {
        if (input.agentId !== grace) return { replyText: "Bonjour." };
        request = await openRequest(owner, grace, input.threadId);
        throw new HeadlessToolSuspension("Waiting for your approval.", {
          kind: "approval",
          approvalId: request.id,
        });
      },
      caps: { maxDepth: 1, maxPerRun: 2 },
      mayAddress: async () => true,
      auditStore: { insert: async () => undefined },
      createChannel: async (ownerUserId, agentIds) => {
        const channel = await channelStore.create(
          { id: ownerUserId, role: "user" },
          agentIds,
        );
        groupChannels.push(channel.id);
        return channel;
      },
      progressEveryMs: 0,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-message`,
      text: "Envoyez le devis.",
    });
    for (let pass = 0; pass < 10 && (await conversations.sweep()); pass++) {}
    if (!request) throw new Error("Grace asked for nothing.");
    expect(
      (await conversations.list(owner.id, channel.id)).messages.at(-1),
    ).toMatchObject({ agentId: grace, status: "waiting" });

    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    const from = told.length;
    const runs = carriedOn.length;

    await resumeTick({ groupConversations: conversations })();
    await resumeTick({ groupConversations: conversations })();

    // Ni l'action ni le tour ne sont refaits.
    expect(carriedOn.length).toBe(runs);
    expect(executed).toEqual([]);
    // La ligne de Grace dans le groupe dit la coupure, au lieu d'attendre pour toujours.
    expect(
      (await conversations.list(owner.id, channel.id)).messages.at(-1),
    ).toMatchObject({
      agentId: grace,
      status: "failed",
      text: RESUME_CUT_OFF_LINE,
    });
    // La personne l'apprend une fois, dans le groupe et là où elle a pu décider.
    expect(told.slice(from)).toEqual([
      {
        channelId: channel.id,
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      },
    ]);
    const [said] = await database
      .select({ lastMessage: channels.lastMessage })
      .from(channels)
      .where(eq(channels.id, channel.id));
    expect(said?.lastMessage).toBe(RESUME_CUT_OFF_LINE);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
  });

  test("pour un objectif, la suite n'est qu'une écriture en base : elle est refaite, et l'objectif n'attend plus", async () => {
    const owner = await person();
    const botId = `${prefix}-objectif-bot-${randomUUID()}`;
    await database.insert(agents).values({
      id: botId,
      name: "Objectif",
      type: "built_in",
      configuration: {},
    });
    bots.push(botId);
    const threadId = `${prefix}-objectif-fil-${randomUUID()}`;
    const responsibilities = createResponsibilityStore(database, {
      resolveTarget: async () => ({ threadId }),
    });
    const goal = await responsibilities.create(owner.id, {
      agentId: botId,
      channelId: `${prefix}-objectif-canal`,
      title: "Le devis",
      instruction: "Envoyer le devis.",
      successCriteria: "Le devis est envoyé.",
      subscriptions: [{ source: "github", eventType: "issues.opened" }],
    });
    const { runIds } = await responsibilities.ingestEvent({
      ownerUserId: owner.id,
      source: "manual",
      externalId: randomUUID(),
      type: "requested",
      responsibilityId: goal.id,
      payload: {},
    });
    const runId = runIds[0];
    if (!runId) throw new Error("No run was queued.");
    goalRuns.push(runId);
    await responsibilities.beginRun(runId);
    const request = await openRequest(owner, botId, threadId);
    await responsibilities.settleRun(runId, {
      status: "waiting",
      waiting: { kind: "approval", approvalId: request.id },
      error: "Waiting for your approval.",
    });
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    const from = told.length;
    const runs = carriedOn.length;

    const tick = resumeTick({
      groupConversations: {
        continueWaiting: (_approvalId, run) => run(),
        closeWaiting: async () => false,
      },
      responsibilityStore: responsibilities,
    });
    await tick();
    await tick();

    // Repris avec le résultat enregistré : le run de l'objectif est remis en file, sans tour ici.
    const [run] = await database
      .select({ status: responsibilityRuns.status })
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.id, runId));
    expect(run?.status).toBe("queued");
    expect(carriedOn.length).toBe(runs);
    expect(executed).toEqual([]);
    expect(told.slice(from)).toEqual([]);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toBeNull();
  });
});
