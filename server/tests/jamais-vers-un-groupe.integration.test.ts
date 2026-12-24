// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { from, type Observable, of } from "rxjs";
import { auditRoutineStore } from "../src/admin/controls";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  runInSourceThread,
  withSourceThread,
} from "../src/agents/source-thread";
import {
  PERSON_QUESTION_WAITING,
  resumePersonQuestion,
} from "../src/approvals/question-resume";
import { type AuditEventInput, PERSON_INITIATOR } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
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
import { createResponsibilityEngine } from "../src/responsibilities/engine";
import { createResponsibilityRoutes } from "../src/responsibilities/routes";
import { createResponsibilityStore } from "../src/responsibilities/store";
import { responsibilityTools } from "../src/responsibilities/tools";
import { createRoutineRoutes } from "../src/routines/routes";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore } from "../src/routines/store";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createWorkQueue } from "../src/work/queue";
import { attendreUnVerrou } from "./support/attendre";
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
  createThreadIdentity("test-jamais-vers-un-groupe"),
);
const registre: AuditEventInput[] = [];
const taches = auditRoutineStore(createRoutineStore(database), {
  async insert(event) {
    registre.push(event);
  },
});
const objectifs = createResponsibilityStore(database, {
  resolveTarget: async (ownerUserId, agentId, channelId) => {
    const canal = await canaux.get(
      { id: ownerUserId, role: "user" },
      channelId,
    );
    return canal?.agentIds.includes(agentId)
      ? { threadId: canal.threadId }
      : null;
  },
  ecart: async () => null,
});

const REPONSE = "Rien à signaler ce matin.";
const AVIS_TACHE = "Cette tâche visait un groupe. Choisissez où elle publie.";
const AVIS_OBJECTIF = "Cet objectif visait un groupe. Choisissez où il publie.";
const REFUS = "never posts into a group conversation";
const REFUS_DE_LA_PAGE = "group.direct_only";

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
/** Un collègue IA qui se sert de l'outil, et répète tout ce qu'il en a reçu. */
class Bavard extends AbstractAgent {
  constructor(private readonly outil: () => Promise<string>) {
    super({ agentId: "collegue" });
  }
  run({ runId, threadId }: RunAgentInput): Observable<BaseEvent> {
    const outil = this.outil;
    return from(
      (async function* () {
        const toolCallId = randomUUID();
        const messageId = randomUUID();
        yield { type: EventType.RUN_STARTED, runId, threadId };
        yield {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: "create_routine",
        };
        yield { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: "{}" };
        yield { type: EventType.TOOL_CALL_END, toolCallId };
        const content = await outil();
        yield {
          type: EventType.TOOL_CALL_RESULT,
          messageId: randomUUID(),
          toolCallId,
          content,
          role: "tool",
        };
        yield {
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          role: "assistant",
        };
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: content,
        };
        yield { type: EventType.TEXT_MESSAGE_END, messageId };
        yield { type: EventType.RUN_FINISHED, runId, threadId };
      })() as AsyncIterable<BaseEvent>,
    );
  }
}
const durable = new PostgresAgentRunner({ database });
const tour = createTurnRunner({
  admission: async ({ signal }) => signal ?? new AbortController().signal,
  intelligence: createLocalThreadPlatform(durable),
  runner: serverRunnerView(durable),
  buildAgentFor: async () => new Collegue({ agentId: "collegue" }),
});

const lanceur = (runTurn: TurnRunner = tour, magasin = taches) =>
  createRoutineRunner({
    routineStore: magasin,
    channelStore: canaux,
    runTurn,
    auditStore: { insert: async () => {} },
    ecart: async () => null,
  });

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
  const siens = new Set(
    (
      await database
        .select({ id: responsibilityRuns.id })
        .from(responsibilityRuns)
        .innerJoin(
          responsibilities,
          eq(responsibilities.id, responsibilityRuns.responsibilityId),
        )
        .where(inArray(responsibilities.ownerUserId, personnes))
    ).map(({ id }) => id),
  );
  for (const { key, payload } of await database.select().from(workItems))
    if (siens.has(String((payload as { runId?: unknown }).runId)))
      await database.delete(workItems).where(eq(workItems.key, key));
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
  const id = `jamais-vers-un-groupe-${randomUUID()}`;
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

/** Une personne, un collègue IA, leur conversation directe, et un groupe où il y en a un second. */
async function alice() {
  const qui = await personne();
  const bot = await collegue(qui);
  const directe = await canaux.create(qui, [bot]);
  const groupe = await canaux.create(qui, [bot, await collegue(qui)]);
  const filDuGroupe = `fil-${randomUUID()}`;
  await database.insert(groupBotThreads).values({
    ownerUserId: qui.id,
    channelId: groupe.id,
    agentId: bot,
    threadId: filDuGroupe,
  });
  await database
    .update(channels)
    .set({ title: "Clôture du mois" })
    .where(eq(channels.id, directe.id));
  return { qui, bot, directe, groupe, filDuGroupe };
}

const DEMANDE = {
  title: "Point du jour",
  instruction: "Faire le point.",
  cron: "0 9 * * *",
  timezone: "Europe/Paris",
};

/** Une tâche d'avant la règle : elle vise ce groupe, ce que sa création refuse maintenant. */
async function tacheVisant(qui: AgentActor, bot: string, channelId: string) {
  const id = `routine_${randomUUID()}`;
  await database.insert(routines).values({
    id,
    ownerUserId: qui.id,
    agentId: bot,
    channelId,
    ...DEMANDE,
    // Une échéance passée : la remise en marche doit en calculer une autre.
    nextRunAt: new Date("2026-01-05T08:00:00Z"),
  });
  return id;
}

