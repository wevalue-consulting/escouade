// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import { SHOW_APP_ACCESS_TOOL } from "@openbot/shared/connect-prompt";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { withSourceThread } from "../src/agents/source-thread";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import type { LanceurDesReprises } from "../src/approvals/person-response-sweep";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { type AuditInitiator, createAuditStore } from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import type { RegisteredAgent } from "../src/copilot";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  routineRuns,
  routines,
  userRoles,
  users,
  workItems,
} from "../src/db/schema";
import { localThreads } from "../src/db/schema/threads";
import type { EcartDeLaPersonne } from "../src/people/ecart";
import { appAccessTools } from "../src/plugins/app-access-tool";
import {
  APP_RESUME_KIND,
  APP_WATCH_KIND,
  createAttendreLaConnexion,
} from "../src/plugins/connexion-attendue";
import {
  COMPTE_ATTENDU_MAX_MS,
  COMPTE_JAMAIS_CONNECTE,
  COMPTE_REPRISE_COUPEE,
  createCompteConnecteDepuis,
  createConnexionResumeTick,
  createConnexionWatchTick,
  EXECUTION_REMPLACEE,
  PASSAGE_ECRIT_MS,
  purgeSettledConnexions,
  TACHE_DESACTIVEE,
} from "../src/plugins/connexion-reprise";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createServerPluginStore } from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore } from "../src/routines/store";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";

/*
 * Escouade (#2021) : UNE TÂCHE PROGRAMMÉE QUI A BESOIN D'UN COMPTE À CONNECTER.
 *
 * L'appel était refusé, le collègue IA le disait, et la page montrait « Exécutée ». Le passage attend
 * maintenant la personne, et se termine avec elle, une seule fois.
 *
 * Ce qui est réel : la base, le lanceur des tâches, le tour, les outils d'application, le coffre,
 * l'échange du jeton par HTTP, la veille et la reprise. Docs, son fournisseur d'identité et le modèle
 * sont simulés.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const serverId = "lasuite-docs";
const OUTIL = "list_recent_documents";
const NOTE_TITLE = "Relevé de décisions du comité";
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const auditStore = createAuditStore(database);
const queue = createWorkQueue(database);
const routineStore = createRoutineStore(database);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});
const fake = startFakeLaSuite({
  documents: [
    {
      id: "ffffffff-2021-4021-8021-ffffffffffff",
      title: NOTE_TITLE,
      content: "# Comité",
      readers: ["fanny"],
      editors: ["fanny"],
    },
  ],
});
const store = createServerPluginStore({
  singleUser: false,
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  exchangeRefreshToken: exchangeRefreshTokenOverHttp,
});

// ---- Le modèle -----------------------------------------------------------------------------------

const llm = new LLMock({ host: "127.0.0.1", port: 0 });
const requetes: ChatCompletionRequest[] = [];
const nomDeLOutil = (request: ChatCompletionRequest) =>
  (request.tools ?? [])
    .map((tool) => tool.function.name)
    .find((name) => name.endsWith(OUTIL)) ?? OUTIL;
const lire = (request: ChatCompletionRequest) => ({
  toolCalls: [{ name: nomDeLOutil(request), arguments: "{}" }],
});
/** Lit Docs tant qu'il n'a pas la liste, comme le ferait un modèle qui lit la réponse de son appel. */
let programme: (request: ChatCompletionRequest) => {
  content?: string;
  toolCalls?: { name: string; arguments: string }[];
};
const litDocs: typeof programme = (request: ChatCompletionRequest) => {
  const dernier = JSON.stringify(request.messages.at(-1) ?? "");
  if (dernier.includes(NOTE_TITLE)) return { content: "Un relevé, à relire." };
  if (dernier.includes(REFUSAL_MARKER))
    return { content: "Votre compte Docs n'est pas connecté." };
  return lire(request);
};

// ---- Le serveur ----------------------------------------------------------------------------------

