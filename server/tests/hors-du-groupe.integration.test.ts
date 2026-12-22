// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { createTurnRunner, type TurnRunner } from "@openbot/toolkit/run-turn";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { type Observable, of } from "rxjs";
import { auditRoutineStore } from "../src/admin/controls";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { ApprovalAction } from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { TourRefuseParLeBudget } from "../src/consommation/budget";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalConversationGrants,
  approvalRequests,
  channelMemberships,
  channels,
  channelThreads,
  groupBotThreads,
  routineRuns,
  routines,
  users,
} from "../src/db/schema";
import {
  responsibilities,
  responsibilityRuns,
} from "../src/db/schema/responsibilities";
import { localThreads } from "../src/db/schema/threads";
import { workItems } from "../src/db/schema/work";
import { callTool, useRoutineTools } from "../src/plugins/builtin-routines";
import { useGoalTools } from "../src/responsibilities/chat-tools";
import { createResponsibilityRoutes } from "../src/responsibilities/routes";
import { createResponsibilityStore } from "../src/responsibilities/store";
import { ResponsibilityGroupError } from "../src/responsibilities/types";
import { createServerResponsibilityEngine } from "../src/responsibilities/wiring";
import { createRoutineRoutes } from "../src/routines/routes";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore, RoutineGroupError } from "../src/routines/store";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * UNE TÂCHE PROGRAMMÉE ET UN OBJECTIF NE PUBLIENT JAMAIS DANS UN GROUPE (`channels/hors-du-groupe.ts`).
 *
 * Sur Postgres, avec les vrais magasins, le vrai lanceur, le vrai tour et le vrai fil durable. Seul le
 * collègue IA est faux : il répond toujours la même phrase.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profils = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const canaux = createChannelStore(
  database,
  profils,
  createThreadIdentity("test-hors-du-groupe"),
);
const directe = (ownerUserId: string, agentId: string) =>
  canaux.direct({ id: ownerUserId, role: "user" }, agentId, {
    horsDuGroupe: true,
  });
const registre: AuditEventInput[] = [];
const taches = auditRoutineStore(
  createRoutineStore(database, {
    directe: async (ownerUserId, agentId) =>
      (await directe(ownerUserId, agentId)).id,
  }),
  {
    async insert(event) {
      registre.push(event);
    },
  },
);
const resolveTarget = async (
  ownerUserId: string,
  agentId: string,
  channelId: string,
) => {
  const canal = await canaux.get({ id: ownerUserId, role: "user" }, channelId);
  return canal?.agentIds.includes(agentId)
    ? { threadId: canal.threadId }
    : null;
};
const objectifs = createResponsibilityStore(database, {
  resolveTarget,
  ecart: async () => null,
  directe,
});

const REPONSE = "Rien à signaler ce matin.";
const AVIS_TACHE =
  "Cette tâche programmée visait une conversation de groupe. Elle publie désormais ici : une tâche programmée ne publie jamais dans un groupe.";
const AVIS_OBJECTIF =
  "Cet objectif visait une conversation de groupe. Ses réponses arrivent désormais ici : un objectif ne publie jamais dans un groupe.";

class Collegue extends AbstractAgent {
  run(input: RunAgentInput): Observable<BaseEvent> {
    const messageId = randomUUID();
    const { runId, threadId } = input;
    return of(
      ...([
        { type: EventType.RUN_STARTED, runId, threadId },
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: REPONSE },
        { type: EventType.TEXT_MESSAGE_END, messageId },
        { type: EventType.RUN_FINISHED, runId, threadId },
      ] as BaseEvent[]),
    );
  }
}
const durable = new PostgresAgentRunner({ database });
const plateforme = createLocalThreadPlatform(durable);
const tour = createTurnRunner({
  admission: async ({ signal }) => signal ?? new AbortController().signal,
  intelligence: plateforme,
  runner: serverRunnerView(durable),
  buildAgentFor: async () => new Collegue({ agentId: "collegue" }),
});

