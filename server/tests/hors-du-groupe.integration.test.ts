// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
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
  createOuvertureHorsDuGroupe,
  direDOuIlVient,
  type OuvrirHorsDuGroupe,
} from "../src/channels/hors-du-groupe";
import {
  createLocalThreadPlatform,
  serverRunnerView,
  ThreadNotFoundError,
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
const ouvrir = createOuvertureHorsDuGroupe(canaux, async (id) => ({
  id,
  role: "user",
}));
const registre: AuditEventInput[] = [];
const taches = auditRoutineStore(createRoutineStore(database, { ouvrir }), {
  async insert(event) {
    registre.push(event);
  },
});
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
  ouvrir,
});

const REPONSE = "Rien à signaler ce matin.";
const AVIS_TACHE =
  "Cette tâche programmée visait une conversation de groupe. Elle publie désormais ici : une tâche programmée ne publie jamais dans un groupe. Cette conversation est neuve : ce que vous avez autorisé dans une autre conversation n'y vaut pas.";
const AVIS_OBJECTIF =
  "Cet objectif visait une conversation de groupe. Ses réponses arrivent désormais ici : un objectif ne publie jamais dans un groupe. Cette conversation est neuve : ce que vous avez autorisé dans une autre conversation n'y vaut pas.";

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

