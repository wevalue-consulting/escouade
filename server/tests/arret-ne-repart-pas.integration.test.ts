// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  type TurnRunner,
  TurnStoppedError,
  TurnTimedOutError,
} from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction, currentApprovalContext } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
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
  approvalRequests,
  auditEvents,
  channelMemberships,
  channels,
  groupMessages,
  proactiveSettings,
  proactiveSuggestions,
  routineRuns,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import { createProactiveStore } from "../src/proactive/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createRoutineStore } from "../src/routines/store";
import { ThreadNotFoundError } from "../src/runtime/local-thread-platform";
import type { DeadlineLine } from "../src/runtime/postgres-agent-runner";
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
const routineStore = createRoutineStore(database);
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

/**
 * Une tâche lancée depuis un élément remarqué, par le vrai lanceur des tâches, avec ce lanceur de
 * tour. Relancé, le tour repartirait tout de suite : le test le verrait.
 */
async function tacheLancee(
  seeded: Awaited<ReturnType<typeof seed>>,
  runTurn: ReturnType<typeof tourSonde>,
) {
  const { owner, botId, own } = seeded;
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
      runTurn,
      auditStore,
    }),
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
  return { tasks, task, channel };
}

/** L'élément de file du tour de cette tâche. */
async function tourDeLaTache(taskId: string) {
  const [tour] = await database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, PROACTIVE_TASK_KIND),
        sql`${workItems.payload}->>'taskId' = ${taskId}`,
      ),
    );
  return tour;
}

describe("#603 : un tour arrêté entre deux pas ne repart pas", () => {
  test("une tâche : aucun second run, aucun courriel, la tâche ne se lit pas en échec, et le registre dit l'arrêt", async () => {
    const seeded = await seed();
    const { owner, botId } = seeded;
    const journal = nouveauJournal();
    const { tasks, task, channel } = await tacheLancee(
      seeded,
      tourSonde(runner, botId, journal),
    );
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
    const tour = await tourDeLaTache(task.id);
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

  /*
   * Escouade (#603, revue de la PR 616) : une tâche dont le tour atteint son délai n'est pas
   * relancée, mais la conversation le dit, comme avant #603 à son dernier run. Personne d'autre ne
   * dit à la personne que le délai est passé.
   */
  test("une tâche au délai, en plein clic : pas relancée, aucun courriel, et la conversation dit le délai", async () => {
    const seeded = await seed();
    const { owner, botId } = seeded;
    const journal = nouveauJournal();
    const { tasks, task, channel } = await tacheLancee(
      seeded,
      tourSonde(runner, botId, journal, {
        turnTimeoutMs: 50,
        abortGraceMs: 100,
      }),
    );
    await tasks.idle();
    await until(() => runClos(channel.threadId), "the stopped run to close");
    await Bun.sleep(500);
    await tasks.idle();

    expect(journal).toMatchObject({
      pas: 1,
      clicsCommences: 1,
      clicsFinis: 1,
      envois: 0,
    });
    const tour = await tourDeLaTache(task.id);
    expect(tour).toMatchObject({ attempts: 1, lastError: null });
    expect(tour?.finishedAt).not.toBeNull();
    await tasks.sweep();
    await tasks.idle();
    expect(journal.pas).toBe(1);
    // La dernière ligne de la conversation : le collègue IA dit qu'il n'a pas pu finir, et pourquoi.
    const [conversation] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, task.channelId));
    expect(conversation).toMatchObject({
      lastMessage: "I couldn't finish this: the run took longer than 1 minute.",
    });
    expect(conversation?.lastMessageSourceId ?? "").toEndWith(":failed");
    // Pas relancée, elle est à relire, pas « en échec ».
    expect((await taskStore.get(owner.id, task.id)).status).toBe(
      "ready_for_review",
    );
    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      initiatorKind: "deployment",
      payload: { bot: botId, stoppedBy: "deadline", work: "task" },
    });
  }, 30_000);

  async function repriseDeValidation(arret: "person" | "deadline") {
    const { owner, botId, own } = await seed();
    const journal = nouveauJournal();
    const avis: DeadlineLine[] = [];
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
      auditStore,
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
          run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: tourSonde(
        runner,
        botId,
        journal,
        arret === "deadline"
          ? { turnTimeoutMs: 50, abortGraceMs: 100 }
          : undefined,
      ),
      recordDeadlineLine: async (ligne) => {
        avis.push(ligne);
      },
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
    if (arret === "person")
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

    if (arret === "deadline") {
      const text =
        "Le résultat de l'action validée a été enregistré. Le délai a été atteint avant la fin du travail. Les étapes déjà effectuées ne seront pas répétées.";
      expect(avis).toEqual([
        {
          ownerUserId: owner.id,
          threadId: own.threadId,
          agentId: botId,
          id: `approval:${request.id}:deadline`,
          text,
        },
      ]);
      const [conversation] = await database
        .select()
        .from(channels)
        .where(eq(channels.id, own.id));
      // La source n'est pas celle d'un groupe : relue à plusieurs, la phrase resterait neutre.
      expect(conversation).toMatchObject({
        lastMessage: text,
        lastMessageSourceId: `approval:${request.id}:deadline`,
      });
    } else {
      expect(avis).toEqual([]);
    }
    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      initiatorKind: arret === "person" ? "person" : "deployment",
      targetId: botId,
      payload: {
        bot: botId,
        stoppedBy: arret,
        work: "approval_resume",
        thread: own.threadId,
        ref: request.id,
      },
    });
  }

  test(
    "une reprise de validation arrêtée par une personne reste silencieuse",
    () => repriseDeValidation("person"),
    30_000,
  );
  test(
    "une reprise de validation au délai écrit un seul avis et ne repart pas",
    () => repriseDeValidation("deadline"),
    30_000,
  );
});