function lanceur(runTurn: TurnRunner = tour, ouvrir = directe) {
  return createRoutineRunner({
    routineStore: taches,
    channelStore: canaux,
    runTurn,
    auditStore: { insert: async () => {} },
    ecart: async () => null,
    directe: ouvrir,
    ecrireDansLeFil: (line) => durable.recordDeadlineLine(line),
  });
}

const personnes: string[] = [];
const collegues: string[] = [];

afterEach(async () => {
  useRoutineTools(null);
  useGoalTools(null);
  registre.length = 0;
  await durable.flush();
  if (personnes.length === 0) return;
  const siennes = await database
    .selectDistinct({ id: channelMemberships.channelId })
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, personnes));
  const ids = siennes.map(({ id }) => id);
  const runs = await database
    .select({ id: responsibilityRuns.id })
    .from(responsibilityRuns)
    .innerJoin(
      responsibilities,
      eq(responsibilities.id, responsibilityRuns.responsibilityId),
    )
    .where(inArray(responsibilities.ownerUserId, personnes));
  if (runs.length > 0)
    await database.delete(workItems).where(
      inArray(
        workItems.key,
        runs.map(({ id }) => id),
      ),
    );
  await database
    .delete(localThreads)
    .where(inArray(localThreads.ownerId, personnes));
  if (ids.length > 0) {
    await database
      .delete(channelThreads)
      .where(inArray(channelThreads.channelId, ids));
    await database.delete(channels).where(inArray(channels.id, ids));
  }
  for (const id of collegues.splice(0)) {
    await database.delete(agentProfiles).where(eq(agentProfiles.agentId, id));
    await database.delete(agents).where(eq(agents.id, id));
  }
  await database.delete(users).where(inArray(users.id, personnes.splice(0)));
});

afterAll(async () => {
  durable.dispose();
  await database.$client.close();
});

