// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { and, eq, inArray, sql } from "drizzle-orm";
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
  approvalRequests,
  auditEvents,
  channelMemberships,
  channels,
  proactiveSettings,
  proactiveSuggestions,
  users,
  workItems,
} from "../src/db/schema";
import { createProactiveStore } from "../src/proactive/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createTaskRunner } from "../src/tasks/runner";
import { PROACTIVE_TASK_KIND } from "../src/tasks/state";
import { createTaskStore } from "../src/tasks/store";
import { createTaskTurn } from "../src/tasks/turn";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { runnerSansBase } from "./support/runner-local";
import { nouveauJournal, tourSonde, until } from "./support/sonde-arret";

/*
 * Escouade (#603, revue de la PR 616) : UN TOUR ARRÊTÉ NE REPART PAS.
 *
 * Le Stop d'une personne entre deux pas du modèle, pendant qu'un outil du tour s'exécute, arrête le
 * tour avant le pas suivant (`arret-entre-deux-pas.test.ts`). Il finissait pourtant comme un échec
 * ordinaire, et l'appelant relançait le tour : une tâche dix secondes plus tard, une reprise de
 * validation jusqu'à cinq fois. Le tour relancé refaisait ce que l'arrêt avait empêché : le courriel
 * du pas suivant partait quand même.
 *
 * Ici, le vrai lanceur des tâches et la vraie boucle des reprises, sur la base de test, avec la sonde
 * de la revue de la PR 574 (`support/sonde-arret.ts`) : le vrai runner, le vrai `RunBuiltAgent`, un
 * clic lent, et un faux modèle qui envoie le courriel au pas d'après. Le Stop tombe pendant le clic.
 * Aucun second run, aucun courriel, rien n'est dit en échec, et le registre dit l'arrêt.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `arret-ne-repart-pas-${randomUUID()}`;
const runner = runnerSansBase();
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const proactive = createProactiveStore(database);
const queue = createWorkQueue(database);
const approvalStore = createApprovalStore(database);
const approvalService = createApprovalService(approvalStore);
const taskStore = createTaskStore(database);
const auditStore = createAuditStore(database);
const people: string[] = [];
const bots: string[] = [];

const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

afterAll(async () => {
  const theirs = await database
    .select({ id: channelMemberships.channelId })
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, people));
  const approvals = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, people));
  await database
    .delete(workItems)
    .where(
      sql`${workItems.payload}->>'ownerUserId' in ${people} or (${workItems.kind} = 'approval.resume' and ${workItems.key} in ${approvals.length ? approvals.map((row) => row.id) : [""]})`,
    );
  if (theirs.length)
    await database.delete(channels).where(
      inArray(
        channels.id,
        theirs.map((row) => row.id),
      ),
    );
  await database.delete(users).where(inArray(users.id, people));
  if (bots.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, bots));
    await database.delete(agents).where(inArray(agents.id, bots));
  }
  runner.dispose();
  await database.$client.close();
});

/** Une personne, son collègue IA, et leur conversation directe. */
async function seed() {
  const id = `${prefix}-person-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Arrêt" });
  people.push(id);
  const owner = await actorFor(id);
  const bot = await profileStore.create(owner, {
    name: "Ada",
    title: "Tester",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  bots.push(bot.id);
  const own = await channelStore.direct(owner, bot.id);
  return { owner, botId: bot.id, own };
}

/** Les lignes `agent.turn_stopped` de cette personne. */
async function arretsAuRegistre(ownerUserId: string) {
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "agent.turn_stopped"),
        eq(auditEvents.actorUserId, ownerUserId),
      ),
    );
}

/** Le run de la conversation est clos : aucun run n'y tourne ni ne s'arrête. */
function runClos(threadId: string): boolean {
  const store = ɵGLOBAL_STORE.peek(threadId);
  return !store?.isRunning && !store?.stopRequested;
}

/** Ce que fait la route `agent/stop` du runtime quand la personne appuie sur Stop. */
const stopDeLaPersonne = (threadId: string, ownerId: string) =>
  runner.stop({ threadId, ownerId });

describe("#603 : un tour arrêté par une personne entre deux pas ne repart pas", () => {
  test("une tâche : aucun second run, aucun courriel, la tâche ne se lit pas en échec, et le registre dit l'arrêt", async () => {
    const { owner, botId, own } = await seed();
    const journal = nouveauJournal();
    const tasks = createTaskRunner({
      database,
      store: taskStore,
      channels: channelStore,
      actorFor,
      queue,
      owner: `${prefix}-worker`,
      scopeFor: async (ownerUserId, channelId, agentId) => {
        const channel = await channelStore.get(
          await actorFor(ownerUserId),
          channelId,
        );
        return channel
          ? { ownerUserId, channelId, agentId, threadId: channel.threadId }
          : null;
      },
      runTask: createTaskTurn({
        channels: channelStore,
        actorFor,
        runTurn: tourSonde(runner, botId, journal),
        auditStore,
      }),
      // Relancé, le tour repartirait tout de suite : le test le verrait.
      retryMs: 50,
      busyRetry: { firstMs: 20, maxMs: 20, tries: 12 },
    });
    const settingId = randomUUID();
    await database.insert(proactiveSettings).values({
      id: settingId,
      ownerUserId: owner.id,
      agentId: botId,
      channelId: own.id,
      threadId: `${prefix}-check-ins-${randomUUID()}`,
    });
    const [raised] = await database
      .insert(proactiveSuggestions)
      .values({
        id: randomUUID(),
        ownerUserId: owner.id,
        agentId: botId,
        settingId,
        runId: `${prefix}-run`,
        title: "Clique, puis préviens l'équipe",
        detail: "Clique, puis préviens l'équipe par courriel.",
        sourceApp: "Gmail",
        sourceRef: "gmail/search",
        sourceLink: "https://mail.example.test/m/1",
      })
      .returning();
    if (!raised) throw new Error("No item.");

    const task = await tasks.startFromItem({
      ownerUserId: owner.id,
      item: await proactive.resolveSuggestion(owner.id, raised.id, "started"),
    });
    const channel = await channelStore.get(owner, task.channelId);
    if (!channel) throw new Error("The task has no conversation.");
    await until(() => journal.clicsCommences > 0, "the click to start");
    expect(await stopDeLaPersonne(channel.threadId, owner.id)).toBe(true);
    await tasks.idle();
    await until(() => runClos(channel.threadId), "the stopped run to close");
    // Plus longtemps que l'attente d'une relance, et que celle d'une conversation occupée.
    await Bun.sleep(500);
    await tasks.idle();

    // Un seul pas, le clic fini, et le courriel du pas suivant n'est jamais parti.
    expect(journal).toMatchObject({
      pas: 1,
      clicsCommences: 1,
      clicsFinis: 1,
      envois: 0,
    });
    // Le tour est fini, à son premier run : rien ne le reprend.
    const [tour] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, PROACTIVE_TASK_KIND),
          sql`${workItems.payload}->>'taskId' = ${task.id}`,
        ),
      );
    expect(tour).toMatchObject({ attempts: 1, lastError: null });
    expect(tour?.finishedAt).not.toBeNull();
    await tasks.sweep();
    await tasks.idle();
    expect(journal.pas).toBe(1);
    // « À relire » : ni « échec », ni « au travail », et pas de « je n'ai pas pu finir ».
    const lue = await taskStore.get(owner.id, task.id);
    expect(lue.status).toBe("ready_for_review");
    const [conversation] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, task.channelId));
    expect(conversation?.lastMessageSourceId ?? "").not.toEndWith(":failed");
    // Le registre : quel collègue IA, qui a arrêté, quel travail, dans quelle conversation.
    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      initiatorKind: "person",
      targetType: "agent",
      targetId: botId,
      payload: {
        bot: botId,
        stoppedBy: "person",
        work: "task",
        thread: channel.threadId,
      },
    });
  }, 30_000);

  test("une reprise de validation : aucun second run, aucun courriel, la demande est close, et le registre dit l'arrêt", async () => {
    const { owner, botId, own } = await seed();
    const journal = nouveauJournal();
    const executees: unknown[] = [];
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
          threadId: own.threadId,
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
    await approvalService.decide(owner.id, request.id, "allow_once");
    const tick = createApprovalResumeTick({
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
      auditStore,
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
          run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: tourSonde(runner, botId, journal),
      channelStore,
      actorFor,
      sourceForCoordinationRun:
        createRunSources(database).sourceForCoordinationRun,
      notify: async () => undefined,
      busyRetry: { firstMs: 1, maxMs: 1, tries: 12 },
    });
    /** Due avant tout ce qu'un autre fichier aurait laissé dans la même base. */
    const dueFirst = () =>
      database
        .update(workItems)
        .set({ runAt: new Date("1980-01-01T00:00:00Z") })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, request.id),
          ),
        );
    const reprise = async () => {
      const [row] = await database
        .select()
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, request.id),
          ),
        );
      return row;
    };

    await dueFirst();
    const passage = tick();
    await until(() => journal.clicsCommences > 0, "the click to start");
    expect(await stopDeLaPersonne(own.threadId, owner.id)).toBe(true);
    await passage;
    await until(() => runClos(own.threadId), "the stopped run to close");

    expect(journal).toMatchObject({
      pas: 1,
      clicsCommences: 1,
      clicsFinis: 1,
      envois: 0,
    });
    // L'action validée, faite une fois ; la demande close ; la reprise finie, sans erreur.
    expect(executees).toHaveLength(1);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const finie = await reprise();
    expect(finie).toMatchObject({ attempts: 1, lastError: null });
    expect(finie?.finishedAt).not.toBeNull();

    // Un passage de plus, la reprise due : rien ne repart.
    await dueFirst();
    await tick();
    await Bun.sleep(50);
    expect(journal).toMatchObject({ pas: 1, envois: 0 });
    expect(executees).toHaveLength(1);

    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      initiatorKind: "person",
      targetId: botId,
      payload: {
        bot: botId,
        stoppedBy: "person",
        work: "approval_resume",
        thread: own.threadId,
        ref: request.id,
      },
    });
  }, 30_000);
});