const roster = new Map<string, RegisteredAgent>();
const outilsDe =
  (actorId: string, initiator?: AuditInitiator) => async (botId: string) => {
    const attendreLaConnexion = createAttendreLaConnexion(database, {
      ownerUserId: actorId,
      botId,
      initiator,
    });
    const commun = { store, botId, actorId, attendreLaConnexion };
    return [
      ...appAccessTools({ ...commun, composioConfigured: false }),
      ...(await grantedTools({ ...commun, initiator })),
    ];
  };
const resolver = createActorAgentResolver({
  loadAgents: async () => [...roster.values()],
  model: { provider: "openai", defaultModel: "gpt-5.5" },
  resolveModelApiKey: async () => "test-key",
  selectionForActor: () => ({
    loadSkills: async () => [],
    choose: async () => null,
  }),
  loadToolsForActor: outilsDe,
  // La consigne qui dit au modèle quelle application est à connecter, comme en vrai.
  loadAppsForActor: (userId) => (agentId) =>
    store.appAccessForBot({ userId, agentId, composioConfigured: false }),
});
const agentRunner = await PostgresAgentRunner.create({ database });
const platform = createLocalThreadPlatform(agentRunner);
const runTurn = createTurnRunner({
  admission: serverTurnAdmission,
  intelligence: platform,
  runner: serverRunnerView(agentRunner),
  buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
    resolver.resolveAgentForActor({ id: ownerUserId, role: "user" }, agentId, {
      initiator,
    }),
});
/** Les passages refusés parce que la conversation était prise (#743). */
const retraits: string[] = [];
/*
 * Nommé avant l'appel, et non écrit dedans : `retirerLeTour` arrive avec #743, et ce fichier se lit
 * avec elle comme sans elle.
 */
const cablage = {
  routineStore,
  channelStore,
  auditStore,
  ecart: async () => null,
  runTurn,
  retirerLeTour: async (_threadId: string, tour: string) => {
    retraits.push(tour);
  },
};
const lanceur = createRoutineRunner(cablage);
const people: string[] = [];
const bots: string[] = [];
/** Un serveur : sa veille et ses reprises. Deux noms, deux serveurs. */
let ecart: EcartDeLaPersonne = async () => null;
function serveur(nom: string) {
  const owner = `compte-${suite}-${nom}`;
  const regarder = createConnexionWatchTick({
    queue,
    owner,
    database,
    recordLine: (line) => agentRunner.recordDeadlineLine(line),
    compteConnecteDepuis: createCompteConnecteDepuis(store, {
      composioConfigured: false,
    }),
  });
  const reprendre = createConnexionResumeTick({
    queue,
    owner,
    database,
    runTurn: runTurn as LanceurDesReprises,
    responsibilityStore: {
      resumeWaiting: async () => {
        throw new Error("Aucun objectif dans cet essai.");
      },
    },
    // Une tâche programmée ne publie jamais dans un groupe (#1861).
    groupConversations: {
      continueWaiting: async (_id, run) => run(),
      closeWaiting: async () => false,
    },
    sourceForCoordinationRun:
      createRunSources(database).sourceForCoordinationRun,
    channelStore,
    actorFor,
    recordLine: (line) => agentRunner.recordDeadlineLine(line),
    notify: async () => {},
    auditStore,
    ecart: (id) => ecart(id),
    busyRetry: { firstMs: 0, maxMs: 0, tries: 40 },
  });
  return async () => {
    // Une veille est due quelques secondes plus tard : ici, tout de suite.
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(
        and(
          eq(workItems.kind, APP_WATCH_KIND),
          inArray(sql`${workItems.payload}->>'ownerUserId'`, people),
        ),
      );
    await regarder();
    for (let i = 0; i < 3; i += 1) await reprendre();
  };
}
const passer = serveur("a");

// ---- Les personnes et leurs tâches ---------------------------------------------------------------

const avant: Record<string, string | undefined> = {};
let serverExisted = false;
let clientBefore: string | null = null;
const CLIENT = { clientId: `escouade-${suite}`, clientSecret: "secret" };

