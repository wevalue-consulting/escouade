// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createApprovalResumeTick,
  RESUME_CUT_OFF_GROUP_LINE,
  RESUME_CUT_OFF_LINE,
} from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  approvalAction,
  currentApprovalContext,
} from "../src/approvals/types";
import { type AuditInitiator, createAuditStore } from "../src/audit";
import {
  createGroupConversations,
  createGroupStore,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  responsibilityRuns,
  routineRuns,
  routines,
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
  initiator?: AuditInitiator,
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
        ...(initiator ? { initiator } : {}),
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
  { during = "turn" }: { during?: "turn" | "action" } = {},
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
  if (during === "turn")
    await approvalStore.saveResult(owner.id, request.id, {
      content: "Envoyé.",
    });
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

/** Due avant tout ce qu'un autre fichier aurait laissé dans la même base. */
async function dueFirst(approvalId: string) {
  await database
    .update(workItems)
    .set({ runAt: new Date("1980-01-01T00:00:00Z") })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, approvalId)),
    );
}

/**
 * Escouade (#512) : un serveur prend la reprise et s'arrête avant d'y rien faire. Elle reste prise,
 * son bail passé : la prise suivante la lit coupée.
 */
async function takenThenStopped(approvalId: string) {
  await dueFirst(approvalId);
  const [item] = await queue.claim({
    kind: "approval.resume",
    owner: `${prefix}-arrete`,
    leaseMs: 60_000,
    only: sql`"work_items"."key" = ${approvalId}`,
  });
  if (!item) throw new Error("The resume was not queued.");
  await database
    .update(workItems)
    .set({
      leaseUntil: sql`now() - interval '1 second'`,
      updatedAt: sql`now() - interval '1 second'`,
    })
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

/** Ce que la boucle a refait : rien, si la reprise coupée a pu agir. */
const carriedOn: string[] = [];
const executed: unknown[] = [];
const told: { channelId: string; id: string; text: string }[] = [];
const runner: TurnRunner = async (input) => {
  carriedOn.push(input.continuation?.messageId ?? "");
  return { replyText: "Repris." };
};

const { sourceForCoordinationRun } = createRunSources(database);

function resumeTick(deps: {
  groupConversations: Parameters<
    typeof createApprovalResumeTick
  >[0]["groupConversations"];
  responsibilityStore?: ResponsibilityStore;
}) {
  return createApprovalResumeTick({
    recordDeadlineLine: async () => {},
    // Escouade (#645) : personne n'est écartée ici.
    ecart: async () => null,
    approvalQueue: queue,
    approvalOwner: `${prefix}-replica`,
    approvalService,
    // Escouade (#512) : par le portail, comme l'outil réel. La validation y lit l'action sans la
    // faire (`validateReentry`), l'exécution y passe : seule celle-ci compte dans `executed`.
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
    // Escouade (#512) : la recherche même du serveur, directe ou de groupe (`index.ts`).
    sourceForCoordinationRun,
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
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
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
    const done = executed.length;

    await resumeTick({ groupConversations: conversations })();
    await resumeTick({ groupConversations: conversations })();

    // Ni l'action ni le tour ne sont refaits.
    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done);
    // La ligne de Grace dans le groupe dit la coupure, au lieu d'attendre pour toujours. Tous les
    // membres la lisent : elle ne parle pas de « your decision » (#512). L'action est faite, son
    // résultat est enregistré : la ligne le dit, au lieu de « peut-être » (#1873).
    const dit =
      "L'action validée a été faite : ne la redemandez pas. La réponse n'est pas arrivée, et la suite a pu être faite en partie.";
    expect(
      (await conversations.list(owner.id, channel.id)).messages.at(-1),
    ).toMatchObject({
      agentId: grace,
      status: "failed",
      text: dit,
    });
    expect(RESUME_CUT_OFF_GROUP_LINE).not.toContain("your");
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
    expect(said?.lastMessage).toBe(dit);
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
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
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
    const request = await openRequest(owner, botId, threadId, {
      kind: "responsibility",
      id: goal.id,
    });
    await responsibilities.settleRun(runId, {
      status: "waiting",
      waiting: { kind: "approval", approvalId: request.id },
      error: "Waiting for your approval.",
    });
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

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
    expect(executed.length).toBe(done);
    expect(told.slice(from)).toEqual([]);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toBeNull();
  });
});

/*
 * Escouade (#512) : ce qu'une reprise coupée laisse derrière elle, hors d'une conversation seule.
 * Une routine ou un objectif dont le run attendait la demande ne reste plus « en attente » ; et la
 * reprise d'un objectif, coupée après la remise en file de son run, n'est plus lue comme celle
 * d'une conversation.
 */