async function passage(
  routineId: string,
  runner: ReturnType<typeof lanceur> = lanceur(),
) {
  const { runId } = await taches.insertRun(routineId);
  await runner.run(runId);
  await durable.flush();
  const [run] = await database
    .select({ status: routineRuns.status, error: routineRuns.error })
    .from(routineRuns)
    .where(eq(routineRuns.id, runId));
  return run;
}

async function tache(id: string) {
  const [row] = await database
    .select({
      channelId: routines.channelId,
      enabled: routines.enabled,
      nextRunAt: routines.nextRunAt,
    })
    .from(routines)
    .where(eq(routines.id, id));
  if (!row) throw new Error("La tâche a disparu.");
  return row;
}

/** Une exécution de cette tâche attend la réponse de la personne. */
async function attend(routineId: string) {
  const id = `routine_run_${randomUUID()}`;
  await database
    .insert(routineRuns)
    .values({ id, routineId, status: "waiting" });
  return id;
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

async function apercu(channelId: string) {
  const [row] = await database
    .select({ lastMessage: channels.lastMessage })
    .from(channels)
    .where(eq(channels.id, channelId));
  return row?.lastMessage ?? null;
}

/** Toutes les conversations de la personne : aucune ne doit s'ouvrir à sa place. */
async function conversations(qui: AgentActor) {
  const { channels: siennes } = await canaux.list(qui, { limit: 50 });
  return siennes.map(({ id }) => id).sort();
}

const connecte =
  (qui: AgentActor): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (context, next) => {
    context.set("actor", { ...qui, email: `${qui.id}@example.test` } as never);
    await next();
  };

/** La page : chaque appel avec sa réponse. */
function page(qui: AgentActor) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/taches", createRoutineRoutes(taches, connecte(qui)));
  app.use("/objectifs/*", connecte(qui));
  app.route(
    "/objectifs",
    createResponsibilityRoutes(
      objectifs,
      { ingest: objectifs.ingestEvent } as never,
      connecte(qui),
    ),
  );
  return async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`http://escouade.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
}

const texteDe = (resultat: unknown) => JSON.stringify(resultat);

describe("choisir la conversation d'une tâche programmée", () => {
  test("un groupe est refusé à la création et au changement, avec les conversations possibles", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const creer = (channelId: string) =>
      taches.create({
        ownerUserId: qui.id,
        agentId: bot,
        channelId,
        ...DEMANDE,
      });
    await expect(creer(groupe.id)).rejects.toThrow(REFUS);
    await expect(creer(groupe.id)).rejects.toThrow(
      `"Clôture du mois" (id: ${directe.id})`,
    );
    expect(await taches.listFor(qui.id)).toEqual([]);

    const { id } = await creer(directe.id);
    await expect(
      taches.update(qui.id, id, { channelId: groupe.id }),
    ).rejects.toThrow(REFUS);
    expect((await tache(id)).channelId).toBe(directe.id);
  });

  test("une conversation à plusieurs personnes avec un seul collègue IA est un groupe aussi", async () => {
    const { qui, bot, directe } = await alice();
    const bob = await personne();
    await database
      .insert(channelMemberships)
      .values({ channelId: directe.id, userId: bob.id });
    const refus = await taches
      .create({
        ownerUserId: qui.id,
        agentId: bot,
        channelId: directe.id,
        ...DEMANDE,
      })
      .then(String, String);
    expect(refus).toContain(REFUS);
    // Bob peut lire : le collègue IA l'invite à redemander dans une conversation à elle, ou à en ouvrir une.
    expect(refus).toContain("or to start one");
  });

  test("la page reçoit une phrase pour la personne, et rien n'est créé", async () => {
    const { qui, bot, groupe } = await alice();
    const appel = page(qui);
    for (const [chemin, corps] of [
      ["/taches", DEMANDE],
      [
        "/objectifs",
        {
          title: "Clore le mois",
          instruction: "Rapprocher.",
          successCriteria: "Tout est rapproché.",
          subscriptions: [],
        },
      ],
    ] as const) {
      const { status, body } = await appel("POST", chemin, {
        ...corps,
        agentId: bot,
        channelId: groupe.id,
      });
      expect(status).toBe(400);
      expect(body.code).toBe(REFUS_DE_LA_PAGE);
    }
    expect(await taches.listFor(qui.id)).toEqual([]);
    expect(await objectifs.list(qui.id)).toEqual([]);
  });
});

describe("demandé au collègue IA", () => {
  const outils = (threadId?: string) => ({
    async appeler(
      { qui, bot }: { qui: AgentActor; bot: string },
      nom: string,
      args: Record<string, unknown>,
    ) {
      useRoutineTools(taches);
      useGoalTools({
        store: objectifs,
        engine: { ingest: objectifs.ingestEvent },
        conversationFor: taches.conversationFor,
      });
      return await callTool(
        {
          url: "builtin://routines/",
          actorId: qui.id,
          botId: bot,
          ...(threadId ? { threadId } : {}),
        } as never,
        nom,
        args,
      );
    },
  });
  const OBJECTIF = {
    title: "Clore le mois",
    instruction: "Rapprocher.",
    successCriteria: "Tout est rapproché.",
  };

  test("dans un groupe, rien n'est créé et il propose les conversations directes", async () => {
    const la = await alice();
    const avant = await conversations(la.qui);
    const { appeler } = outils(la.filDuGroupe);
    // Le fil du groupe, et celui de la personne, où finit une exécution qui y attendait une réponse.
    const dansLeFil = outils(la.groupe.threadId).appeler;
    for (const [fil, nom, args] of [
      [appeler, "create_routine", DEMANDE],
      [appeler, "create_goal", OBJECTIF],
      [dansLeFil, "create_routine", DEMANDE],
      [dansLeFil, "create_goal", OBJECTIF],
    ] as const) {
      const refus = await fil(la, nom, args);
      expect(refus.isError).toBe(true);
      expect(texteDe(refus)).toContain(REFUS);
      expect(texteDe(refus)).toContain("Clôture du mois");
      expect(texteDe(refus)).toContain(la.directe.id);
      expect(texteDe(refus)).not.toContain(la.groupe.id);
    }
    expect(await taches.listFor(la.qui.id)).toEqual([]);
    expect(await objectifs.list(la.qui.id)).toEqual([]);
    expect(await conversations(la.qui)).toEqual(avant);

    // La personne choisit : la même demande, avec l'identifiant proposé, passe.
    const faite = await appeler(la, "create_routine", {
      ...DEMANDE,
      channelId: la.directe.id,
    });
    expect(faite.isError).toBe(false);
    const fait = await appeler(la, "create_goal", {
      ...OBJECTIF,
      channelId: la.directe.id,
    });
    expect(fait.isError).toBe(false);
    expect((await taches.listFor(la.qui.id))[0]?.channelId).toBe(la.directe.id);
    expect((await objectifs.list(la.qui.id))[0]?.channelId).toBe(la.directe.id);
  });

  test("dès qu'une autre personne peut lire, aucun titre n'est donné au modèle ni écrit dans le fil", async () => {
    const la = await alice();
    const seconde = await canaux.create(la.qui, [la.bot]);
    await database
      .update(channels)
      .set({ title: "Litige en cours" })
      .where(eq(channels.id, seconde.id));
    const but = await tacheVisant(la.qui, la.bot, la.directe.id);
    const secrets = [
      "Clôture du mois",
      "Litige en cours",
      la.directe.id,
      seconde.id,
    ];
    const demandes = [
      ["create_routine", DEMANDE],
      ["create_routine", { ...DEMANDE, channelId: "inconnue" }],
      ["create_routine", { ...DEMANDE, channelId: la.groupe.id }],
      ["create_goal", OBJECTIF],
      ["create_goal", { ...OBJECTIF, channelId: la.groupe.id }],
      ["update_routine", { id: but, channelId: la.groupe.id }],
    ] as const;
    /** Ce que chaque demande rend au modèle, et le fil où son résultat s'écrit. */
    const recus = async (fil: string) => {
      const rendus: string[] = [];
      for (const [nom, args] of demandes) {
        const refus = await withSourceThread(fil, () =>
          outils(fil).appeler(la, nom, args),
        );
        expect(refus.isError).toBe(true);
        rendus.push(texteDe(refus));
      }
      return rendus;
    };
    const montre = (texte: string) =>
      secrets.filter((secret) => texte.includes(secret));

    // Seule dans le groupe, elle reçoit les titres.
    for (const rendu of await recus(la.filDuGroupe))
      expect(montre(rendu)).toEqual(secrets);

    const bob = await personne();
    await database
      .insert(channelMemberships)
      .values({ channelId: la.groupe.id, userId: bob.id });
    for (const fil of [la.filDuGroupe, la.groupe.threadId, "fil-inconnu"])
      for (const rendu of await recus(fil)) {
        expect(montre(rendu)).toEqual([]);
        expect(rendu).toContain("in their own conversation with you");
      }

    // Un vrai tour dans le groupe : ni le résultat de l'outil ni la réponse n'en laissent dans le fil.
    const parle = runInSourceThread(
      createTurnRunner({
        admission: async ({ signal }) => signal ?? new AbortController().signal,
        intelligence: createLocalThreadPlatform(durable),
        runner: serverRunnerView(durable),
        buildAgentFor: async () =>
          new Bavard(async () =>
            texteDe(
              await outils(la.filDuGroupe).appeler(
                la,
                "create_routine",
                DEMANDE,
              ),
            ),
          ),
      }),
    );
    await parle({
      ownerUserId: la.qui.id,
      routineId: "demande",
      agentId: "collegue",
      threadId: la.filDuGroupe,
      initiator: PERSON_INITIATOR,
      instruction: "Fais le point chaque jour.",
    });
    await durable.flush();
    const [ecrit] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, la.filDuGroupe));
    const fil = JSON.stringify(ecrit?.messages);
    expect(fil).toContain("Other people may read this conversation");
    expect(montre(fil)).toEqual([]);

    // Dans sa propre conversation, où elle est seule à lire, les titres restent donnés, avec ou sans fil
    // d'origine : un tour ordinaire n'en a pas.
    await taches.setEnabled(la.qui.id, but, false);
    await database
      .update(routines)
      .set({ channelId: la.groupe.id })
      .where(eq(routines.id, but));
    const { appeler } = outils(la.directe.threadId);
    for (const [nom, args] of [
      ["create_routine", { ...DEMANDE, channelId: la.groupe.id }],
      ["create_goal", { ...OBJECTIF, channelId: la.groupe.id }],
      ["update_routine", { id: but, channelId: la.groupe.id }],
      ["update_routine", { id: but, channelId: "inconnue" }],
      ["update_routine", { id: but, enabled: true }],
    ] as const) {
      expect(montre(texteDe(await appeler(la, nom, args)))).toEqual(secrets);
      const origine = await withSourceThread(la.directe.threadId, () =>
        appeler(la, nom, args),
      );
      expect(montre(texteDe(origine))).toEqual(secrets);
    }

    // Appelé depuis le groupe par un relais, c'est le groupe qui lira, quel que soit le fil de l'appel.
    const relais = await withSourceThread(la.filDuGroupe, () =>
      outils(la.directe.threadId).appeler(la, "create_routine", {
        ...DEMANDE,
        channelId: la.groupe.id,
      }),
    );
    expect(montre(texteDe(relais))).toEqual([]);

    // Elle a quitté le groupe pendant le tour : sa réponse pourrait encore y arriver.
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, la.groupe.id),
          eq(channelMemberships.userId, la.qui.id),
        ),
      );
    const partie = await withSourceThread(la.filDuGroupe, () =>
      outils(la.filDuGroupe).appeler(la, "create_routine", DEMANDE),
    );
    expect(montre(texteDe(partie))).toEqual([]);

    // Un groupe supprimé n'est plus lu par personne : un fil inconnu ne fait plus douter.
    await database.insert(channelMemberships).values({
      channelId: la.groupe.id,
      userId: la.qui.id,
    });
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, la.groupe.id));
    expect(
      montre(
        texteDe(
          await outils("fil-inconnu").appeler(la, "create_routine", DEMANDE),
        ),
      ),
    ).toEqual(secrets);
  });

  test("par un relais dont le fil n'est à aucune conversation, il demande au lieu de choisir", async () => {
    const la = await alice();
    const refus = await outils("fil-d-un-relais").appeler(
      la,
      "create_routine",
      DEMANDE,
    );
    expect(refus.isError).toBe(true);
    expect(texteDe(refus)).toContain(la.directe.id);
    expect(await taches.listFor(la.qui.id)).toEqual([]);

    // Sans groupe entre eux, leur seule conversation reste le bon choix : un groupe de la personne avec
    // d'autres collègues IA n'y change rien.
    await database.delete(channels).where(eq(channels.id, la.groupe.id));
    await canaux.create(la.qui, [
      await collegue(la.qui),
      await collegue(la.qui),
    ]);
    const faite = await outils("fil-d-un-relais").appeler(
      la,
      "create_routine",
      DEMANDE,
    );
    expect(faite.isError).toBe(false);
    expect((await taches.listFor(la.qui.id))[0]?.channelId).toBe(la.directe.id);
  });

  test("il ne remet pas en marche une tâche ni un objectif qui vise un groupe, et le dit", async () => {
    const la = await alice();
    const { appeler } = outils(la.directe.threadId);
    const id = await tacheVisant(la.qui, la.bot, la.groupe.id);
    await taches.setEnabled(la.qui.id, id, false);
    const refus = await appeler(la, "update_routine", { id, enabled: true });
    expect(refus.isError).toBe(true);
    expect(texteDe(refus)).toContain(la.directe.id);
    expect((await tache(id)).enabled).toBe(false);

    const but = await objectifVisant(la.qui, la.bot, la.groupe, "paused");
    const repris = await appeler(la, "resume_goal", { id: but });
    expect(repris.isError).toBe(true);
    expect((await objectif(but)).status).toBe("paused");
    expect(texteDe(await appeler(la, "list_goals", {}))).toContain(
      "posts into a group conversation, so it doesn't run",
    );
  });
});

describe("une tâche qui vise déjà un groupe", () => {
  test("s'arrête à son passage suivant, sans tour, et rien n'est dit ni ouvert", async () => {
    const { qui, bot, groupe } = await alice();
    const avant = await conversations(qui);
    const id = await tacheVisant(qui, bot, groupe.id);
    let tours = 0;
    const compte = lanceur(async (input) => {
      tours += 1;
      return await tour(input);
    });
    expect(await passage(id, compte)).toEqual({
      status: "skipped",
      error: AVIS_TACHE,
    });
    expect(tours).toBe(0);
    expect(await tache(id)).toMatchObject({
      enabled: false,
      channelId: groupe.id,
    });
    expect(await apercu(groupe.id)).toBeNull();
    expect(await paroles(groupe.threadId)).toEqual([]);
    expect(await conversations(qui)).toEqual(avant);
    // La pause est au registre, avec sa cause.
    expect(registre).toEqual([
      expect.objectContaining({
        eventType: "routine.enabled_changed",
        targetId: id,
        actorUserId: qui.id,
        payload: { enabled: false, cause: "group" },
      }),
    ]);
    // Et elle ne part plus.
    expect(await passage(id, compte)).toMatchObject({ status: "skipped" });
    expect(tours).toBe(0);
  });

  test("la personne choisit où elle publie : elle repart et y répond", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const appel = page(qui);
    const id = await tacheVisant(qui, bot, groupe.id);
    await passage(id);

    const remise = await appel("PUT", `/taches/${id}/enabled`, {
      enabled: true,
    });
    expect(remise.status).toBe(400);
    expect(remise.body.code).toBe(REFUS_DE_LA_PAGE);
    const encore = await appel("PUT", `/taches/${id}/conversation`, {
      channelId: groupe.id,
    });
    expect(encore.body.code).toBe(REFUS_DE_LA_PAGE);
    expect((await tache(id)).enabled).toBe(false);

    const choix = await appel("PUT", `/taches/${id}/conversation`, {
      channelId: directe.id,
    });
    expect(choix.status).toBe(200);
    const apres = await tache(id);
    expect(apres).toMatchObject({ enabled: true, channelId: directe.id });
    expect(apres.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    expect(await passage(id)).toEqual({ status: "succeeded", error: null });
    expect(await paroles(directe.threadId)).toEqual([REPONSE]);
    expect(await apercu(directe.id)).toBe(REPONSE);
    expect(await apercu(groupe.id)).toBeNull();
  });

  test("seule sa propre conversation se choisit, et sa propre tâche se change", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const autre = await alice();
    const id = await tacheVisant(qui, bot, groupe.id);
    const refusee = await page(qui)("PUT", `/taches/${id}/conversation`, {
      channelId: autre.directe.id,
    });
    expect(refusee.status).toBe(400);
    const inconnue = await page(autre.qui)(
      "PUT",
      `/taches/${id}/conversation`,
      { channelId: directe.id },
    );
    expect(inconnue.status).toBe(404);
    expect(
      (await page(qui)("PUT", `/taches/${id}/conversation`, {})).status,
    ).toBe(400);
    expect((await tache(id)).channelId).toBe(groupe.id);
  });

  test("le choix fait pendant le passage n'est pas défait par la pause", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await tacheVisant(qui, bot, groupe.id);
    const magasin: typeof taches = {
      ...taches,
      async pauseForGroup(...args) {
        await taches.update(qui.id, id, {
          channelId: directe.id,
          enabled: true,
        });
        return await taches.pauseForGroup(...args);
      },
    };
    expect(await passage(id, lanceur(tour, magasin))).toMatchObject({
      status: "skipped",
    });
    expect(await tache(id)).toMatchObject({
      enabled: true,
      channelId: directe.id,
    });
    expect(
      registre.filter(
        ({ eventType }) => eventType === "routine.enabled_changed",
      ),
    ).toEqual([]);
  });

  test("une exécution qui attend une réponse n'est pas touchée, et la conversation ne change pas avant", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const appel = page(qui);
    const id = await tacheVisant(qui, bot, groupe.id);
    const enAttente = await attend(id);
    expect(await passage(id)).toEqual({ status: "skipped", error: AVIS_TACHE });
    const statut = async () =>
      (
        await database
          .select({ status: routineRuns.status })
          .from(routineRuns)
          .where(eq(routineRuns.id, enAttente))
      )[0]?.status;
    expect(await statut()).toBe("waiting");

    const trop = await appel("PUT", `/taches/${id}/conversation`, {
      channelId: directe.id,
    });
    expect(trop.status).toBe(409);
    expect(trop.body.code).toBe("routine.run_waiting");
    expect(await tache(id)).toMatchObject({
      enabled: false,
      channelId: groupe.id,
    });

    // Une autre tâche du groupe change. Hors d'un groupe, une attente ne retient rien, comme avant.
    const autre = await tacheVisant(qui, bot, groupe.id);
    const seconde = await canaux.create(qui, [bot]);
    await taches.update(qui.id, autre, { channelId: directe.id });
    await attend(autre);
    await taches.update(qui.id, autre, { channelId: seconde.id });
    expect((await tache(autre)).channelId).toBe(seconde.id);

    await database
      .update(routineRuns)
      .set({ status: "succeeded" })
      .where(eq(routineRuns.id, enAttente));
    expect(
      (
        await appel("PUT", `/taches/${id}/conversation`, {
          channelId: directe.id,
        })
      ).status,
    ).toBe(200);
  });

  test("sous une attente, la personne peut toujours la mettre en pause et la renommer", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await tacheVisant(qui, bot, groupe.id);
    await attend(id);
    await taches.update(qui.id, id, { title: "Autre nom" });
    expect(await taches.update(qui.id, id, { enabled: false })).toMatchObject({
      title: "Autre nom",
      enabled: false,
      channelId: groupe.id,
    });
  });

  test("sa demande perdue ne retient pas la personne, et l'exécution garde sa place", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await tacheVisant(qui, bot, groupe.id);
    const perdue = await attend(id);
    await passage(id);
    const change = await page(qui)("PUT", `/taches/${id}/conversation`, {
      channelId: directe.id,
      evenIfWaiting: true,
    });
    expect(change.status).toBe(200);
    expect(await tache(id)).toMatchObject({
      enabled: true,
      channelId: directe.id,
    });
    // Si sa demande existe encore, elle finit dans son fil.
    const [run] = await database
      .select({ status: routineRuns.status })
      .from(routineRuns)
      .where(eq(routineRuns.id, perdue));
    expect(run?.status).toBe("waiting");
  });

  test("coupée au milieu de l'arrêt, elle attend quand même un choix, et le passage suivant l'arrête", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await tacheVisant(qui, bot, groupe.id);
    let ecritures = 0;
    const coupe = <T>(ecrire: () => Promise<T>) => {
      ecritures += 1;
      return ecritures > 1
        ? Promise.reject(new Error("Le serveur s'arrête."))
        : ecrire();
    };
    await passage(
      id,
      lanceur(tour, {
        ...taches,
        finishRun: (...args) => coupe(() => taches.finishRun(...args)),
        pauseForGroup: (...args) => coupe(() => taches.pauseForGroup(...args)),
      }),
    );
    expect(ecritures).toBe(2);
    expect(await taches.listFor(qui.id)).toMatchObject([
      { id, needsConversation: true },
    ]);
    await passage(id);
    expect((await tache(id)).enabled).toBe(false);
  });

  test("dans une conversation directe, ou un groupe quitté, rien ne change", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const seule = await tacheVisant(qui, bot, directe.id);
    expect(await passage(seule)).toEqual({ status: "succeeded", error: null });
    expect((await tache(seule)).enabled).toBe(true);

    const quittee = await tacheVisant(qui, bot, groupe.id);
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, groupe.id),
          eq(channelMemberships.userId, qui.id),
        ),
      );
    expect(await passage(quittee)).toEqual({
      status: "skipped",
      error: "the channel is gone",
    });
    expect((await tache(quittee)).enabled).toBe(true);
    await database.delete(channels).where(eq(channels.id, groupe.id));
  });

  test("la page dit laquelle attend un choix, et pas celle que la personne avait mise en pause", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const enMarche = await tacheVisant(qui, bot, groupe.id);
    const arretee = await tacheVisant(qui, bot, groupe.id);
    await passage(arretee);
    const enPause = await tacheVisant(qui, bot, groupe.id);
    await taches.setEnabled(qui.id, enPause, false);
    // Déjà en pause : l'arrêt n'y ajoute rien, ni au registre.
    registre.length = 0;
    expect(await taches.pauseForGroup(qui.id, enPause, groupe.id)).toBe(false);
    expect(registre).toEqual([]);
    const seule = await tacheVisant(qui, bot, directe.id);
    const supprime = await canaux.create(qui, [bot, await collegue(qui)]);
    const perdue = await tacheVisant(qui, bot, supprime.id);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, supprime.id));
    const { body } = await page(qui)("GET", "/taches");
    const lues = new Map(
      (
        body.routines as {
          id: string;
          channel: { group: boolean };
          needsConversation: boolean;
        }[]
      ).map((row) => [row.id, [row.channel.group, row.needsConversation]]),
    );
    expect(lues.get(enMarche)).toEqual([true, true]);
    expect(lues.get(arretee)).toEqual([true, true]);
    expect(lues.get(enPause)).toEqual([true, false]);
    expect(lues.get(seule)).toEqual([false, false]);
    // Conversation indisponible : c'est ce que la page en dit déjà.
    expect(lues.get(perdue)).toEqual([false, false]);
  });
});

/** Un objectif d'avant la règle, dont la conversation est un groupe. */
async function objectifVisant(
  qui: AgentActor,
  bot: string,
  { id: channelId, threadId }: { id: string; threadId: string },
  status: "active" | "paused" = "active",
) {
  const id = randomUUID();
  await database.insert(responsibilities).values({
    id,
    ownerUserId: qui.id,
    agentId: bot,
    channelId,
    threadId,
    title: "Clore le mois",
    instruction: "Rapprocher.",
    successCriteria: "Tout est rapproché.",
    subscriptions: [{ source: "github", eventType: "issues.opened" }],
    status,
  });
  return id;
}
async function objectif(id: string) {
  const [row] = await database
    .select()
    .from(responsibilities)
    .where(eq(responsibilities.id, id));
  if (!row) throw new Error("L'objectif a disparu.");
  return row;
}

describe("un objectif qui vise déjà un groupe", () => {
  const evenement = (qui: AgentActor) =>
    objectifs.ingestEvent({
      ownerUserId: qui.id,
      source: "github",
      externalId: randomUUID(),
      type: "issues.opened",
      payload: {},
    });
  const executions = (id: string) =>
    database
      .select({
        id: responsibilityRuns.id,
        status: responsibilityRuns.status,
        error: responsibilityRuns.error,
      })
      .from(responsibilityRuns)
      .where(eq(responsibilityRuns.responsibilityId, id))
      .orderBy(responsibilityRuns.createdAt);
  /** Fait tourner la file, et rend les fils où un tour est parti. */
  async function vider(suspendre = false) {
    const fils: string[] = [];
    const moteur = createResponsibilityEngine({
      store: objectifs,
      queue: createWorkQueue(database),
      runTurn: async ({ threadId, continuation }) => {
        fils.push(threadId);
        if (suspendre && !continuation)
          throw new HeadlessToolSuspension("Une validation attend.", {
            kind: "approval",
            approvalId: randomUUID(),
          } as never);
        return { replyText: REPONSE };
      },
    });
    await moteur.dispatch({ owner: "test", limit: 20 });
    return fils;
  }

  test("est mis en pause à l'exécution suivante, sans tour, et dit ce qu'il manque ensuite", async () => {
    const { qui, bot, groupe } = await alice();
    const avant = await conversations(qui);
    const id = await objectifVisant(qui, bot, groupe);
    expect((await evenement(qui)).runIds).toHaveLength(1);
    expect(await vider()).toEqual([]);
    expect(await executions(id)).toMatchObject([
      { status: "skipped", error: AVIS_OBJECTIF },
    ]);
    expect(await objectif(id)).toMatchObject({
      status: "paused",
      channelId: groupe.id,
    });

    // Un évènement reçu pendant l'arrêt : rien ne part, et l'historique le dit.
    expect((await evenement(qui)).runIds).toEqual([]);
    expect(await vider()).toEqual([]);
    expect(await executions(id)).toMatchObject([
      { status: "skipped", error: AVIS_OBJECTIF },
      { status: "skipped", error: AVIS_OBJECTIF },
    ]);
    expect(await apercu(groupe.id)).toBeNull();
    expect(await conversations(qui)).toEqual(avant);
  });

  test("mis en pause par la personne, il ne dit rien de plus qu'avant", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe, "paused");
    await evenement(qui);
    expect(await executions(id)).toEqual([]);
    expect(await objectifs.list(qui.id)).toMatchObject([
      { id, groupConversation: true, needsConversation: false },
    ]);
  });

  test("un groupe quitté ou supprimé n'en est plus un : l'objectif se reprend comme avant", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe, "paused");
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, groupe.id));
    const reprendre = () => page(qui)("POST", `/objectifs/${id}/resume`);
    expect((await reprendre()).status).toBe(200);
    await objectifs.transition(qui.id, id, "paused");
    await database
      .update(channels)
      .set({ deletedAt: null })
      .where(eq(channels.id, groupe.id));
    expect((await reprendre()).status).toBe(400);
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, groupe.id),
          eq(channelMemberships.userId, qui.id),
        ),
      );
    expect((await reprendre()).status).toBe(200);
    expect(await objectifs.list(qui.id)).toMatchObject([
      { groupConversation: false, needsConversation: false },
    ]);
    await database.delete(channels).where(eq(channels.id, groupe.id));
  });

  test("la personne choisit où il publie : il repart et y tourne", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const appel = page(qui);
    const id = await objectifVisant(qui, bot, groupe);
    expect(await objectifs.list(qui.id)).toMatchObject([
      { groupConversation: true, needsConversation: true },
    ]);
    await evenement(qui);
    await vider();
    expect(await objectifs.list(qui.id)).toMatchObject([
      { groupConversation: true, needsConversation: true },
    ]);

    const repris = await appel("POST", `/objectifs/${id}/resume`);
    expect(repris.status).toBe(400);
    expect(repris.body.code).toBe(REFUS_DE_LA_PAGE);
    const encore = await appel("PUT", `/objectifs/${id}/conversation`, {
      channelId: groupe.id,
    });
    expect(encore.body.code).toBe(REFUS_DE_LA_PAGE);
    expect(
      (await appel("PUT", `/objectifs/${id}/conversation`, {})).status,
    ).toBe(400);
    const ailleurs = await alice();
    expect(
      (
        await appel("PUT", `/objectifs/${id}/conversation`, {
          channelId: ailleurs.directe.id,
        })
      ).status,
    ).toBe(400);
    expect((await objectif(id)).status).toBe("paused");

    const choix = await appel("PUT", `/objectifs/${id}/conversation`, {
      channelId: directe.id,
    });
    expect(choix.status).toBe(200);
    expect(await objectif(id)).toMatchObject({
      status: "active",
      channelId: directe.id,
      threadId: directe.threadId,
    });
    expect(await objectifs.list(qui.id)).toMatchObject([
      { groupConversation: false, needsConversation: false },
    ]);
    await evenement(qui);
    expect(await vider()).toEqual([directe.threadId]);

    // Sorti du groupe puis mis en pause par la personne : c'est sa pause, l'événement n'y ajoute rien.
    await objectifs.transition(qui.id, id, "paused");
    const avant = (await executions(id)).length;
    await evenement(qui);
    expect((await executions(id)).length).toBe(avant);
  });

  test("un évènement déjà reçu tourne dans la conversation choisie", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    await evenement(qui);
    await objectifs.setConversation(qui.id, id, directe.id);
    expect(await vider()).toEqual([directe.threadId]);
  });

  test("une exécution qui attend finit dans son fil : l'objectif ne s'arrête et ne change qu'après", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const appel = page(qui);
    const id = await objectifVisant(qui, bot, directe);
    await evenement(qui);
    expect(await vider(true)).toEqual([directe.threadId]);
    // Tel qu'une version d'avant l'a laissé : elle attendait dans un groupe.
    await database
      .update(responsibilities)
      .set({ channelId: groupe.id, threadId: groupe.threadId })
      .where(eq(responsibilities.id, id));
    const [enAttente] = await executions(id);
    expect(enAttente?.status).toBe("waiting");

    const change = () =>
      appel("PUT", `/objectifs/${id}/conversation`, { channelId: directe.id });
    expect((await change()).body.code).toBe("goal.run_open");

    // La suivante est sautée avec sa raison. L'objectif reste actif, pour que la première se reprenne.
    await evenement(qui);
    expect(await vider()).toEqual([]);
    expect(await executions(id)).toMatchObject([
      { status: "waiting" },
      { status: "skipped", error: AVIS_OBJECTIF },
    ]);
    expect((await objectif(id)).status).toBe("active");

    // La personne le met en pause elle-même : elle peut le reprendre pour finir ce qui attend.
    await objectifs.transition(qui.id, id, "paused");
    expect((await objectifs.transition(qui.id, id, "active")).status).toBe(
      "active",
    );

    await objectifs.resumeWaiting(qui.id, enAttente?.id ?? "", { ok: true });
    expect((await change()).body.code).toBe("goal.run_open");
    expect(await vider()).toEqual([groupe.threadId]);
    expect((await executions(id))[0]).toMatchObject({ status: "succeeded" });

    // Plus rien n'attend : la suivante l'arrête, et la conversation peut changer.
    await evenement(qui);
    expect(await vider()).toEqual([]);
    expect((await objectif(id)).status).toBe("paused");
    expect((await change()).status).toBe(200);
  });

  test("sa demande perdue ne retient pas la personne : elle le termine et en crée un autre", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    await evenement(qui);
    const [{ id: perdue } = { id: "" }] = await executions(id);
    await database
      .update(responsibilityRuns)
      .set({ status: "waiting", waiting: { kind: "computer" } })
      .where(eq(responsibilityRuns.id, perdue));
    // Le passe-droit d'une tâche ne vaut rien ici : l'exécution reste entière, dans son fil.
    const change = await page(qui)("PUT", `/objectifs/${id}/conversation`, {
      channelId: directe.id,
      evenIfWaiting: true,
    });
    expect([change.status, change.body.code]).toEqual([409, "goal.run_open"]);
    expect((await objectif(id)).channelId).toBe(groupe.id);
    expect((await executions(id))[0]?.status).toBe("waiting");

    await objectifs.transition(qui.id, id, "completed");
    const autre = await objectifVisant(qui, bot, directe);
    await evenement(qui);
    expect(await vider()).toEqual([directe.threadId]);
    expect((await executions(autre))[0]?.status).toBe("succeeded");
  });

  test("la réponse à une question reprend l'exécution qui l'a posée, même suivie d'une autre sautée", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    const tours = [randomUUID(), randomUUID()];
    // Deux exécutions attendent chacune leur question, puis un événement est sauté.
    for (const runId of tours) {
      const { runIds } = await evenement(qui);
      await database
        .update(responsibilityRuns)
        .set({
          status: "waiting",
          waiting: { kind: PERSON_QUESTION_WAITING, continuation: { runId } },
        })
        .where(eq(responsibilityRuns.id, runIds[0] ?? ""));
    }
    await evenement(qui);
    expect(await vider()).toEqual([]);
    let toursAPart = 0;
    const tourAPart = async () => {
      toursAPart += 1;
      return { replyText: "Mars, donc." };
    };
    const repondre = (runId = "") =>
      resumePersonQuestion({
        ownerUserId: qui.id,
        question: {
          actorId: qui.id,
          botId: bot,
          threadId: groupe.threadId,
          runId,
          question: "Quel mois ?",
          mode: "completed_question",
          initiator: { kind: "responsibility", id },
        },
        response: "Mars.",
        messageId: "m",
        runTurn: tourAPart,
        responsibilities: objectifs,
        responsibilityTurn: () => tourAPart,
      });
    await repondre(tours[0]);
    expect((await executions(id)).map(({ status }) => status)).toEqual([
      "queued",
      "waiting",
      "skipped",
    ]);
    expect(await vider()).toEqual([groupe.threadId]);
    expect(toursAPart).toBe(0);

    // En pause, il ne reprend rien : la réponse garde le tour à part qu'elle avait, sans être refusée.
    await objectifs.transition(qui.id, id, "paused");
    await repondre(tours[1]);
    expect(toursAPart).toBe(1);
  });

  test("un événement reçu pendant que l'arrêt s'écrit laisse sa trace", async () => {
    const { qui, bot, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    await evenement(qui);
    const arret = Promise.withResolvers<void>();
    const verrou = Promise.withResolvers<void>();
    const [{ id: premiere } = { id: "" }] = await executions(id);
    const ecriture = database.transaction(async (transaction) => {
      await transaction
        .select({ id: responsibilities.id })
        .from(responsibilities)
        .where(eq(responsibilities.id, id))
        .for("update");
      verrou.resolve();
      await arret.promise;
      await transaction
        .update(responsibilityRuns)
        .set({ status: "skipped", error: AVIS_OBJECTIF })
        .where(eq(responsibilityRuns.id, premiere));
      await transaction
        .update(responsibilities)
        .set({ status: "paused" })
        .where(eq(responsibilities.id, id));
    });
    await verrou.promise;
    const recu = evenement(qui);
    await attendreUnVerrou();
    arret.resolve();
    await ecriture;
    expect((await recu).runIds).toEqual([]);
    expect(await executions(id)).toMatchObject([
      { status: "skipped", error: AVIS_OBJECTIF },
      { status: "skipped", error: AVIS_OBJECTIF },
    ]);
  });

  test("une exécution en cours empêche aussi le changement", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    const { runIds } = await evenement(qui);
    await database
      .update(responsibilityRuns)
      .set({ status: "running" })
      .where(eq(responsibilityRuns.id, runIds[0] ?? ""));
    await expect(
      objectifs.setConversation(qui.id, id, directe.id),
    ).rejects.toThrow("hasn't finished");
    expect((await objectif(id)).channelId).toBe(groupe.id);
  });

  test("terminé, il ne repart pas en changeant de conversation", async () => {
    const { qui, bot, directe, groupe } = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    await objectifs.transition(qui.id, id, "completed");
    await expect(
      objectifs.setConversation(qui.id, id, directe.id),
    ).rejects.toThrow("can't be resumed");
    expect((await objectif(id)).status).toBe("completed");
    expect(await objectifs.list(qui.id)).toMatchObject([
      { needsConversation: false },
    ]);
  });

  test("un objectif d'une autre personne reste introuvable", async () => {
    const { qui, bot, groupe } = await alice();
    const autre = await alice();
    const id = await objectifVisant(qui, bot, groupe);
    expect(
      (
        await page(autre.qui)("PUT", `/objectifs/${id}/conversation`, {
          channelId: autre.directe.id,
        })
      ).status,
    ).toBe(404);
  });

  test("ses propres outils n'en créent pas un autre dans le groupe", async () => {
    const { qui, bot, groupe } = await alice();
    const creer = responsibilityTools({
      store: objectifs,
      engine: { ingest: objectifs.ingestEvent },
      ownerUserId: qui.id,
      agentId: bot,
      channelId: groupe.id,
    }).find(({ name }) => name === "create_goal");
    expect(
      String(
        await creer?.execute({
          title: "Clore le mois",
          instruction: "Rapprocher.",
          successCriteria: "Tout est rapproché.",
          subscriptions: [],
        }),
      ),
    ).toContain(`Refused. A routine or a goal ${REFUS}`);
    expect(await objectifs.list(qui.id)).toEqual([]);
  });
});

test("la requête du guide des administrateurs trouve ce qui s'arrêtera, et rien d'autre", async () => {
  const { qui, bot, directe, groupe } = await alice();
  await tacheVisant(qui, bot, groupe.id);
  await tacheVisant(qui, bot, directe.id);
  await taches.setEnabled(
    qui.id,
    await tacheVisant(qui, bot, groupe.id),
    false,
  );
  await objectifVisant(qui, bot, groupe);
  await objectifVisant(qui, bot, directe);
  await objectifVisant(qui, bot, groupe, "paused");
  const [, requete = ""] =
    readFileSync(
      new URL("../../docs/guide/administrateurs.md", import.meta.url),
      "utf8",
    ).match(/```sql\n(WITH groupes AS[\s\S]*?)```/) ?? [];
  const lignes = await database.execute<{
    genre: string;
    email: string;
    nom: string;
  }>(sql.raw(requete));
  expect(
    [...lignes]
      .filter(({ email }) => email === `${qui.id}@example.test`)
      .map(({ genre, nom }) => [genre, nom]),
  ).toEqual([
    ["objectif", "Clore le mois"],
    ["tâche", "Point du jour"],
  ]);
});