beforeAll(async () => {
  llm.on({ predicate: () => true }, async (request) => {
    requetes.push(request);
    return programme(request);
  });
  const model = await llm.start();
  for (const [cle, valeur] of Object.entries({
    ...fake.environment(),
    OPENAI_BASE_URL: `${model}/v1`,
    OPENAI_API_KEY: "test-key",
    COPILOTKIT_TELEMETRY_DISABLED: "true",
  })) {
    avant[cle] = process.env[cle];
    process.env[cle] = valeur;
  }
  const [existing] = await database
    .select({ credentialId: mcpServers.credentialId })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  serverExisted = existing !== undefined;
  clientBefore = existing?.credentialId ?? null;
  await database
    .insert(mcpServers)
    .values({
      id: serverId,
      title: "Docs",
      vendor: "La Suite numérique",
      url: "https://docs.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    })
    .onConflictDoNothing();
  await database
    .insert(mcpTools)
    .values({
      serverId,
      name: OUTIL,
      vendorName: OUTIL,
      description: "Liste les documents récents.",
      inputSchema: {},
      effect: "read",
    })
    .onConflictDoNothing();
  const admin = await personne();
  await store.registerOAuthClient({ serverId, client: CLIENT, by: admin });
});
beforeEach(() => {
  requetes.length = 0;
  programme = litDocs;
});
afterEach(async () => {
  // Une veille laissée due serait lue par l'essai suivant.
  if (people.length)
    await database
      .delete(workItems)
      .where(
        and(
          like(workItems.kind, "app-connection.%"),
          inArray(sql`${workItems.payload}->>'ownerUserId'`, people),
        ),
      );
});
afterAll(async () => {
  await llm.stop();
  agentRunner.dispose();
  for (const [cle, valeur] of Object.entries(avant)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }
  await database
    .delete(mcpUserCredentials)
    .where(inArray(mcpUserCredentials.userId, people));
  await database
    .update(mcpServers)
    .set({ credentialId: clientBefore })
    .where(eq(mcpServers.id, serverId));
  await database
    .delete(credentials)
    .where(
      sql`${credentials.metadata} ->> 'clientId' = ${CLIENT.clientId} or ${inArray(credentials.keyId, people)}`,
    );
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, bots));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  await database
    .delete(localThreads)
    .where(inArray(localThreads.ownerId, people));
  const theirs = await database
    .select({ id: channelMemberships.channelId })
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, people));
  if (theirs.length)
    await database.delete(channels).where(
      inArray(
        channels.id,
        theirs.map(({ id }) => id),
      ),
    );
  await database.delete(users).where(inArray(users.id, people));
  if (bots.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, bots));
    await database.delete(agents).where(inArray(agents.id, bots));
  }
  await database.$client.close();
  fake.stop();
});

async function personne() {
  const id = `compte-${suite}-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Fanny",
    emailVerified: true,
  });
  await database.insert(userRoles).values({ userId: id, role: "user" });
  people.push(id);
  return id;
}
async function seed() {
  const id = await personne();
  const owner = await actorFor(id);
  const bot = await profileStore.create(owner, {
    name: "Assistant",
    title: "Veille",
    roleDescription: "Lit les documents de la personne.",
    visibility: "private",
  });
  bots.push(bot.id);
  roster.set(bot.id, {
    id: bot.id,
    name: "Assistant",
    type: "built_in",
    systemPrompt: "Fais ce que la personne demande.",
  });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${serverId}/${OUTIL}`, agentId: bot.id });
  const own = await channelStore.direct(owner, bot.id);
  const routineId = `compte-${suite}-${randomUUID()}`;
  await database.insert(routines).values({
    id: routineId,
    ownerUserId: id,
    agentId: bot.id,
    channelId: own.id,
    instruction: "Liste mes documents Docs récents.",
    cron: "0 2 * * *",
    nextRunAt: new Date(Date.now() + 86_400_000),
  });
  return { owner, botId: bot.id, own, routineId };
}
type Cas = Awaited<ReturnType<typeof seed>>;
const connecter = (s: Cas, refreshToken = fake.issueRefreshToken("fanny")) =>
  store.recordConnection({
    serverId,
    userId: s.owner.id,
    refreshToken,
    scope: "openid offline_access",
  });