function lanceur(runTurn: TurnRunner = tour, magasin = taches) {
  return createRoutineRunner({
    routineStore: magasin,
    channelStore: canaux,
    runTurn,
    auditStore: { insert: async () => {} },
    ecart: async () => null,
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
/** Toutes les conversations de la personne. */
async function toutes(alice: AgentActor) {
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

/** Une tâche d'avant la règle : elle vise ce groupe, ce que sa création refuse maintenant. */
async function tacheVisant(alice: AgentActor, bot: string, groupe: string) {
  const id = `routine_${randomUUID()}`;
  await database.insert(routines).values({
    id,
    ownerUserId: alice.id,
    agentId: bot,
    channelId: groupe,
    title: "Point du jour",
    instruction: "Faire le point.",
    cron: "0 9 * * *",
    timezone: "Europe/Paris",
    nextRunAt: new Date(Date.now() + 86_400_000),
  });
  return id;
}

/** Une conversation à elle seule avec un seul collègue IA, ouverte pour ce travail et à son nom. */
async function ailleurs(alice: AgentActor, channelId: string, nom: string) {
  const canal = await canaux.get(alice, channelId);
  if (!canal) throw new Error("La conversation n'est pas la sienne.");
  const [{ title } = { title: null }] = await database
    .select({ title: channels.title })
    .from(channels)
    .where(eq(channels.id, channelId));
  expect(title).toBe(nom);
  const membres = await database
    .select({ userId: channelMemberships.userId })
    .from(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  expect(canal.agentIds).toHaveLength(1);
  expect(membres).toEqual([{ userId: alice.id }]);
  return canal;
}

/** Le serveur assemblé n'est lancé par aucun test : son branchement se lit. */
test("le serveur sait ouvrir la conversation d'une tâche et d'un objectif, et y écrire", () => {
  const index = readFileSync(
    join(import.meta.dir, "..", "src", "index.ts"),
    "utf8",
  );
  expect(index).toContain(
    "createOuvertureHorsDuGroupe(channelStore, actorFor)",
  );
  expect(index.split("ouvrir: ouvrirHorsDuGroupe,")).toHaveLength(3);
  expect(
    index.split(
      "ecrireDansLeFil: (line) => durableRunner.recordDeadlineLine(line),",
    ),
  ).toHaveLength(3);
});

test("un avis qui n'a pas pu s'écrire n'arrête rien, et seul un fil absent se tait", async () => {
  const journal = spyOn(console, "error").mockImplementation(() => {});
  try {
    const ou = {
      id: "tache",
      ownerUserId: "alice",
      agentId: "collegue",
      channelId: "channel_routine_tache_1",
      threadId: "fil",
    };
    const refuser = (error: Error) => async () => {
      throw error;
    };
    await direDOuIlVient(
      "routine",
      ou,
      refuser(new ThreadNotFoundError("fil")),
    );
    expect(journal).not.toHaveBeenCalled();
    await direDOuIlVient(
      "routine",
      ou,
      refuser(new Error("la base est tombée")),
    );
    expect(journal).toHaveBeenCalledTimes(1);
    expect(String(journal.mock.calls[0])).toContain("la base est tombée");
  } finally {
    journal.mockRestore();
  }
});

describe("le passage d'une tâche programmée qui vise un groupe", () => {
  test("trois passages : une conversation neuve à son nom, un seul avis, rien dans les autres", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const id = await tacheVisant(alice, bot, groupe.id);
    // Une conversation directe où la personne a déjà parlé, et permis quelque chose.
    const parlee = await canaux.create(alice, [bot]);
    await passage(lanceur(), (await tache(alice, bot, parlee.id)).id);
    await permettre(alice, bot, parlee.threadId);
    registre.length = 0;

    expect(await passage(lanceur(), id)).toEqual({
      status: "succeeded",
      error: null,
    });
    const neuve = await ailleurs(alice, await canalDe(id), "Point du jour");
    expect(await paroles(neuve.threadId)).toEqual([REPONSE, AVIS_TACHE]);
    expect(await apercu(neuve.id)).toBe(REPONSE);
    expect(await apercu(groupe.id)).toBeNull();
    expect(await paroles(groupe.threadId)).toEqual([]);
    expect(registre).toEqual([
      expect.objectContaining({
        eventType: "routine.updated",
        targetId: id,
        actorUserId: alice.id,
        payload: {
          changed: ["channelId"],
          cause: "group",
          from: groupe.id,
          to: neuve.id,
        },
      }),
    ]);

    // Le choix ne se refait pas, même si un accord y est donné ensuite.
    await permettre(alice, bot, neuve.threadId);
    await passage(lanceur(), id);
    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(neuve.id);
    expect(await paroles(neuve.threadId)).toEqual([
      REPONSE,
      AVIS_TACHE,
      REPONSE,
      REPONSE,
    ]);
    expect(await paroles(parlee.threadId)).toEqual([REPONSE]);
    expect(await toutes(alice)).toEqual(
      [groupe.id, parlee.id, neuve.id].sort(),
    );
    expect(registre).toHaveLength(1);
  }, 30_000);

  test("une conversation à un seul collègue IA et deux personnes en est un aussi", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await arrive(canal.id);
    await passage(lanceur(), id);
    const neuve = await ailleurs(alice, await canalDe(id), "Point du jour");
    expect(neuve.id).not.toBe(canal.id);
    expect(await apercu(canal.id)).toBeNull();
  });

  test("dans une conversation directe, rien ne change et rien n'est dit", async () => {
    const { alice, bot, canal } = await directeDAlice();
    const { id } = await tache(alice, bot, canal.id);
    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(canal.id);
    expect(await paroles(canal.threadId)).toEqual([REPONSE]);
    expect(await toutes(alice)).toEqual([canal.id]);
  });

  test("deux tâches au même moment, chacune dans sa conversation, avec son avis", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const deux = [
      await tacheVisant(alice, bot, groupe.id),
      await tacheVisant(alice, bot, groupe.id),
    ];
    const issues = await Promise.all(deux.map((id) => passage(lanceur(), id)));
    expect(issues.map((issue) => issue?.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
    const ou = await Promise.all(deux.map(canalDe));
    expect(new Set(ou).size).toBe(2);
    for (const channelId of ou) {
      const { threadId } = await ailleurs(alice, channelId, "Point du jour");
      expect(await paroles(threadId)).toEqual([REPONSE, AVIS_TACHE]);
    }
  }, 30_000);

  test("deux passages de la même tâche au même moment : une seule conversation, un seul avis", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const id = await tacheVisant(alice, bot, groupe.id);
    // Chacun lit que la conversation est un groupe avant que l'autre ne déplace la tâche.
    const ensemble = Promise.withResolvers<void>();
    let arrives = 0;
    const magasin = createRoutineStore(database, {
      ouvrir: async (...qui) => {
        arrives += 1;
        if (arrives === 2) ensemble.resolve();
        await ensemble.promise;
        return ouvrir(...qui);
      },
    });
    await Promise.all([
      passage(lanceur(tour, magasin), id),
      passage(lanceur(tour, magasin), id),
    ]);
    const neuve = await ailleurs(alice, await canalDe(id), "Point du jour");
    expect(await toutes(alice)).toEqual([groupe.id, neuve.id].sort());
    const dits = await paroles(neuve.threadId);
    expect(dits.filter((dit) => dit === AVIS_TACHE)).toHaveLength(1);
    expect(dits).toContain(REPONSE);
  }, 30_000);

  test("un premier tour refusé avant de commencer : l'avis arrive avec le suivant", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const id = await tacheVisant(alice, bot, groupe.id);
    const refuse = lanceur(async () => {
      throw new TourRefuseParLeBudget("Votre budget est atteint.");
    });
    expect((await passage(refuse, id))?.status).toBe("skipped");
    const neuve = await ailleurs(alice, await canalDe(id), "Point du jour");
    expect(await paroles(neuve.threadId)).toEqual([]);
    await passage(lanceur(), id);
    expect(await canalDe(id)).toBe(neuve.id);
    expect(await paroles(neuve.threadId)).toEqual([REPONSE, AVIS_TACHE]);
  });

  test("tant qu'une de ses exécutions attend une réponse, elle reste, et l'historique dit quoi faire", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const bob = await arrive(groupe.id);
    const id = await tacheVisant(alice, bot, groupe.id);
    const { runId } = await taches.insertRun(id);
    await taches.finishRun(runId, "waiting", "Waiting for your approval.", {
      kind: "approval",
      approvalId: "demande",
      requestId: "demande",
    } as never);

    const run = await passage(lanceur(), id);
    expect(run?.status).toBe("succeeded");
    expect(run?.error).toContain("Répondez à sa demande");
    expect(await canalDe(id)).toBe(groupe.id);
    expect(await toutes(alice)).toEqual([groupe.id]);
    // Une autre tâche du même groupe, que rien ne retient, a sa conversation.
    const libre = await tacheVisant(alice, bot, groupe.id);
    expect(await passage(lanceur(), libre)).toEqual({
      status: "succeeded",
      error: null,
    });
    await canaux.softDelete(
      alice,
      (await ailleurs(alice, await canalDe(libre), "Point du jour")).id,
    );
    // La réponse est dans le fil de la personne. L'autre membre ne la lit nulle part.
    expect(await paroles(groupe.threadId)).toEqual([REPONSE]);
    expect(
      JSON.stringify([
        await canaux.list(bob, { limit: 50 }),
        await canaux.list(bob, { limit: 50, search: "signaler" }),
        await canaux.get(bob, groupe.id),
      ]),
    ).not.toContain(REPONSE);

    await database
      .update(routineRuns)
      .set({ status: "succeeded" })
      .where(eq(routineRuns.id, runId));
    expect(await passage(lanceur(), id)).toEqual({
      status: "succeeded",
      error: null,
    });
    await ailleurs(alice, await canalDe(id), "Point du jour");
  }, 30_000);

  test("sans conversation possible, rien ne tourne et la tâche reste où elle est", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const id = await tacheVisant(alice, bot, groupe.id);
    const tours: unknown[] = [];
    const panne = createRoutineStore(database, {
      // Une panne de la base : le pilote y joint la requête et ses valeurs.
      ouvrir: async () => async (transaction) => {
        await transaction.execute(sql`select ${"à ne pas montrer"}::int`);
        throw new Error("inatteignable");
      },
    });
    const run = await passage(
      lanceur(async (input) => {
        tours.push(input);
        return { replyText: REPONSE };
      }, panne),
      id,
    );
    expect(run).toEqual({
      status: "skipped",
      error:
        "Une tâche programmée ne publie jamais dans un groupe, et sa conversation n'a pas pu s'ouvrir.",
    });
    expect(tours).toEqual([]);
    expect(await canalDe(id)).toBe(groupe.id);
    expect(await toutes(alice)).toEqual([groupe.id]);
    expect(await apercu(groupe.id)).toBeNull();
  });

  test.each([
    ["choisie", "succeeded"],
    ["en pause", "skipped"],
    ["supprimée", null],
  ] as const)(
    "changée pendant ce temps (%s), elle garde le choix de la personne",
    async (quoi, statut) => {
      const { alice, bot, groupe } = await groupeDAlice();
      const id = await tacheVisant(alice, bot, groupe.id);
      const choisie = await canaux.create(alice, [bot]);
      const magasin = createRoutineStore(database, {
        ouvrir: async (...qui) => {
          if (quoi === "choisie")
            await taches.update(alice.id, id, { channelId: choisie.id });
          else if (quoi === "en pause")
            await taches.setEnabled(alice.id, id, false);
          else await taches.remove(alice.id, id);
          return ouvrir(...qui);
        },
      });
      const run = await passage(lanceur(tour, magasin), id);
      expect(run?.status ?? null).toBe(statut);
      // Sa conversation à elle : la réponse y va, sans avis, et rien d'autre ne s'ouvre.
      expect(await paroles(choisie.threadId)).toEqual(
        quoi === "choisie" ? [REPONSE] : [],
      );
      expect(await toutes(alice)).toEqual([groupe.id, choisie.id].sort());
    },
    30_000,
  );
});