describe("#512 : une reprise coupée ne laisse rien en attente, et ne parle que si c'est vrai", () => {
  /** Une conversation directe avec un collègue IA, telle que l'écran la crée. */
  async function directConversation(owner: AgentActor) {
    const bot = await profileStore.create(owner, {
      name: "Ada",
      title: "Tester",
      roleDescription: "Answer briefly.",
      visibility: "private",
    });
    bots.push(bot.id);
    const channel = await channelStore.direct(owner, bot.id);
    groupChannels.push(channel.id);
    return { botId: bot.id, channelId: channel.id, threadId: channel.threadId };
  }

  /** Un objectif dans cette conversation. */
  async function goalIn(
    owner: AgentActor,
    conversation: { botId: string; channelId: string; threadId: string },
  ) {
    const responsibilities = createResponsibilityStore(database, {
      resolveTarget: async () => ({ threadId: conversation.threadId }),
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
    });
    const goal = await responsibilities.create(owner.id, {
      agentId: conversation.botId,
      channelId: conversation.channelId,
      title: "Le devis",
      instruction: "Envoyer le devis.",
      successCriteria: "Le devis est envoyé.",
      subscriptions: [{ source: "github", eventType: "issues.opened" }],
    });
    return { responsibilities, goal };
  }

  /** Un objectif dans cette conversation, dont le run attend la demande ouverte par son tour. */
  async function goalWaitingOn(
    owner: AgentActor,
    conversation: { botId: string; channelId: string; threadId: string },
  ) {
    const { responsibilities, goal } = await goalIn(owner, conversation);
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
    const request = await openRequest(
      owner,
      conversation.botId,
      conversation.threadId,
      { kind: "responsibility", id: goal.id },
    );
    await responsibilities.settleRun(runId, {
      status: "waiting",
      waiting: { kind: "approval", approvalId: request.id },
      error: "Waiting for your approval.",
    });
    return { responsibilities, runId, request };
  }

  const notInAGroup = {
    continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) => run(),
    closeWaiting: async () => false,
  };

  async function lastLine(channelId: string) {
    const [row] = await database
      .select({
        lastMessage: channels.lastMessage,
        sourceId: channels.lastMessageSourceId,
      })
      .from(channels)
      .where(eq(channels.id, channelId));
    return row;
  }

  test("une routine qui attendait une validation coupée après avoir agi finit en échec, et la personne l'apprend", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const routineId = `${prefix}-routine-${randomUUID()}`;
    await database.insert(routines).values({
      id: routineId,
      ownerUserId: owner.id,
      agentId: conversation.botId,
      channelId: conversation.channelId,
      instruction: "Envoyer le devis chaque lundi.",
      cron: "0 9 * * 1",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
    const request = await openRequest(
      owner,
      conversation.botId,
      conversation.threadId,
      { kind: "routine", id: routineId },
    );
    const routineRunId = `${prefix}-routine-run-${randomUUID()}`;
    await database.insert(routineRuns).values({
      id: routineRunId,
      routineId,
      status: "waiting",
      waiting: { kind: "approval", approvalId: request.id },
      finishedAt: new Date(),
    });
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

    await resumeTick({ groupConversations: notInAGroup })();

    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done);
    const [run] = await database
      .select()
      .from(routineRuns)
      .where(eq(routineRuns.id, routineRunId));
    expect(run).toMatchObject({ status: "failed", waiting: null });
    expect(run?.error).toContain("cut off");
    expect(told.slice(from)).toEqual([
      {
        channelId: conversation.channelId,
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      },
    ]);
    expect(await lastLine(conversation.channelId)).toEqual({
      lastMessage: RESUME_CUT_OFF_LINE,
      sourceId: `approval:${request.id}:cut-off`,
    });
  });

  test("un objectif coupé pendant l'action validée finit en échec, sans résultat inventé, et la personne l'apprend", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const { responsibilities, runId, request } = await goalWaitingOn(
      owner,
      conversation,
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request, { during: "action" });
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: responsibilities,
    })();

    // L'action a peut-être eu lieu : ni refaite, ni rendue à l'objectif comme un résultat inconnu.
    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done);
    const [run] = await database
      .select()
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.id, runId));
    expect(run).toMatchObject({
      status: "failed",
      waiting: null,
      continuation: null,
    });
    expect(run?.error).toContain("cut off");
    expect(run?.finishedAt).not.toBeNull();
    expect(told.slice(from)).toEqual([
      {
        channelId: conversation.channelId,
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      },
    ]);
  });

  test("un objectif coupé après la remise en file de son run, avant la fin de sa demande : rien n'est dit, rien n'est refait", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const { responsibilities, runId, request } = await goalWaitingOn(
      owner,
      conversation,
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await dueFirst(request.id);
    const done = executed.length;
    // Le premier essai fait l'action et remet le run en file, puis tombe avant de finir la demande.
    const tombe = "Stopped right after the goal's run was queued again.";
    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: {
        ...responsibilities,
        resumeWaiting: async (...args) => {
          expect(await responsibilities.resumeWaiting(...args)).toBe(true);
          throw new Error(tombe);
        },
      },
    })();
    expect(executed.length).toBe(done + 1);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "consumed",
    );
    // Puis un serveur la prend et s'arrête : la voilà coupée, son run déjà remis en file.
    await takenThenStopped(request.id);
    const said = await lastLine(conversation.channelId);
    const from = told.length;
    const runs = carriedOn.length;

    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: responsibilities,
    })();

    // L'objectif continue : ni avis de coupure, ni tour de conversation à sa place.
    expect(told.slice(from)).toEqual([]);
    expect(await lastLine(conversation.channelId)).toEqual(said);
    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done + 1);
    // Son run reste en file, une seule fois.
    const [run] = await database
      .select({ status: responsibilityRuns.status })
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.id, runId));
    expect(run?.status).toBe("queued");
    const queued = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          isNull(workItems.finishedAt),
          sql`${workItems.payload}->>'runId' = ${runId}`,
        ),
      );
    expect(queued).toHaveLength(2);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.payload).toMatchObject({ objectifRunId: runId });
  });

  test("un objectif coupé de nouveau après son dernier essai, son action faite : la phrase de la coupure, jamais « nothing was done »", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const { responsibilities, runId, request } = await goalWaitingOn(
      owner,
      conversation,
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    // Coupée à son sixième essai : la prochaine prise est son dernier recours.
    await database
      .update(workItems)
      .set({ attempts: 6 })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: responsibilities,
    })();

    // Son action a été faite : l'avis le dit, et rien n'est refait.
    expect(told.slice(from)).toEqual([
      {
        channelId: conversation.channelId,
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      },
    ]);
    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done);
    const [run] = await database
      .select({ status: responsibilityRuns.status })
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.id, runId));
    expect(run?.status).toBe("failed");
    expect((await approvalStore.get(owner.id, request.id)).result).toEqual({
      content: "Envoyé.",
    });
  });

  /*
   * Escouade (#512, revue de la PR 518) : le tour de réponse d'un objectif (`question-resume.ts`)
   * porte l'objectif comme ce qui l'a lancé, mais aucun run n'attend la demande qu'il ouvre. Elle est
   * celle d'une conversation : validée, sa conversation reprend ; coupée après son résultat, le tour
   * a pu agir, il n'est pas refait et la personne l'apprend.
   */
  test("une validation ouverte par le tour de réponse d'un objectif, qu'aucun run n'attend, validée : sa conversation reprend", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const { responsibilities, goal } = await goalIn(owner, conversation);
    const request = await openRequest(
      owner,
      conversation.botId,
      conversation.threadId,
      { kind: "responsibility", id: goal.id },
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await dueFirst(request.id);
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: responsibilities,
    })();

    expect(executed.length).toBe(done + 1);
    const decided = await approvalStore.get(owner.id, request.id);
    expect(decided.status).toBe("completed");
    expect(decided.result).toEqual({ content: "Envoyé." });
    expect(carriedOn.slice(runs)).toEqual([`approval:${request.id}`]);
    expect(told.slice(from)).toEqual([
      {
        channelId: conversation.channelId,
        id: `approval:${request.id}`,
        text: "Repris.",
      },
    ]);
    expect(await lastLine(conversation.channelId)).toEqual({
      lastMessage: "Repris.",
      sourceId: `approval:${request.id}`,
    });
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toBeNull();
  });

  test("la même, coupée après son résultat : rien n'est refait, et la personne l'apprend", async () => {
    const owner = await person();
    const conversation = await directConversation(owner);
    const { responsibilities, goal } = await goalIn(owner, conversation);
    const request = await openRequest(
      owner,
      conversation.botId,
      conversation.threadId,
      { kind: "responsibility", id: goal.id },
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffDuringTurn(owner, request);
    const from = told.length;
    const runs = carriedOn.length;
    const done = executed.length;

    await resumeTick({
      groupConversations: notInAGroup,
      responsibilityStore: responsibilities,
    })();

    expect(carriedOn.length).toBe(runs);
    expect(executed.length).toBe(done);
    expect(told.slice(from)).toEqual([
      {
        channelId: conversation.channelId,
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF_LINE,
      },
    ]);
    expect(await lastLine(conversation.channelId)).toEqual({
      lastMessage: RESUME_CUT_OFF_LINE,
      sourceId: `approval:${request.id}:cut-off`,
    });
    const decided = await approvalStore.get(owner.id, request.id);
    expect(decided.status).toBe("completed");
    expect(decided.result).toEqual({ content: "Envoyé." });
  });
});