/** Un passage de la tâche, comme son heure le lance. */
async function executer(s: Cas) {
  const id = randomUUID();
  await database.insert(routineRuns).values({ id, routineId: s.routineId });
  await lanceur.run(id);
  return async () => {
    const [ligne] = await database
      .select()
      .from(routineRuns)
      .where(eq(routineRuns.id, id));
    if (!ligne) throw new Error("Le passage n'est plus là.");
    return ligne;
  };
}
const files = (s: Cas, kind: string) =>
  database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, kind),
        eq(sql`${workItems.payload}->>'ownerUserId'`, s.owner.id),
      ),
    );
/** Comme si la veille avait commencé il y a `ms`. */
const vieillir = (s: Cas, ms: number) =>
  database
    .update(workItems)
    .set({
      payload: sql`${workItems.payload} || ${JSON.stringify({ depuis: new Date(Date.now() - ms).toISOString() })}::text::jsonb`,
    })
    .where(
      and(
        eq(workItems.kind, APP_WATCH_KIND),
        eq(sql`${workItems.payload}->>'ownerUserId'`, s.owner.id),
      ),
    );
/** Ce que la conversation montre du collègue IA, dans l'ordre. */
const dits = async (s: Cas) =>
  (
    await platform.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    })
  ).messages.flatMap((message) =>
    message.role === "assistant" && message.content ? [message.content] : [],
  );
const dernierMessage = async (s: Cas) =>
  (await database.select().from(channels).where(eq(channels.id, s.own.id)))[0]
    ?.lastMessage;

/** Un appel d'application, hors du lanceur des tâches. */
const contexte = (threadId: string): ApprovalContinuation => ({
  runId: randomUUID(),
  threadId,
  toolCallId: randomUUID(),
  toolName: `mcp__${serverId}__${OUTIL}`,
  args: {},
  messages: [],
  state: {},
  context: [],
  forwardedProps: {},
});
const appeler = async (
  s: Cas,
  initiator: AuditInitiator | undefined,
  source?: string,
) =>
  withSourceThread(source, () =>
    withApprovalContext(contexte(s.own.threadId), async () => {
      const outil = (await outilsDe(s.owner.id, initiator)(s.botId)).find(
        ({ ref }) => ref === `${serverId}/${OUTIL}`,
      );
      return outil?.execute({});
    }),
  );