describe("une tâche programmée demandée pour un groupe", () => {
  /** L'outil du collègue IA, appelé depuis ce fil. */
  const demander = async (
    alice: AgentActor,
    bot: string,
    threadId: string | undefined,
    args: Record<string, unknown> = {},
    outil = "create_routine",
  ) => {
    useRoutineTools(taches);
    return JSON.stringify(
      await callTool(
        {
          url: "builtin://routines/",
          actorId: alice.id,
          botId: bot,
          threadId,
        } as never,
        outil,
        outil === "create_routine"
          ? { instruction: "Faire le point.", cron: "0 9 * * *", ...args }
          : args,
      ),
    );
  };

  test("par son nom, à la création comme au changement, elle est refusée", async () => {
    const { alice, bot, groupe, threadId } = await groupeDAlice();
    await expect(tache(alice, bot, groupe.id)).rejects.toBeInstanceOf(
      RoutineGroupError,
    );
    const seule = await canaux.create(alice, [bot]);
    const { id } = await tache(alice, bot, seule.id);
    await expect(
      taches.update(alice.id, id, { channelId: groupe.id }),
    ).rejects.toBeInstanceOf(RoutineGroupError);
    // Chaque refus dit quoi faire à la place : omettre la conversation ne la change pas.
    expect(
      await demander(alice, bot, threadId, { channelId: groupe.id }),
    ).toContain("it posts into a new conversation between the person and you");
    expect(
      await demander(
        alice,
        bot,
        threadId,
        { id, channelId: groupe.id },
        "update_routine",
      ),
    ).toContain("leave channelId out to keep the one it posts into now");
    await arrive(seule.id);
    await expect(tache(alice, bot, seule.id)).rejects.toBeInstanceOf(
      RoutineGroupError,
    );
    expect(await canalDe(id)).toBe(seule.id);
  });

  test("par l'outil du collègue IA dans le groupe, elle a sa conversation et la réponse le dit", async () => {
    const { alice, bot, threadId, groupe } = await groupeDAlice();
    const parlee = await canaux.create(alice, [bot]);
    const faite = await demander(alice, bot, threadId, { title: "Le lundi" });
    expect(faite).toContain("never posts into a group");
    expect(faite).toContain("Tell them so");
    const [mienne, ...reste] = await taches.listFor(alice.id);
    expect(reste).toEqual([]);
    const neuve = await ailleurs(alice, mienne?.channelId ?? "", "Le lundi");
    expect([groupe.id, parlee.id]).not.toContain(neuve.id);
    // Elle n'a quitté aucun groupe : son premier passage n'annonce rien.
    await passage(lanceur(), mienne?.id ?? "");
    expect(await paroles(neuve.threadId)).toEqual([REPONSE]);
    // Sans nom, la conversation porte ce qu'il faut faire. Demandée ailleurs, rien à dire en plus.
    await demander(alice, bot, threadId);
    expect(
      (await taches.listFor(alice.id)).map(({ channelTitle }) => channelTitle),
    ).toContain("Faire le point.");
    expect(await demander(alice, bot, parlee.threadId)).not.toContain(
      "into a group",
    );
  });

  test("refusée pour son calendrier ou au plafond, elle n'ouvre pas de conversation", async () => {
    const { alice, bot, groupe, threadId } = await groupeDAlice();
    expect(
      await demander(alice, bot, threadId, { cron: "* * * * *" }),
    ).toContain("15 minutes");
    for (let i = 0; i < 20; i += 1) await tacheVisant(alice, bot, groupe.id);
    expect(await demander(alice, bot, threadId)).toContain(
      "20 routines switched on",
    );
    expect(await toutes(alice)).toEqual([groupe.id]);
  });

  test("par un collègue IA appelé depuis le groupe, dont le fil n'est à aucune conversation", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    // Le groupe est tout ce qu'ils ont : elle a sa conversation.
    expect(await demander(alice, bot, "fil-de-relais")).toContain(
      "Tell them so",
    );
    const [mienne] = await taches.listFor(alice.id);
    const neuve = await ailleurs(
      alice,
      mienne?.channelId ?? "",
      "Faire le point.",
    );
    // Ils en ont une autre par ailleurs : elle n'est pas prise sans demander.
    const question = await demander(alice, bot, "fil-de-relais");
    expect(question).toContain("Ask whether to post there");
    expect(question).toContain(neuve.id);
    expect(question).not.toContain(groupe.id);
    expect(await taches.listFor(alice.id)).toHaveLength(1);
  });

  test("sans groupe entre eux, rien ne change", async () => {
    const { alice, bot, canal } = await directeDAlice();
    // Alice a un groupe sans ce collègue IA, et en a supprimé un avec lui.
    const groupe = async (...agentIds: string[]) =>
      canaux.create(alice, agentIds);
    const autres = [await collegue(alice), await collegue(alice)];
    await groupe(...autres);
    await canaux.softDelete(alice, (await groupe(bot, ...autres.slice(1))).id);
    expect(await taches.conversationFor(alice.id, bot, {})).toEqual({
      channelId: canal.id,
      horsDuGroupe: false,
    });
    const bob = await personne();
    await expect(taches.conversationFor(bob.id, bot, {})).rejects.toThrow(
      /no conversation for me to post into/,
    );
    await canaux.create(alice, [bot]);
    await expect(taches.conversationFor(alice.id, bot, {})).rejects.toThrow(
      /more than one conversation/,
    );
  });

  test("le fil d'une autre personne, ou d'un autre collègue IA du groupe, ne compte pas", async () => {
    const { alice, bot, groupe, threadId } = await groupeDAlice();
    const bob = await personne();
    await expect(
      taches.conversationFor(bob.id, bot, { threadId }),
    ).rejects.toThrow(/no conversation for me to post into/);
    const autre = groupe.agentIds.find((id) => id !== bot) ?? "";
    const leur = await canaux.create(alice, [autre]);
    await expect(
      taches.conversationFor(alice.id, autre, { threadId }),
    ).rejects.toThrow(leur.id);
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

  /** Un objectif d'avant la règle : il vise ce groupe, ce que sa création refuse maintenant. */
  async function objectifVisant(
    alice: AgentActor,
    bot: string,
    groupe: { id: string; threadId: string },
  ) {
    const seule = await canaux.create(alice, [bot]);
    const { id } = await objectif(alice, bot, seule.id);
    await database
      .update(responsibilities)
      .set({ channelId: groupe.id, threadId: groupe.threadId })
      .where(eq(responsibilities.id, id));
    await canaux.softDelete(alice, seule.id);
    return id;
  }
  const tourner = async (...ids: string[]) => {
    await moteur().dispatch({ owner: "test", limit: 50 });
    await durable.flush();
    return Promise.all(ids.map(statut));
  };

  test("demandé dans un groupe, il a sa conversation et la réponse le dit", async () => {
    const { alice, bot, threadId } = await groupeDAlice();
    const parlee = await canaux.create(alice, [bot]);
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
      "A goal never posts into a group",
    );
    const [mien] = await objectifs.list(alice.id);
    const canal = await ailleurs(alice, mien?.channelId ?? "", "Budget");
    expect(canal.id).not.toBe(parlee.id);
    expect(mien?.threadId).toBe(canal.threadId);
    // Il n'a quitté aucun groupe : sa première réponse n'annonce rien.
    await reveil(alice, mien?.id ?? "");
    await tourner();
    expect(await paroles(canal.threadId)).toEqual([REPONSE]);
    expect(await demander(parlee.threadId)).not.toContain("into a group");
  });

  test("qui vise un groupe : trois passages, une conversation neuve à son nom, un seul avis", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const parlee = await canaux.create(alice, [bot]);
    await permettre(alice, bot, parlee.threadId);
    const id = await objectifVisant(alice, bot, groupe);
    expect(await tourner(await reveil(alice, id))).toEqual([
      { status: "succeeded", error: null },
    ]);
    const deplace = await objectifs.get(alice.id, id);
    const neuve = await ailleurs(alice, deplace.channelId, "Budget");
    expect(deplace.threadId).toBe(neuve.threadId);
    expect(await paroles(neuve.threadId)).toEqual([REPONSE, AVIS_OBJECTIF]);
    expect(await apercu(neuve.id)).toBe(REPONSE);
    expect(await apercu(groupe.id)).toBeNull();

    // Le choix ne se refait pas, même si un accord y est donné ensuite.
    await permettre(alice, bot, neuve.threadId);
    for (let i = 0; i < 2; i += 1) await tourner(await reveil(alice, id));
    expect(await paroles(neuve.threadId)).toEqual([
      REPONSE,
      AVIS_OBJECTIF,
      REPONSE,
      REPONSE,
    ]);
    expect(await paroles(parlee.threadId)).toEqual([]);
    expect(await toutes(alice)).toEqual(
      [groupe.id, parlee.id, neuve.id].sort(),
    );
  }, 30_000);

  test("parti en même temps qu'une tâche du même groupe : chacun sa conversation et son avis", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const but = await objectifVisant(alice, bot, groupe);
    const chose = await tacheVisant(alice, bot, groupe.id);
    const reveille = await reveil(alice, but);
    await Promise.all([tourner(reveille), passage(lanceur(), chose)]);
    const { threadId } = await objectifs.get(alice.id, but);
    expect(await paroles(threadId)).toEqual([REPONSE, AVIS_OBJECTIF]);
    const { threadId: autre } = await ailleurs(
      alice,
      await canalDe(chose),
      "Point du jour",
    );
    expect(await paroles(autre)).toEqual([REPONSE, AVIS_TACHE]);
  }, 30_000);

  test("n'est pas déplacé sous un run qui attend une réponse : l'historique le dit, l'autre membre ne lit rien", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const bob = await arrive(groupe.id);
    const id = await objectifVisant(alice, bot, groupe);
    const enAttente = await reveil(alice, id);
    await database
      .update(responsibilityRuns)
      .set({
        status: "waiting",
        waiting: { kind: "approval", approvalId: "demande" } as never,
        error: "Waiting for your approval.",
      })
      .where(eq(responsibilityRuns.id, enAttente));
    const [pendant] = await tourner(await reveil(alice, id));
    expect(pendant?.status).toBe("succeeded");
    expect(pendant?.error).toContain("répondez à sa demande");
    expect((await objectifs.get(alice.id, id)).channelId).toBe(groupe.id);
    // Aucune conversation ne s'ouvre pour rien.
    expect(await toutes(alice)).toEqual([groupe.id]);
    expect(await paroles(groupe.threadId)).toEqual([REPONSE]);
    expect(
      JSON.stringify([
        await canaux.list(bob, { limit: 50 }),
        await canaux.get(bob, groupe.id),
      ]),
    ).not.toContain(REPONSE);

    // Commencé, puis remis en file : sa conversation était occupée.
    const remis = await reveil(alice, id);
    await objectifs.beginRun(remis);
    expect((await statut(remis))?.error).toContain("répondez à sa demande");
    await objectifs.requeueRun(remis);

    // La réponse est là : la reprise garde le fil de son instantané, puis plus rien n'attend.
    expect(
      await objectifs.resumeWaiting(alice.id, enAttente, { ok: true }),
    ).toBe(true);
    const avant = await reveil(alice, id);
    expect((await objectifs.beginRun(avant))?.threadId).toBe(groupe.threadId);
    await objectifs.settleRun(avant, { status: "failed", error: "arrêt" });
    const reprise = await objectifs.beginRun(enAttente);
    expect(reprise?.continuation).not.toBeNull();
    expect(reprise?.threadId).toBe(groupe.threadId);
    await objectifs.settleRun(enAttente, {
      status: "succeeded",
      replyText: REPONSE,
    });
    expect(await statut(enAttente)).toEqual({
      status: "succeeded",
      error: null,
    });

    // Plus rien n'attend : il part, et ne garde pas une raison qui n'est plus vraie.
    const ensuite = await objectifs.beginRun(remis);
    expect(await statut(remis)).toEqual({ status: "running", error: null });
    const { threadId } = await ailleurs(
      alice,
      ensuite?.channelId ?? "",
      "Budget",
    );
    expect(ensuite?.threadId).toBe(threadId);
  }, 30_000);

  test("deux runs partis ensemble tournent tous les deux, dans une seule conversation neuve", async () => {
    const { alice, bot, groupe } = await groupeDAlice();
    const id = await objectifVisant(alice, bot, groupe);
    const deux = [await reveil(alice, id), await reveil(alice, id)];
    const contextes = await Promise.all(
      deux.map((runId) => objectifs.beginRun(runId)),
    );
    expect(contextes.map((contexte) => contexte?.runId)).toEqual(deux);
    const { channelId, threadId } = await objectifs.get(alice.id, id);
    await ailleurs(alice, channelId, "Budget");
    expect(contextes.map((contexte) => contexte?.threadId)).toEqual([
      threadId,
      threadId,
    ]);
    expect(await toutes(alice)).toEqual([groupe.id, channelId].sort());
  });

  const pannes: Record<string, OuvrirHorsDuGroupe> = {
    "avant de commencer": async () => {
      throw new Error("no conversation today");
    },
    // Une requête refusée : la transaction du run s'en remet.
    "en l'ouvrant": async () => async (transaction) => {
      await transaction.execute(sql`select ${"à ne pas montrer"}::int`);
      throw new Error("inatteignable");
    },
  };
  test.each(Object.entries(pannes))(
    "sans conversation possible (%s), le run est sauté",
    async (_quand, ouvrir) => {
      const { alice, bot, groupe } = await groupeDAlice();
      const id = await objectifVisant(alice, bot, groupe);
      const sans = createResponsibilityStore(database, {
        resolveTarget,
        ecart: async () => null,
        ouvrir,
      });
      const runId = await reveil(alice, id);
      expect(await sans.beginRun(runId)).toBeNull();
      expect(await statut(runId)).toEqual({
        status: "skipped",
        error:
          "Un objectif ne publie jamais dans un groupe, et sa conversation n'a pas pu s'ouvrir.",
      });
      expect((await sans.get(alice.id, id)).channelId).toBe(groupe.id);
      expect(await toutes(alice)).toEqual([groupe.id]);
    },
  );
});