async function personne(): Promise<AgentActor> {
  const id = `hors-du-groupe-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Personne" });
  personnes.push(id);
  return { id, role: "user" };
}

async function collegue(alice: AgentActor) {
  const { id } = await profils.create(alice, {
    name: "Budget",
    title: "Budget",
    roleDescription: "Suivre le budget.",
    visibility: "private",
  });
  collegues.push(id);
  return id;
}

/** Une personne, un collègue IA et leur conversation directe. */
async function directeDAlice() {
  const alice = await personne();
  const bot = await collegue(alice);
  const canal = await canaux.create(alice, [bot]);
  return { alice, bot, canal };
}

/** Une autre personne arrive dans la conversation : elle devient un groupe. */
async function arrive(channelId: string) {
  const bob = await personne();
  await database
    .insert(channelMemberships)
    .values({ channelId, userId: bob.id });
  await database.insert(channelThreads).values({
    channelId,
    userId: bob.id,
    threadId: `fil-${randomUUID()}`,
  });
  return bob;
}

/** Un groupe à deux collègues IA, et le fil où le premier y répond à la personne. */
async function groupeDAlice() {
  const alice = await personne();
  const bot = await collegue(alice);
  const groupe = await canaux.create(alice, [bot, await collegue(alice)]);
  const threadId = `fil-${randomUUID()}`;
  await database.insert(groupBotThreads).values({
    ownerUserId: alice.id,
    channelId: groupe.id,
    agentId: bot,
    threadId,
  });
  return { alice, bot, groupe, threadId };
}

const tache = (alice: AgentActor, bot: string, channelId: string) =>
  taches.create({
    ownerUserId: alice.id,
    agentId: bot,
    channelId,
    title: "Point du jour",
    instruction: "Faire le point.",
    cron: "0 9 * * *",
    timezone: "Europe/Paris",
  });

async function passage(runner: ReturnType<typeof lanceur>, routineId: string) {
  const { runId } = await taches.insertRun(routineId);
  await runner.run(runId);
  await durable.flush();
  const [run] = await database
    .select({ status: routineRuns.status, error: routineRuns.error })
    .from(routineRuns)
    .where(eq(routineRuns.id, runId));
  return run;
}

async function canalDe(routineId: string) {
  const [row] = await database
    .select({ channelId: routines.channelId })
    .from(routines)
    .where(eq(routines.id, routineId));
  return row?.channelId ?? "";
}

async function paroles(threadId: string) {
  const [row] = await database
    .select({ messages: localThreads.messages })
    .from(localThreads)
    .where(eq(localThreads.id, threadId));
  return ((row?.messages ?? []) as { role: string; content?: unknown }[])
    .filter(({ role }) => role === "assistant")
    .map(({ content }) => content);
}

/** « Pour cette conversation », répondu par cette personne dans ce fil. */
async function permettre(qui: AgentActor, bot: string, threadId: string) {
  const id = randomUUID();
  await database.insert(approvalRequests).values({
    id,
    ownerUserId: qui.id,
    runId: id,
    toolCallId: id,
    actionDigest: id,
    action: {} as ApprovalAction,
    status: "completed",
    decision: "allow_conversation",
  });
  await database.insert(approvalConversationGrants).values({
    id,
    ownerUserId: qui.id,
    threadId,
    approvalId: id,
    botId: bot,
    toolRef: "carnet/post_note",
    effect: "write",
    scope: "carnet",
  });
  return id;
}
const retirer = (id: string) =>
  database
    .update(approvalConversationGrants)
    .set({ revokedAt: new Date() })
    .where(eq(approvalConversationGrants.id, id));

/** Toutes les conversations de la personne. */
async function directes(alice: AgentActor) {
  const { channels: siennes } = await canaux.list(alice, { limit: 50 });
  return siennes.map(({ id }) => id).sort();
}

async function apercu(channelId: string) {
  const [row] = await database
    .select({ lastMessage: channels.lastMessage })
    .from(channels)
    .where(eq(channels.id, channelId));
  return row?.lastMessage ?? null;
}

async function ailleurs(alice: AgentActor, channelId: string) {
  const canal = await canaux.get(alice, channelId);
  if (!canal) throw new Error("La conversation n'est pas la sienne.");
  const membres = await database
    .select({ userId: channelMemberships.userId })
    .from(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  expect(canal.agentIds).toHaveLength(1);
  expect(membres).toEqual([{ userId: alice.id }]);
  return canal;
}

/** Le serveur assemblé n'est lancé par aucun test : son branchement se lit. */
test("le serveur donne la conversation directe à la tâche, à son lanceur et à l'objectif", () => {
  const index = readFileSync(
    join(import.meta.dir, "..", "src", "index.ts"),
    "utf8",
  ).replace(/\s+/g, " ");
  expect(index).toContain(
    "channelStore.direct(await actorFor(ownerUserId), agentId, { horsDuGroupe: true, })",
  );
  expect(index.split("directe: conversationDirecte,")).toHaveLength(3);
  expect(index).toContain(
    "(await conversationDirecte(ownerUserId, agentId)).id",
  );
  expect(
    index.split(
      "ecrireDansLeFil: (line) => durableRunner.recordDeadlineLine(line),",
    ),
  ).toHaveLength(3);
});

describe("la conversation directe d'une tâche ou d'un objectif", () => {
  test("n'est jamais celle où une autre personne est arrivée, sans changer le sujet en cours", async () => {
    const { alice, bot, canal } = await directeDAlice();
    expect((await directe(alice.id, bot)).id).toBe(canal.id);
    await arrive(canal.id);
    // Le sujet en cours, lui, ne dépend que du nombre de collègues IA.
    expect((await canaux.direct(alice, bot)).id).toBe(canal.id);
    const nouvelle = await directe(alice.id, bot);
    expect(nouvelle.id).not.toBe(canal.id);
    await ailleurs(alice, nouvelle.id);
    expect((await directe(alice.id, bot)).id).toBe(nouvelle.id);
  });

  test("n'est jamais celle où un accord de la personne est en vigueur", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const accord = await permettre(alice, bot, canal.threadId);
    // Le sujet en cours ne change pas : c'est là que la personne parle.
    expect((await canaux.direct(alice, bot)).id).toBe(canal.id);
    const autre = await directe(alice.id, bot);
    expect(autre.id).not.toBe(canal.id);
    expect((await directe(alice.id, bot)).id).toBe(autre.id);
    // Un accord retiré ne compte plus, ni celui d'une autre personne.
    await retirer(accord);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, autre.id));
    await permettre(await personne(), bot, canal.threadId);
    expect((await directe(alice.id, bot)).id).toBe(canal.id);
  });
});

describe("le passage d'une tâche programmée", () => {
  test("quand sa conversation est devenue un groupe, publie dans la directe et le dit une seule fois", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    registre.length = 0;

    expect(await passage(lanceur(), id)).toEqual({
      status: "succeeded",
      error: null,
    });
    const nouvelle = await ailleurs(alice, await canalDe(id));
    expect(nouvelle.id).not.toBe(canal.id);
    expect(await paroles(nouvelle.threadId)).toEqual([REPONSE, AVIS_TACHE]);
    expect(await apercu(nouvelle.id)).toBe(REPONSE);
    // Rien dans le groupe, ni dans le fil que la personne y avait.
    expect(await apercu(canal.id)).toBeNull();
    expect(await paroles(canal.threadId)).toEqual([]);
    expect(registre).toEqual([
      expect.objectContaining({
        eventType: "routine.updated",
        targetId: id,
        payload: expect.objectContaining({
          cause: "group",
          from: canal.id,
          to: nouvelle.id,
        }),
      }),
    ]);

    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(nouvelle.id);
    expect(await paroles(nouvelle.threadId)).toEqual([
      REPONSE,
      AVIS_TACHE,
      REPONSE,
    ]);
    expect(registre).toHaveLength(1);
  }, 30_000);

  test("dans une directe déjà ouverte, l'avis précède la réponse ; il est lu même si le tour échoue", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    // La directe a déjà un fil : une autre tâche y a tourné.
    await arrive(canal.id);
    const ouverte = await directe(alice.id, bot);
    await passage(lanceur(), (await tache(alice, bot, ouverte.id)).id);

    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(ouverte.id);
    expect(await paroles(ouverte.threadId)).toEqual([
      REPONSE,
      AVIS_TACHE,
      REPONSE,
    ]);

    // Une seconde tâche visait le même groupe : elle a son avis à elle, même si son tour échoue.
    const autre = await tache(alice, bot, ouverte.id);
    await database
      .update(routines)
      .set({ channelId: canal.id })
      .where(eq(routines.id, autre.id));
    const echec = lanceur(async () => {
      throw new Error("the model refused");
    });
    expect((await passage(echec, autre.id))?.status).toBe("failed");
    expect(await paroles(ouverte.threadId)).toEqual([
      REPONSE,
      AVIS_TACHE,
      REPONSE,
      AVIS_TACHE,
    ]);
  }, 30_000);

  test("trois passages, avec un accord dans la directe : une seule conversation de plus, un seul avis", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    const parlee = await directe(alice.id, bot);
    await permettre(alice, bot, parlee.threadId);
    await passage(lanceur(), id);
    const retenue = await ailleurs(alice, await canalDe(id));
    expect(retenue.id).not.toBe(parlee.id);
    // Un accord donné ensuite dans cette conversation ne la fait pas changer.
    await permettre(alice, bot, retenue.threadId);
    await passage(lanceur(), id);
    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(retenue.id);
    expect(await directes(alice)).toEqual(
      [canal.id, parlee.id, retenue.id].sort(),
    );
    expect(await paroles(retenue.threadId)).toEqual([
      REPONSE,
      AVIS_TACHE,
      REPONSE,
      REPONSE,
    ]);
    expect(await paroles(parlee.threadId)).toEqual([]);
  }, 30_000);

  test("deux passages au même moment n'ouvrent qu'une conversation et n'écrivent qu'un avis", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    const parlee = await directe(alice.id, bot);
    await permettre(alice, bot, parlee.threadId);
    // Deux serveurs : chacun lit que la conversation est un groupe avant que l'autre ne la déplace.
    const ensemble = Promise.withResolvers<void>();
    let arrives = 0;
    const lance = () =>
      lanceur(tour, async (...qui) => {
        arrives += 1;
        if (arrives === 2) ensemble.resolve();
        await ensemble.promise;
        return directe(...qui);
      });
    await Promise.all([passage(lance(), id), passage(lance(), id)]);
    const retenue = await ailleurs(alice, await canalDe(id));
    expect(await directes(alice)).toEqual(
      [canal.id, parlee.id, retenue.id].sort(),
    );
    const dits = await paroles(retenue.threadId);
    expect(dits.filter((dit) => dit === AVIS_TACHE)).toHaveLength(1);
    expect(dits).toContain(REPONSE);
  }, 30_000);

  test("un tour refusé avant de commencer laisse l'avis dans la liste des conversations", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    const refuse = lanceur(async () => {
      throw new TourRefuseParLeBudget("Votre budget est atteint.");
    });
    expect((await passage(refuse, id))?.status).toBe("skipped");
    expect(await apercu(await canalDe(id))).toBe(AVIS_TACHE);
    expect(await apercu(canal.id)).toBeNull();
  });

  test("sans conversation directe possible, rien ne tourne et la tâche reste où elle est", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    const tours: unknown[] = [];
    const run = await passage(
      lanceur(
        async (input) => {
          tours.push(input);
          return { replyText: REPONSE };
        },
        async () => {
          // Une panne de la base : le pilote y joint la requête et ses valeurs.
          await database.execute(sql`select ${"à ne pas montrer"}::int`);
          throw new Error("inatteignable");
        },
      ),
      id,
    );
    expect(run?.status).toBe("skipped");
    expect(run?.error).toContain("never posts into a group");
    expect(run?.error).not.toContain("Failed query");
    expect(tours).toEqual([]);
    expect(await canalDe(id)).toBe(canal.id);
    expect(await apercu(canal.id)).toBeNull();
  });

  test("une tâche changée pendant ce temps garde le choix de la personne", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    const choisie = await canaux.create(alice, [bot]);
    await taches.update(alice.id, id, { channelId: choisie.id });
    const ailleursEncore = await canaux.create(alice, [bot]);
    expect(
      await taches.deplacer(alice.id, id, canal.id, ailleursEncore.id),
    ).toBe(false);
    const bob = await personne();
    expect(
      await taches.deplacer(bob.id, id, choisie.id, ailleursEncore.id),
    ).toBe(false);
    expect(await canalDe(id)).toBe(choisie.id);
  });
});

describe("une tâche programmée demandée pour un groupe", () => {
  test("par son nom, à la création comme au changement, elle est refusée", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    await expect(tache(alice, bot, groupe.id)).rejects.toBeInstanceOf(
      RoutineGroupError,
    );
    const seule = await canaux.create(alice, [bot]);
    const { id } = await tache(alice, bot, seule.id);
    await expect(
      taches.update(alice.id, id, { channelId: groupe.id }),
    ).rejects.toBeInstanceOf(RoutineGroupError);
    await arrive(seule.id);
    await expect(tache(alice, bot, seule.id)).rejects.toBeInstanceOf(
      RoutineGroupError,
    );
    expect(await canalDe(id)).toBe(seule.id);
  });

  test("par l'outil du collègue IA dans le groupe, elle vise la directe et la réponse le dit", async () => {
    const { alice, bot, groupe, threadId } = await groupeDAlice();
    useRoutineTools(taches);
    const demander = (args: object) =>
      callTool(
        {
          url: "builtin://routines/",
          actorId: alice.id,
          botId: bot,
          threadId,
        } as never,
        "create_routine",
        { instruction: "Faire le point.", cron: "0 9 * * *", ...args },
      );
    const faite = JSON.stringify(await demander({}));
    expect(faite).toContain("never posts into a group");
    expect(faite).toContain("Tell them so");
    const [mienne, ...reste] = await taches.listFor(alice.id);
    expect(reste).toEqual([]);
    await ailleurs(alice, mienne?.channelId ?? "");
    // Le groupe nommé en toutes lettres : un refus, avec quoi faire à la place.
    const nommee = await demander({ channelId: groupe.id });
    expect(nommee.isError).toBe(true);
    expect(JSON.stringify(nommee)).toContain("Leave channelId out");
    expect(await taches.listFor(alice.id)).toHaveLength(1);
    // Demandée dans la directe, rien à dire en plus.
    const canal = await canaux.get(alice, mienne?.channelId ?? "");
    const ordinaire = await callTool(
      {
        url: "builtin://routines/",
        actorId: alice.id,
        botId: bot,
        threadId: canal?.threadId,
      } as never,
      "create_routine",
      { instruction: "Relire le budget.", cron: "0 10 * * *" },
    );
    expect(ordinaire.isError).toBeFalsy();
    expect(JSON.stringify(ordinaire)).not.toContain("group");
  });

  test("un calendrier refusé n'ouvre pas de conversation", async () => {
    const { alice, bot, threadId } = await groupeDAlice();
    await expect(
      taches.create({
        ownerUserId: alice.id,
        agentId: bot,
        threadId,
        instruction: "Faire le point.",
        cron: "* * * * *",
      }),
    ).rejects.toThrow(/15 minutes/);
    const { channels: liste } = await canaux.list(alice, { limit: 50 });
    expect(liste).toHaveLength(1);
  });

  test("le fil de groupe d'une autre personne ne compte pas", async () => {
    const { bot, threadId } = await groupeDAlice();
    const bob = await personne();
    // Le refus ordinaire : ils n'ont aucune conversation, et rien ne s'ouvre à la place.
    await expect(
      taches.conversationFor(bob.id, bot, { threadId }),
    ).rejects.toThrow(/no conversation for me to post into/);
  });

  test("les conversations proposées ne comptent aucun groupe", async () => {
    const { alice, bot } = await groupeDAlice();
    const seule = await canaux.create(alice, [bot]);
    // Une seule reste possible : elle est prise sans question.
    expect(await taches.conversationFor(alice.id, bot, {})).toEqual({
      channelId: seule.id,
      horsDuGroupe: false,
    });
    await arrive(seule.id);
    await expect(taches.conversationFor(alice.id, bot, {})).rejects.toThrow();
  });
});

test("la page reçoit une phrase pour la personne, et rien n'est créé", async () => {
  const { alice, bot, groupe } = await groupeDAlice();
  const commeAlice: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", { ...alice, email: "alice@example.test" } as never);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/taches", createRoutineRoutes(taches, commeAlice));
  app.route(
    "/objectifs",
    createResponsibilityRoutes(
      objectifs,
      { ingest: async () => ({}) as never },
      commeAlice,
    ),
  );
  const commun = { agentId: bot, channelId: groupe.id, title: "Budget" };
  const envois: [string, object][] = [
    ["/taches", { instruction: "Faire le point.", cron: "0 9 * * *" }],
    ["/objectifs", { instruction: "Suivre.", successCriteria: "Clos." }],
  ];
  for (const [chemin, corps] of envois) {
    const reponse = await app.request(chemin, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...commun, ...corps }),
    });
    expect(reponse.status).toBe(400);
    expect(await reponse.json()).toMatchObject({ code: "group.direct_only" });
  }
  expect(await taches.listFor(alice.id)).toEqual([]);
  expect(await objectifs.list(alice.id)).toEqual([]);
});

describe("un objectif", () => {
  const consigne = {
    title: "Budget",
    instruction: "Suivre le budget.",
    successCriteria: "Le budget est clos.",
  };
  const objectif = (alice: AgentActor, bot: string, channelId: string) =>
    objectifs.create(alice.id, { agentId: bot, channelId, ...consigne });
  const moteur = () =>
    createServerResponsibilityEngine({
      database,
      responsibilityStore: objectifs,
      threadPlatform: plateforme,
      routineAgentRunner: serverRunnerView(durable),
      componentCatalog: { names: new Set(), toolsForTurn: async () => [] },
      buildAgentFor: async () => new Collegue({ agentId: "collegue" }),
      actorFor: async (id) => ({ id, role: "user" }),
      computerGateway: undefined,
      agentProfileStore: profils,
      bootAuditStore: { insert: async () => {} },
      signInService: undefined,
      channelStore: canaux,
      ecrireDansLeFil: (line) => durable.recordDeadlineLine(line),
      notify: async () => {},
    });
  async function reveil(alice: AgentActor, responsibilityId: string) {
    const { runIds } = await objectifs.ingestEvent({
      ownerUserId: alice.id,
      responsibilityId,
      source: "manual",
      externalId: randomUUID(),
      type: "requested",
      payload: {},
    });
    return runIds[0] ?? "";
  }
  const statut = async (runId: string) =>
    (
      await database
        .select({
          status: responsibilityRuns.status,
          error: responsibilityRuns.error,
        })
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.id, runId))
    )[0];

  test("ne se crée pas dans un groupe", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    await expect(objectif(alice, bot, groupe.id)).rejects.toBeInstanceOf(
      ResponsibilityGroupError,
    );
    expect(await objectifs.list(alice.id)).toEqual([]);
  });

  test("demandé dans un groupe, vise la directe et la réponse le dit", async () => {
    const { alice, bot, threadId } = await groupeDAlice();
    useGoalTools({
      store: objectifs,
      engine: { ingest: async () => ({}) as never },
      conversationFor: taches.conversationFor,
    });
    const demander = async (fil: string) =>
      JSON.stringify(
        await callTool(
          {
            url: "builtin://routines/",
            actorId: alice.id,
            botId: bot,
            threadId: fil,
          } as never,
          "create_goal",
          consigne,
        ),
      );
    expect(await demander(threadId)).toContain(
      "a goal never posts into a group",
    );
    const [mien] = await objectifs.list(alice.id);
    const canal = await ailleurs(alice, mien?.channelId ?? "");
    expect(mien?.threadId).toBe(canal.threadId);
    expect(await demander(canal.threadId)).not.toContain("into a group");
  });

  test("dont la conversation est devenue un groupe publie dans la directe et le dit une seule fois", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await objectif(alice, bot, canal.id);
    await arrive(canal.id);
    const parlee = await directe(alice.id, bot);
    await permettre(alice, bot, parlee.threadId);
    const engine = moteur();
    const premier = await reveil(alice, id);
    await engine.dispatch({ owner: "test", limit: 50 });
    await durable.flush();
    expect(await statut(premier)).toEqual({ status: "succeeded", error: null });
    const deplace = await objectifs.get(alice.id, id);
    const nouvelle = await ailleurs(alice, deplace.channelId);
    expect(deplace.threadId).toBe(nouvelle.threadId);
    expect(await paroles(nouvelle.threadId)).toEqual([REPONSE, AVIS_OBJECTIF]);
    expect(await apercu(nouvelle.id)).toBe(REPONSE);
    expect(await apercu(canal.id)).toBeNull();

    // Un accord donné ensuite dans cette conversation ne la fait pas changer.
    await permettre(alice, bot, nouvelle.threadId);
    for (let i = 0; i < 2; i += 1) {
      await reveil(alice, id);
      await engine.dispatch({ owner: "test", limit: 50 });
      await durable.flush();
    }
    expect(await paroles(nouvelle.threadId)).toEqual([
      REPONSE,
      AVIS_OBJECTIF,
      REPONSE,
      REPONSE,
    ]);
    expect(await directes(alice)).toEqual(
      [canal.id, parlee.id, nouvelle.id].sort(),
    );
  }, 30_000);

  test("n'est pas déplacé sous un run qui attend une réponse, et la reprise garde son fil", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await objectif(alice, bot, canal.id);
    const enAttente = await reveil(alice, id);
    await objectifs.beginRun(enAttente);
    await objectifs.settleRun(enAttente, {
      status: "waiting",
      waiting: { kind: "approval", approvalId: "demande" },
      error: "Waiting for your approval.",
    });
    await arrive(canal.id);
    const pendant = await objectifs.beginRun(await reveil(alice, id));
    expect(pendant?.threadId).toBe(canal.threadId);
    expect(pendant).not.toHaveProperty("horsDuGroupe");
    // Aucune conversation ne s'ouvre pour rien.
    expect(await directes(alice)).toEqual([canal.id]);
    await objectifs.settleRun(pendant?.runId ?? "", {
      status: "failed",
      error: "arrêt",
    });

    // La réponse est là : la reprise garde le fil de son instantané, puis plus rien n'attend.
    expect(
      await objectifs.resumeWaiting(alice.id, enAttente, { ok: true }),
    ).toBe(true);
    const avant = await reveil(alice, id);
    expect((await objectifs.beginRun(avant))?.threadId).toBe(canal.threadId);
    await objectifs.settleRun(avant, { status: "failed", error: "arrêt" });
    const reprise = await objectifs.beginRun(enAttente);
    expect(reprise?.continuation).not.toBeNull();
    expect(reprise?.threadId).toBe(canal.threadId);
    await objectifs.settleRun(enAttente, {
      status: "succeeded",
      replyText: REPONSE,
    });

    const ensuite = await objectifs.beginRun(await reveil(alice, id));
    expect(ensuite?.horsDuGroupe).toBe(true);
    expect(ensuite?.threadId).not.toBe(canal.threadId);
  });

  test("deux runs partis ensemble tournent tous les deux, et un seul déplace", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await objectif(alice, bot, canal.id);
    await arrive(canal.id);
    const parlee = await directe(alice.id, bot);
    await permettre(alice, bot, parlee.threadId);
    const deux = [await reveil(alice, id), await reveil(alice, id)];
    const contextes = await Promise.all(
      deux.map((runId) => objectifs.beginRun(runId)),
    );
    expect(contextes.map((contexte) => contexte?.runId)).toEqual(deux);
    expect(contextes.filter((contexte) => contexte?.horsDuGroupe)).toHaveLength(
      1,
    );
    const fils = new Set(contextes.map((contexte) => contexte?.threadId));
    expect([...fils]).toEqual([(await objectifs.get(alice.id, id)).threadId]);
    expect(fils.has(canal.threadId)).toBe(false);
    expect(fils.has(parlee.threadId)).toBe(false);
    expect(await directes(alice)).toHaveLength(3);
  });

  test("sans conversation directe possible, le run est sauté", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await objectif(alice, bot, canal.id);
    await arrive(canal.id);
    const sans = createResponsibilityStore(database, {
      resolveTarget,
      ecart: async () => null,
      directe: async () => {
        throw new Error("no conversation today");
      },
    });
    const runId = await reveil(alice, id);
    expect(await sans.beginRun(runId)).toBeNull();
    expect(await statut(runId)).toEqual({
      status: "skipped",
      error:
        "A goal never posts into a group, and its direct conversation could not be opened.",
    });
    expect((await sans.get(alice.id, id)).channelId).toBe(canal.id);
  });
});