describe("une tâche programmée a besoin d'un compte à connecter", () => {
  test("jamais connecté : le passage attend la personne, puis porte son vrai résultat", async () => {
    const s = await seed();
    const passage = await executer(s);
    expect(await passage()).toMatchObject({
      status: "waiting",
      error: expect.stringContaining("qui n'est pas connecté"),
      waiting: { kind: "app_connection", serverId },
    });
    expect(await dernierMessage(s)).toContain("votre compte Docs");
    // Le modèle n'a pas été relancé pour dire son refus.
    expect(requetes).toHaveLength(1);
    // Attendre la personne n'est pas être refusé par une conversation prise.
    expect(retraits).toEqual([]);
    await passer();
    await passer();
    expect((await passage()).status).toBe("waiting");
    expect(requetes).toHaveLength(1);
    // Le fil le dit une fois, là où il ne montrerait qu'un appel sans réponse.
    const attente = expect.stringContaining("Connectez-le dans Connexions,");
    expect(await dits(s)).toEqual([attente]);

    await connecter(s);
    // Deux serveurs regardent et reprennent ensemble.
    await Promise.all([serveur("b")(), serveur("c")()]);
    await passer();
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
      error: null,
    });
    // Une seule reprise : l'appel refait, puis la réponse.
    expect(requetes).toHaveLength(3);
    expect(JSON.stringify(requetes[1]?.messages)).toContain(
      "so this call did nothing",
    );
    expect(await dernierMessage(s)).toBe("Un relevé, à relire.");
    expect(await dits(s)).toEqual([attente, "Un relevé, à relire."]);
    expect(await files(s, APP_RESUME_KIND)).toHaveLength(1);
  }, 30_000);

  test("accès retiré par le fournisseur : le passage attend une reconnexion faite après lui", async () => {
    const s = await seed();
    await connecter(s, "jeton-perime");
    const passage = await executer(s);
    expect(await passage()).toMatchObject({
      status: "waiting",
      error: expect.stringContaining("dont l'accès a pris fin"),
    });
    await passer();
    expect((await passage()).status).toBe("waiting");
    await connecter(s);
    await passer();
    expect((await passage()).status).toBe("succeeded");
  }, 30_000);

  test("le compte reconnecté ne marche toujours pas : le passage attend de nouveau, sans boucler", async () => {
    const s = await seed();
    const passage = await executer(s);
    await connecter(s, "jeton-perime");
    await passer();
    await passer();
    await passer();
    expect((await passage()).status).toBe("waiting");
    // Un appel, puis une seule reprise.
    expect(requetes).toHaveLength(2);
    expect(await dits(s)).toEqual([
      expect.stringContaining("dont l'accès a pris fin"),
    ]);
    await connecter(s);
    await passer();
    expect((await passage()).status).toBe("succeeded");
  }, 30_000);

  test("reconnecté puis retiré avant la reprise : le passage attend encore", async () => {
    const s = await seed();
    const passage = await executer(s);
    await connecter(s, "jeton-perime");
    // Une conversation s'en sert la première, et le fournisseur le refuse.
    expect(await appeler(s, undefined)).toContain("withdrawn at the vendor");
    await passer();
    expect((await passage()).status).toBe("waiting");
    expect(requetes).toHaveLength(1);
  }, 30_000);

  test("la carte demandée au lieu de l'application, comme la consigne le dit : le passage attend aussi", async () => {
    const s = await seed();
    programme = (request) => {
      const consigne = JSON.stringify(request.messages);
      const dernier = JSON.stringify(request.messages.at(-1) ?? "");
      if (consigne.includes("Docs (needs ") && !dernier.includes("since"))
        return dernier.includes("connect-app")
          ? { content: "Voici la carte pour connecter Docs." }
          : {
              toolCalls: [
                { name: SHOW_APP_ACCESS_TOOL, arguments: '{"app":"Docs"}' },
              ],
            };
      return litDocs(request);
    };
    // Jamais connecté, puis accès retiré : deux nuits de suite.
    const premier = await executer(s);
    expect(await premier()).toMatchObject({
      status: "waiting",
      waiting: { kind: "app_connection", serverId },
    });
    await connecter(s, "jeton-perime");
    expect(await appeler(s, undefined)).toContain("withdrawn at the vendor");
    const second = await executer(s);
    expect(await second()).toMatchObject({
      status: "waiting",
      error: expect.stringContaining("dont l'accès a pris fin"),
    });
    await connecter(s);
    await passer();
    await passer();
    expect((await premier()).error).toBe(EXECUTION_REMPLACEE);
    expect((await second()).status).toBe("succeeded");
    expect(await dernierMessage(s)).toBe("Un relevé, à relire.");
  }, 30_000);

  /** La reprise est due, mais personne ne l'a encore prise. */
  const repriseDue = async (s: Cas) => {
    const [veille] = await files(s, APP_WATCH_KIND);
    if (!veille) throw new Error("Aucune veille.");
    await database
      .update(workItems)
      .set({ kind: APP_RESUME_KIND, runAt: new Date(0) })
      .where(eq(workItems.key, veille.key));
  };

  test("désactivée pendant l'attente : elle ne repart pas, avant comme après la connexion", async () => {
    for (const due of [false, true]) {
      const s = await seed();
      const passage = await executer(s);
      await connecter(s);
      if (due) await repriseDue(s);
      await database
        .update(routines)
        .set({ enabled: false })
        .where(eq(routines.id, s.routineId));
      requetes.length = 0;
      await passer();
      expect(await passage()).toMatchObject({
        status: "skipped",
        error: TACHE_DESACTIVEE,
        waiting: null,
      });
      expect(requetes).toHaveLength(0);
    }
  }, 30_000);

  test("« Lancer maintenant » juste après la connexion : le travail n'est pas fait deux fois", async () => {
    for (const due of [false, true]) {
      const s = await seed();
      const passage = await executer(s);
      await connecter(s);
      if (due) await repriseDue(s);
      // Le passage demandé tourne encore.
      await database
        .insert(routineRuns)
        .values({ id: randomUUID(), routineId: s.routineId });
      requetes.length = 0;
      await passer();
      expect((await passage()).error).toBe(EXECUTION_REMPLACEE);
      expect(requetes).toHaveLength(0);
    }
  }, 30_000);

  test("la personne retirée pendant l'attente : rien ne repart, et rien n'est dit en son nom", async () => {
    const s = await seed();
    const passage = await executer(s);
    await connecter(s);
    ecart = async (id) => (id === s.owner.id ? "person_removed" : null);
    try {
      const avant = await dits(s);
      await passer();
      expect(await passage()).toMatchObject({
        status: "skipped",
        error: expect.stringContaining("was removed"),
        waiting: null,
      });
      expect(requetes).toHaveLength(1);
      expect(await dits(s)).toEqual(avant);
    } finally {
      ecart = async () => null;
    }
  }, 30_000);

  test("un compte connecté avant l'appel refusé ne relance rien", async () => {
    const s = await seed();
    await connecter(s);
    const passage = await executer(s);
    expect((await passage()).status).toBe("succeeded");
    const id = randomUUID();
    await database.insert(routineRuns).values({
      id,
      routineId: s.routineId,
      status: "waiting",
      waiting: { serverId, appConnectionWaitId: id },
    });
    await database.insert(workItems).values({
      kind: APP_WATCH_KIND,
      key: id,
      payload: {
        ownerUserId: s.owner.id,
        botId: s.botId,
        serverId,
        title: "Docs",
        depuis: new Date().toISOString(),
      },
    });
    await passer();
    expect(await files(s, APP_RESUME_KIND)).toHaveLength(0);
  }, 30_000);

  test("plusieurs nuits sans compte : un seul passage repart, le plus récent", async () => {
    const s = await seed();
    const premier = await executer(s);
    const second = await executer(s);
    expect((await second()).status).toBe("waiting");
    await connecter(s);
    await passer();
    await passer();
    expect(await premier()).toMatchObject({
      status: "skipped",
      error: EXECUTION_REMPLACEE,
      waiting: null,
    });
    expect((await second()).status).toBe("succeeded");
    expect(requetes).toHaveLength(4);
  }, 30_000);

  test("sept jours sans compte : le passage est abandonné, et le dit", async () => {
    const s = await seed();
    const passage = await executer(s);
    await vieillir(s, COMPTE_ATTENDU_MAX_MS - 60_000);
    await passer();
    expect((await passage()).status).toBe("waiting");
    await vieillir(s, COMPTE_ATTENDU_MAX_MS + 60_000);
    await passer();
    expect(await passage()).toMatchObject({
      status: "skipped",
      error: COMPTE_JAMAIS_CONNECTE,
      waiting: null,
    });
    expect((await files(s, APP_WATCH_KIND))[0]?.finishedAt).toBeInstanceOf(
      Date,
    );
    expect(requetes).toHaveLength(1);
  }, 30_000);

  test("la tâche supprimée : la veille s'arrête, sans se presser", async () => {
    const s = await seed();
    await executer(s);
    await database.delete(routines).where(eq(routines.id, s.routineId));
    await passer();
    // Le passage pourrait n'être pas encore écrit.
    expect((await files(s, APP_WATCH_KIND))[0]?.finishedAt).toBeNull();
    await vieillir(s, PASSAGE_ECRIT_MS + 60_000);
    await passer();
    expect((await files(s, APP_WATCH_KIND))[0]?.finishedAt).toBeInstanceOf(
      Date,
    );
  }, 30_000);

  test("coupée par un redémarrage : la reprise n'est jamais refaite, et la personne le lit", async () => {
    const s = await seed();
    const passage = await executer(s);
    const [veille] = await files(s, APP_WATCH_KIND);
    if (!veille) throw new Error("Aucune veille.");
    await database.delete(workItems).where(eq(workItems.key, veille.key));
    await database.insert(workItems).values({
      kind: APP_RESUME_KIND,
      key: veille.key,
      payload: veille.payload,
      attempts: 1,
      claimedBy: "un-serveur-arrete",
      leaseUntil: new Date(0),
    });
    await passer();
    expect(requetes).toHaveLength(1);
    expect((await passage()).status).toBe("failed");
    expect(await dernierMessage(s)).toBe(COMPTE_REPRISE_COUPEE);
  }, 30_000);

  test("les lignes finies depuis longtemps quittent la file, pas les autres", async () => {
    const s = await seed();
    await executer(s);
    await connecter(s);
    await passer();
    await purgeSettledConnexions(queue);
    expect(await files(s, APP_RESUME_KIND)).toHaveLength(1);
    await database
      .update(workItems)
      .set({ finishedAt: new Date(0) })
      .where(eq(sql`${workItems.payload}->>'ownerUserId'`, s.owner.id));
    await purgeSettledConnexions(queue);
    expect(await files(s, APP_WATCH_KIND)).toHaveLength(0);
    expect(await files(s, APP_RESUME_KIND)).toHaveLength(0);
  }, 30_000);
});