/*
 * Escouade (#603, revue de la PR 616) : UNE ROUTINE QUI ATTENDAIT UNE VALIDATION, quand le tour qui
 * reprend sa conversation est arrêté. L'action validée est faite, une fois, et la demande est close ;
 * rien n'est retenté. Le passage de la routine n'a pas réussi : sauté pour le Stop d'une personne,
 * que la règle des dix échecs ne compte pas ; en échec pour le délai, qu'elle compte. Avant, il était
 * noté réussi (le mutant R2 de la revue survivait).
 */
describe("#603 : la routine qui attendait une validation, quand la reprise est arrêtée", () => {
  /** Une routine de la conversation, dont le passage attend une demande d'envoi validée. */
  async function routineEnAttente() {
    const { owner, botId, own } = await seed();
    const routineId = `${prefix}-routine-${randomUUID()}`;
    await database.insert(routines).values({
      id: routineId,
      ownerUserId: owner.id,
      agentId: botId,
      channelId: own.id,
      instruction: "Envoyer le devis chaque lundi.",
      cron: "0 9 * * 1",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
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
          initiator: { kind: "routine", id: routineId },
        },
      }),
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
    // Due avant tout ce qu'un autre fichier aurait laissé dans la même base.
    await database
      .update(workItems)
      .set({ runAt: new Date("1980-01-01T00:00:00Z") })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    return { owner, botId, own, routineId, routineRunId, request };
  }

  /** Un passage de la boucle des reprises, dont le tour repris finit par cette erreur. */
  async function reprendre(
    arret: Error,
    mode?:
      | "groupe"
      | "historique indisponible"
      | "conversation effacée"
      | "action en erreur"
      | "résultat inconnu",
  ) {
    const cas = await routineEnAttente();
    // La reprise retrouve l'accord consommé par un processus arrêté avant l'écriture du résultat.
    if (mode === "résultat inconnu")
      expect(
        await approvalStore.consume(
          cas.owner.id,
          cas.request.id,
          cas.request.action.actionDigest,
        ),
      ).toBe(true);
    const groupe = createGroupStore(database, randomUUID);
    if (mode === "groupe")
      await groupe.append({
        id: cas.request.id,
        ownerUserId: cas.owner.id,
        channelId: cas.own.id,
        agentId: cas.botId,
        threadId: cas.own.threadId,
        status: "waiting",
        text: "En attente de validation.",
        details: { approvalId: cas.request.id },
      });
    let pannesRestantes = mode === "historique indisponible" ? 2 : 0;
    let tentativesAvis = 0;
    const executees: unknown[] = [];
    const avis: DeadlineLine[] = [];
    let tours = 0;
    const tourArrete: TurnRunner = async () => {
      tours += 1;
      throw arret;
    };
    const tick = createApprovalResumeTick({
      // Escouade (#645) : personne n'est écartée ici.
      ecart: async () => null,
      approvalQueue: queue,
      approvalOwner: `${prefix}-replica`,
      approvalService,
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
        if (mode === "action en erreur") throw new Error("Échec de l'envoi.");
        return "Envoyé.";
      },
      database,
      auditStore,
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: createGroupConversations({
        ecart: async () => null,
        store: groupe,
        queue,
        owner: prefix,
        roster: async () => [],
        runTurn: tourArrete,
        caps: { maxDepth: 1, maxPerRun: 1 },
        mayAddress: async () => false,
        auditStore,
      }),
      approvalContinuationRunner: tourArrete,
      recordDeadlineLine: async (ligne) => {
        tentativesAvis += 1;
        if (mode === "conversation effacée")
          throw new ThreadNotFoundError(ligne.threadId);
        if (pannesRestantes > 0) {
          pannesRestantes -= 1;
          throw new Error("Historique provisoirement indisponible.");
        }
        avis.push(ligne);
      },
      channelStore,
      actorFor,
      sourceForCoordinationRun:
        createRunSources(database).sourceForCoordinationRun,
      notify: async () => undefined,
      busyRetry: { firstMs: 1, maxMs: 1, tries: 12 },
    });
    await tick();
    const [passage] = await database
      .select()
      .from(routineRuns)
      .where(eq(routineRuns.id, cas.routineRunId));
    const [reprise] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, cas.request.id),
        ),
      );
    return {
      ...cas,
      executees,
      avis,
      tours: () => tours,
      tentativesAvis: () => tentativesAvis,
      tick,
      passage,
      reprise,
    };
  }

  test("arrêtée par une personne : le passage est sauté, et la règle des dix échecs ne le compte pas", async () => {
    const {
      owner,
      botId,
      own,
      routineId,
      request,
      executees,
      avis,
      tours,
      tick,
      passage,
      reprise,
    } = await reprendre(
      new TurnStoppedError("The turn was stopped.", "person"),
    );

    // L'action validée, faite une fois ; la demande close ; la reprise finie, sans erreur.
    expect(executees).toHaveLength(1);
    expect(tours()).toBe(1);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    expect(reprise).toMatchObject({ attempts: 1, lastError: null });
    expect(reprise?.finishedAt).not.toBeNull();
    // Sauté, avec la raison de l'arrêt, et plus en attente.
    expect(passage).toMatchObject({
      status: "skipped",
      error: "The turn was stopped, so the routine did not finish.",
      waiting: null,
    });
    expect(passage?.finishedAt).not.toBeNull();
    expect(await routineStore.consecutiveFailures(routineId)).toBe(0);
    // Un passage de plus : rien ne repart.
    await tick();
    expect(tours()).toBe(1);
    expect(executees).toHaveLength(1);
    expect(avis).toEqual([]);
    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot: botId,
        stoppedBy: "person",
        work: "approval_resume",
        thread: own.threadId,
        ref: request.id,
      },
    ]);
  }, 30_000);

  test("arrêtée par son délai : le passage est en échec, et la règle des dix échecs le compte", async () => {
    const {
      owner,
      botId,
      own,
      routineId,
      request,
      executees,
      avis,
      tours,
      tick,
      passage,
      reprise,
    } = await reprendre(
      new TurnTimedOutError("The routine's turn was stopped after 600s."),
    );

    expect(executees).toHaveLength(1);
    expect(tours()).toBe(1);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    expect(reprise).toMatchObject({ attempts: 1, lastError: null });
    expect(reprise?.finishedAt).not.toBeNull();
    expect(passage).toMatchObject({
      status: "failed",
      error:
        "The turn reached its time limit and was stopped, so the routine did not finish.",
      waiting: null,
    });
    expect(passage?.finishedAt).not.toBeNull();
    expect(await routineStore.consecutiveFailures(routineId)).toBe(1);
    await tick();
    expect(tours()).toBe(1);
    expect(executees).toHaveLength(1);
    const text =
      "Le résultat de l'action validée a été enregistré. La tâche programmée a atteint son délai avant la fin. Les étapes déjà effectuées ne seront pas répétées.";
    expect(avis).toEqual([
      {
        ownerUserId: owner.id,
        threadId: own.threadId,
        agentId: botId,
        id: `approval:${request.id}:deadline`,
        text,
      },
    ]);
    const [conversation] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, own.id));
    expect(conversation?.lastMessage).toBe(text);
    const lignes = await arretsAuRegistre(owner.id);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      initiatorKind: "deployment",
      payload: {
        stoppedBy: "deadline",
        work: "approval_resume",
        ref: request.id,
      },
    });
  }, 30_000);
  test.each([
    ["action en erreur", "L'action validée a échoué.", 1],
    ["résultat inconnu", "Le résultat de l'action validée est inconnu.", 0],
  ] as const)(
    "l'avis au délai distingue %s",
    async (mode, bilan, executions) => {
      const cas = await reprendre(
        new TurnTimedOutError("Délai du tour."),
        mode,
      );
      await cas.tick();
      const texte = `${bilan} La tâche programmée a atteint son délai avant la fin. Les étapes déjà effectuées ne seront pas répétées.`;
      expect(cas.avis.map((ligne) => ligne.text)).toEqual([texte]);
      expect(cas.executees).toHaveLength(executions);
      expect(cas.tours()).toBe(1);
    },
  );

  test("le délai clôt la ligne de validation existante du groupe", async () => {
    const cas = await reprendre(
      new TurnTimedOutError("Délai du tour."),
      "groupe",
    );
    await cas.tick();
    const lignes = await database
      .select()
      .from(groupMessages)
      .where(eq(groupMessages.channelId, cas.own.id));
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ id: cas.request.id, status: "failed" });
    expect(lignes[0]?.text).toContain(
      "La tâche programmée a atteint son délai",
    );
    expect(cas.avis).toBeEmpty();
    expect(cas.tours()).toBe(1);
    expect(cas.executees).toHaveLength(1);
  });

  test("une panne d'historique ne rejoue que l'avis de délai", async () => {
    const cas = await reprendre(
      new TurnTimedOutError("Délai du tour."),
      "historique indisponible",
    );
    expect(cas.avis).toBeEmpty();
    expect(cas.passage?.status).toBe("failed");
    expect((await approvalStore.get(cas.owner.id, cas.request.id)).status).toBe(
      "completed",
    );
    const reprise = and(
      eq(workItems.kind, "approval.resume"),
      eq(workItems.key, cas.request.id),
    );
    // Un réplica a pris le cinquième essai puis s'est arrêté après avoir clos le tour.
    await database
      .update(workItems)
      .set({
        attempts: 5,
        claimedBy: "replica-interrompu",
        leaseUntil: new Date(0),
        runAt: new Date(0),
      })
      .where(reprise);
    // Le sixième passage ne peut toujours pas écrire. Seul l'avis reste en file.
    const journal = spyOn(console, "error").mockImplementation(() => {});
    try {
      await cas.tick();
      // #684 : un seul diagnostic, qui dit la suite.
      expect(journal).toHaveBeenCalledTimes(1);
      expect(JSON.parse(journal.mock.calls[0]![0])).toMatchObject({
        type: "approval-resume-error",
        error: expect.stringContaining("Sa remise sera retentée."),
      });
    } finally {
      journal.mockRestore();
    }
    const [rendue] = await database.select().from(workItems).where(reprise);
    expect(rendue).toMatchObject({
      attempts: 6,
      claimedBy: null,
      finishedAt: null,
    });
    expect(cas.avis).toBeEmpty();
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(reprise);
    await cas.tick();
    await cas.tick();
    expect(cas.avis).toHaveLength(1);
    expect(cas.tours()).toBe(1);
    expect(cas.executees).toHaveLength(1);
  });

  test("une conversation effacée clôt l'avis de validation au premier passage", async () => {
    const journal = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cas = await reprendre(
        new TurnTimedOutError("Délai du tour."),
        "conversation effacée",
      );
      expect(cas.reprise).toMatchObject({
        attempts: 1,
        claimedBy: null,
        lastError:
          "La conversation est introuvable. L'avis de délai est abandonné.",
      });
      expect(cas.reprise?.finishedAt).toBeInstanceOf(Date);
      await database
        .update(workItems)
        .set({ runAt: new Date(0) })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, cas.request.id),
          ),
        );
      await cas.tick();
      expect(cas.tentativesAvis()).toBe(1);
      expect(cas.avis).toBeEmpty();
      expect(cas.tours()).toBe(1);
      expect(cas.executees).toHaveLength(1);
      expect(
        journal.mock.calls.map(([ligne]) => JSON.parse(String(ligne))),
      ).toEqual([
        expect.objectContaining({
          type: "approval-deadline-thread-gone",
        }),
      ]);
    } finally {
      journal.mockRestore();
    }
  });
});