describe("tout autre tour garde le refus et sa carte", () => {
  test("une conversation, une relance, la tâche d'une autre personne, un sous-agent", async () => {
    const s = await seed();
    const autre = await seed();
    const tache = { kind: "routine", id: s.routineId } as const;
    for (const [initiator, source] of [
      [undefined, undefined],
      [{ kind: "person" }, undefined],
      [{ kind: "routine", id: `follow-up:${randomUUID()}` }, undefined],
      [{ kind: "routine", id: autre.routineId }, undefined],
      [tache, "le-fil-du-parent"],
    ] as const)
      expect(await appeler(s, initiator, source)).toStartWith(
        `${REFUSAL_MARKER} [connect-app]`,
      );
    expect(await files(s, APP_WATCH_KIND)).toHaveLength(0);
    // La même tâche, dans son propre fil : elle attend.
    await expect(appeler(s, tache, s.own.threadId)).rejects.toThrow(
      "votre compte Docs",
    );
  });

  test("un compte partagé, ou un autre refus, ne se règle pas par la personne", async () => {
    const s = await seed();
    const attendre = createAttendreLaConnexion(database, {
      ownerUserId: s.owner.id,
      botId: s.botId,
      initiator: { kind: "routine", id: s.routineId },
    });
    await withApprovalContext(contexte(s.own.threadId), async () => {
      const { connectAppRefusal } = await import(
        "@openbot/shared/connect-prompt"
      );
      const refus = (reason: "shared" | "access") =>
        new Error(
          connectAppRefusal({
            serverId,
            title: "Docs",
            message: "Non.",
            reason,
          }),
        );
      expect(await attendre(refus("shared"), new Date())).toBeNull();
      expect(await attendre(refus("access"), new Date())).toBeNull();
      expect(await attendre(new Error("Une panne."), new Date())).toBeNull();
    });
    expect(await files(s, APP_WATCH_KIND)).toHaveLength(0);
  });
});
