// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import type { HandoffSource } from "@openbot/shared/computer-control";
import {
  HeadlessToolSuspension,
  type HeadlessWaiting,
} from "@openbot/toolkit/headless-tools";
import { createTurnRunner, TurnStoppedError } from "@openbot/toolkit/run-turn";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import {
  type Control,
  ControlError,
  ControlRequestError,
  createControl,
  HELP_REQUEST_TTL_MS,
} from "../../agent-computer/src/control";
import type { StoredControl } from "../../agent-computer/src/control-store";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { followUpInitiator } from "../src/agents/follow-up-initiator";
import { withApprovalContext } from "../src/approvals/types";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import type { LanceurDesReprises } from "../src/approvals/person-response-sweep";
import { createApprovalStore } from "../src/approvals/store";
import {
  type AuditInitiator,
  createAuditStore,
  PERSON_INITIATOR,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { activiteDuGroupe } from "../src/channels/apercu";
import { queueTurn } from "../src/channels/file-d-attente-serveur";
import {
  createGroupConversations,
  createGroupStore,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { botSeat, personSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import {
  createRepriseParLeServeur,
  createVeiller,
  HELP_RESUME_KIND,
  HELP_WATCH_KIND,
} from "../src/computer/help-queue";
import {
  AIDE_NON_REPRISE,
  AIDE_REPRISE_AU_DELAI,
  AIDE_REPRISE_COUPEE,
  createHelpResumeTick,
  purgeSettledHelp,
  SANS_REPRISE,
} from "../src/computer/help-resume";
import {
  createHelpWatchTick,
  INJOIGNABLE_MAX_MS,
} from "../src/computer/help-watch";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import type { ComputerState } from "../src/computer/schema";
import type { RegisteredAgent } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channelMemberships,
  channels,
  responsibilityRuns,
  routineRuns,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import { groupBotThreads, groupMessages } from "../src/db/schema/group";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import { deliveryTurn } from "../src/delivery/turn";
import { createPrivateShareCheck } from "../src/proactive/private-share";
import { createResponsibilityStore } from "../src/responsibilities/store";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { readTaskStates } from "../src/tasks/state";
import { createTaskTurn } from "../src/tasks/turn";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#1868) : UN TOUR SANS ÉCRAN ARRÊTÉ SUR SON ORDINATEUR.
 *
 * Il demande de l'aide, trouve la main déjà prise, ou demande un secret. La personne répond, et rien
 * ne le relançait : le passage de la tâche programmée restait « en attente » pour toujours.
 *
 * Le banc prend les vraies pièces : les outils sans écran, la passerelle, les routes des ordinateurs,
 * l'état de la main de l'ordinateur (`agent-computer/src/control.ts`), le registre, le runner durable
 * et la base. Seuls le modèle et la page du navigateur sont programmés.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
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
const validations = createApprovalStore(database);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

// ---- Le modèle -----------------------------------------------------------------------------------

const llm = new LLMock({ host: "127.0.0.1", port: 0 });
type Pas = {
  content?: string;
  toolCalls?: { name: string; arguments: string }[];
};
let script: (request: ChatCompletionRequest) => Pas | Promise<Pas> = () => ({
  content: "Fait.",
});
/** Ce que le modèle a reçu, dans l'ordre. */
const requetes: ChatCompletionRequest[] = [];
const recit = (request: ChatCompletionRequest | undefined) =>
  JSON.stringify(request?.messages ?? []);
const appeler = (name: string, args: unknown = {}): Pas => ({
  toolCalls: [{ name, arguments: JSON.stringify(args) }],
});
const AIDE = appeler("computer_request_help", {
  reason: "Résolvez la vérification.",
});
const LIBELLE = "le code reçu par téléphone";
const DEMANDE_DE_SECRET = appeler("computer_request_secret", {
  label: LIBELLE,
  ref: "e12",
  snapshotId: 1,
});

// ---- L'ordinateur --------------------------------------------------------------------------------

type Poste = {
  control: Control;
  /** Ce que la page contient. Le seul endroit où un secret existe. */
  champs: Map<string, string>;
  garde?: StoredControl;
  decalage: number;
  etat: ComputerState;
  /** Comme un ordinateur d'avant #1868 : il ne dit pas qui a répondu. */
  ancien?: true;
};
const postes = new Map<string, Poste>();
const JETON = "code-a-usage-unique";
function allumer(garde?: StoredControl): Poste {
  const poste = {
    champs: new Map(),
    decalage: 0,
    etat: "ready",
    garde,
  } as unknown as Poste;
  poste.control = createControl(
    () => new Date(Date.now() + poste.decalage).toISOString(),
    {
      store: {
        load: () => poste.garde,
        save: (etat) => {
          poste.garde = structuredClone(etat);
        },
      },
    },
  );
  return poste;
}
const posteDe = (botId: string) => {
  const poste = postes.get(botId) ?? allumer();
  postes.set(botId, poste);
  return poste;
};
const redemarrer = (botId: string) =>
  postes.set(botId, allumer(posteDe(botId).garde));

/** Répond comme `agent-computer/src/index.ts`, avec le vrai état de la main. */
async function repondre(
  poste: Poste,
  url: URL,
  corps: Record<string, string>,
): Promise<unknown> {
  const { control } = poste;
  const page = `https://exemple.fr/connexion?jeton=${JETON}`;
  switch (url.pathname) {
    case "/control":
      return control.get(url.searchParams.get("requestId") ?? undefined);
    case "/control/request":
      return control.requestHelp(
        corps.reason,
        corps.toolCallId,
        corps.source as HandoffSource,
        page,
      );
    case "/control/take":
      return control.take(corps.requestId, corps.by);
    case "/control/release":
      return control.release(
        corps.requestId,
        poste.ancien ? undefined : corps.by,
      );
    case "/control/cancel":
      return control.cancel(corps.requestId, corps.by);
    case "/control/secret":
      return control.requestSecret(corps);
    case "/human/secret": {
      const demande = control.pendingSecret();
      if (!demande) throw new ControlRequestError("Rien n'est demandé.", 409);
      poste.champs.set(demande.ref, corps.text);
      control.secretSupplied(corps.by);
      return { supplied: true, characters: corps.text.length, url: page };
    }
    case "/navigate": {
      control.admitBotAction(true)();
      const { request } = control.requestHelp("Vérification.", undefined);
      return {
        url: corps.url,
        title: "Un instant",
        text: "",
        challenge: {
          kind: "cloudflare",
          reason: "La page demande une vérification.",
          requestId: request?.id,
        },
      };
    }
    default:
      control.admitBotAction()();
      return { entries: [], path: "." };
  }
}
/** Les réveils de chaque poste : les veilles des autres essais ne comptent pas. */
const reveils = new Map<string, number>();
const fournisseur: ComputerProvider = {
  name: "essai",
  isolation: "per-person",
  locate: async ({ botId }) => {
    reveils.set(botId, (reveils.get(botId) ?? 0) + 1);
    return "http://agent-computer:4100";
  },
  status: async ({ botId }) => ({ botId, state: posteDe(botId).etat }),
  stop: async () => ({ wasRunning: true }),
  reset: async () => ({ cleared: true }),
  list: async () => [],
};
/** Un collègue IA isolé a son ordinateur à lui, que plusieurs personnes peuvent atteindre. */
const partages = new Set<string>();
const passerelle = createComputerGateway({
  provider: fournisseur,
  auditStore,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  seats: {
    seatFor: async (botId, personId) =>
      partages.has(botId) ? botSeat(botId) : personSeat(personId, botId),
  },
  fetchImpl: (async (adresse: string, init?: RequestInit) => {
    const poste = posteDe(
      new Headers(init?.headers).get("x-openbot-bot-id") ?? "",
    );
    try {
      return Response.json(
        await repondre(
          poste,
          new URL(adresse),
          init?.body ? JSON.parse(String(init.body)) : {},
        ),
      );
    } catch (error) {
      if (error instanceof ControlError) {
        const { request } = poste.control.get();
        return Response.json(
          {
            error: error.message,
            humanHasControl: true,
            requestId: request?.id,
            handoff: request,
          },
          { status: 409 },
        );
      }
      if (error instanceof ControlRequestError)
        return Response.json(
          { error: error.message, controlRequestError: true },
          { status: error.status },
        );
      throw error;
    }
  }) as typeof fetch,
});

/** Les gestes d'une personne dans l'application, par les vraies routes. */
function gestes(qui: string, botId: string) {
  const sous: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: qui,
      email: `${qui}@example.invalid`,
      name: qui,
      role: "user",
    } as never);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>().route(
    "/api/computers",
    createComputerRoutes(
      passerelle,
      { get: () => undefined } as unknown as PolicyStore,
      sous,
      async () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      createRepriseParLeServeur(database),
    ),
  );
  const envoyer = async (chemin: string, corps: unknown) => {
    const reponse = await app.request(
      `http://escouade.test/api/computers/${botId}${chemin}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corps),
      },
    );
    if (!reponse.ok) throw new Error(await reponse.text());
    return (await reponse.json()) as ReturnType<Control["get"]>;
  };
  const enCours = () => posteDe(botId).control.get().request?.id;
  return {
    /** L'application relancerait-elle ce tour elle-même ? Lu comme elle le lit. */
    async proposeLaReprise() {
      const reponse = await app.request(
        `http://escouade.test/api/computers/${botId}/control`,
      );
      const etat = (await reponse.json()) as ReturnType<Control["get"]>;
      expect(etat.request?.toolCallId).toBeString();
      return etat.resumedByServer !== etat.request?.toolCallId;
    },
    demander: () =>
      envoyer("/control/request", { reason: "Je prends.", source: "manual" }),
    prendre: () => envoyer("/control/take", { requestId: enCours() }),
    rendre: () => envoyer("/control/release", { requestId: enCours() }),
    annuler: () => envoyer("/control/cancel", { requestId: enCours() }),
    donner: (text: string) => envoyer("/human/secret", { text }),
    async aider() {
      await this.prendre();
      return this.rendre();
    },
  };
}

// ---- Le serveur ----------------------------------------------------------------------------------

const roster = new Map<string, RegisteredAgent>();
const resolver = createActorAgentResolver({
  loadAgents: async () => [...roster.values()],
  model: { provider: "openai", defaultModel: "gpt-5.5" },
  resolveModelApiKey: async () => "test-key",
  selectionForActor: () => ({
    loadSkills: async () => [],
    choose: async () => null,
  }),
  loadToolsForActor: () => async () => [],
});
const runner = await PostgresAgentRunner.create({ database });
const platform = createLocalThreadPlatform(runner);
const veiller = createVeiller(database);
const runTurn = createTurnRunner({
  admission: serverTurnAdmission,
  intelligence: platform,
  runner: serverRunnerView(runner),
  buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
    resolver.resolveAgentForActor({ id: ownerUserId, role: "user" }, agentId, {
      initiator,
    }),
  toolsForTurn: async ({ ownerUserId, agentId, initiator }) =>
    createHeadlessComputerTools({
      gateway: passerelle,
      seat: await passerelle.seatFor(agentId, ownerUserId),
      actor: { id: ownerUserId, userId: ownerUserId, initiator },
      veiller,
    }),
});
const conversationsDeGroupe = (
  options: Partial<Parameters<typeof createGroupConversations>[0]> = {},
) =>
  createGroupConversations({
    ecart: async () => null,
    store: createGroupStore(database, randomUUID),
    queue,
    owner: `aide-${suite}`,
    roster: async (ownerUserId, channelId) => {
      const channel = await channelStore.get(
        await actorFor(ownerUserId),
        channelId,
      );
      return (channel?.agentIds ?? []).map((id) => ({
        id,
        name: `Collègue ${id.slice(0, 4)}`,
        ownerUserId,
        visibility: "private" as const,
      }));
    },
    runTurn,
    caps: { maxDepth: 1, maxPerRun: 1 },
    mayAddress: async () => false,
    activity: activiteDuGroupe(channelStore, actorFor),
    auditStore,
    ...options,
  });

/** Ce qui est parti hors de l'écran (Slack, téléphone). */
const avis: string[] = [];
/** Un serveur : sa veille et ses reprises. Deux noms, deux serveurs. */
function serveur(
  nom: string,
  autrement: Partial<Parameters<typeof createHelpResumeTick>[0]> = {},
) {
  const owner = `aide-${suite}-${nom}`;
  const regarder = createHelpWatchTick({
    queue,
    owner,
    database,
    gateway: passerelle,
  });
  const reprendre = createHelpResumeTick({
    queue,
    owner,
    database,
    runTurn: runTurn as LanceurDesReprises,
    responsibilityStore: {
      resumeWaiting: async () => {
        throw new Error("Aucun objectif dans cet essai.");
      },
    },
    groupConversations: conversationsDeGroupe(),
    sourceForCoordinationRun:
      createRunSources(database).sourceForCoordinationRun,
    channelStore,
    actorFor,
    recordLine: (line) => runner.recordDeadlineLine(line),
    notify: async (_scope, { text }) => void avis.push(text),
    auditStore,
    ecart: async () => null,
    // Aucune attente : le nombre d'essais ne dépend pas de la vitesse de la machine.
    busyRetry: { firstMs: 0, maxMs: 0, tries: 40 },
    ...autrement,
  });
  /** Une veille est due deux secondes plus tard : ici, tout de suite. */
  const voir = async () => {
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(
        and(
          eq(workItems.kind, HELP_WATCH_KIND),
          inArray(sql`${workItems.payload}->>'ownerUserId'`, people),
        ),
      );
    await regarder();
  };
  return {
    voir,
    reprendre,
    async passer() {
      await voir();
      for (let i = 0; i < 6; i += 1) await reprendre();
    },
  };
}
const { passer } = serveur("a");

// ---- Les personnes et ce qui attend --------------------------------------------------------------

const people: string[] = [];
const objectifsLances: string[] = [];
const bots: string[] = [];
const avant: Record<string, string | undefined> = {};
const retenus: Array<() => void> = [];

beforeAll(async () => {
  llm.on({ predicate: () => true }, async (request) => {
    requetes.push(request);
    return script(request);
  });
  const model = await llm.start();
  for (const [cle, valeur] of Object.entries({
    OPENAI_BASE_URL: `${model}/v1`,
    OPENAI_API_KEY: "test-key",
    COPILOTKIT_TELEMETRY_DISABLED: "true",
  })) {
    avant[cle] = process.env[cle];
    process.env[cle] = valeur;
  }
});
beforeEach(() => {
  requetes.length = 0;
  avis.length = 0;
  reveils.clear();
  script = () => ({ content: `Réponse ${requetes.length}` });
});
afterEach(() => {
  for (const liberer of retenus.splice(0)) liberer();
});
afterAll(async () => {
  await llm.stop();
  runner.dispose();
  for (const [cle, valeur] of Object.entries(avant)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }
  if (people.length) {
    await database.delete(workItems).where(
      or(
        inArray(sql`${workItems.payload}->>'ownerUserId'`, people),
        // Laissés dus, la boucle des objectifs d'une autre suite les prendrait.
        objectifsLances.length
          ? inArray(sql`${workItems.payload}->>'runId'`, objectifsLances)
          : undefined,
      ),
    );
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
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, bots));
    await database.delete(agents).where(inArray(agents.id, bots));
  }
  await database.$client.close();
});

async function collegueDe(owner: AgentActor) {
  const bot = await profileStore.create(owner, {
    name: "Assistant",
    title: "Démarches",
    roleDescription: "Fait les démarches de la personne.",
    visibility: "private",
  });
  bots.push(bot.id);
  roster.set(bot.id, {
    id: bot.id,
    name: "Assistant",
    type: "built_in",
    systemPrompt: "Fais ce que la personne demande.",
  });
  return bot.id;
}
async function seed() {
  const id = `aide-${suite}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Alice" });
  people.push(id);
  const owner = await actorFor(id);
  const botId = await collegueDe(owner);
  const own = await channelStore.direct(owner, botId);
  return { owner, botId, own, moi: gestes(id, botId) };
}
type Tour = Awaited<ReturnType<typeof seed>>;
const ecrire = (
  s: Tour,
  texte: string,
  threadId = s.own.threadId,
  initiator: AuditInitiator = PERSON_INITIATOR,
) =>
  runTurn({
    ownerUserId: s.owner.id,
    routineId: `aide-${suite}`,
    agentId: s.botId,
    threadId,
    instruction: texte,
    userMessage: { id: randomUUID(), role: "user", content: texte },
    initiator,
  });
/** Un tour qui s'arrête sur `pas`. */
async function arreterSur(
  s: Tour,
  pas: Pas,
  {
    initiator,
    threadId,
  }: { initiator?: AuditInitiator; threadId?: string } = {},
) {
  const normal = script;
  script = () => pas;
  const arret = await ecrire(s, "Fais ma démarche.", threadId, initiator).then(
    () => undefined,
    (error: unknown) => error,
  );
  script = normal;
  if (!(arret instanceof HeadlessToolSuspension)) throw arret;
  return {
    id: String(arret.waiting.computerWaitId),
    waiting: arret.waiting,
    message: arret.message,
  };
}
/** Une tâche programmée dont le passage attend cette demande. */
async function passageQuiAttend(
  s: Tour,
  waiting: Record<string, unknown>,
  routineId = `aide-${suite}-${randomUUID()}`,
) {
  await database.insert(routines).values({
    id: routineId,
    ownerUserId: s.owner.id,
    agentId: s.botId,
    channelId: s.own.id,
    instruction: "Fais ma démarche chaque lundi.",
    cron: "0 9 * * 1",
    nextRunAt: new Date(Date.now() + 86_400_000),
  });
  const id = randomUUID();
  await database
    .insert(routineRuns)
    .values({ id, routineId, status: "waiting", waiting });
  return async () =>
    (
      await database.select().from(routineRuns).where(eq(routineRuns.id, id))
    )[0];
}
/** Une tâche programmée arrêtée sur `pas`. */
async function tacheArreteeSur(pas: Pas, s?: Tour) {
  const tour = s ?? (await seed());
  const routineId = `aide-${suite}-${randomUUID()}`;
  const arret = await arreterSur(tour, pas, {
    initiator: { kind: "routine", id: routineId },
  });
  return {
    s: tour,
    ...arret,
    passage: await passageQuiAttend(tour, arret.waiting, routineId),
  };
}
/** Un tour qui tient la conversation jusqu'à `finir`. */
async function occuper(s: Tour) {
  const normal = script;
  const parti = Promise.withResolvers<void>();
  const retenu = Promise.withResolvers<void>();
  retenus.push(retenu.resolve);
  script = async () => {
    script = normal;
    parti.resolve();
    await retenu.promise;
    return { content: "Je réponds à autre chose." };
  };
  const tour = ecrire(s, "Où en es-tu ?");
  await parti.promise;
  return async () => {
    retenu.resolve();
    await tour;
  };
}
const file = async (kind: string, id: string) =>
  (
    await database
      .select()
      .from(workItems)
      .where(and(eq(workItems.kind, kind), eq(workItems.key, id)))
  )[0];
/** Écrit dans la veille, comme si le temps avait passé. */
const noter = (id: string, champs: Record<string, unknown>) =>
  database
    .update(workItems)
    .set({
      payload: sql`${workItems.payload} || ${JSON.stringify(champs)}::text::jsonb`,
    })
    .where(eq(workItems.key, id));
/** Ce que la conversation montre du collègue IA, dans l'ordre. */
const dits = async (s: Tour) =>
  (
    await platform.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    })
  ).messages.flatMap((message) =>
    message.role === "assistant" && message.content ? [message.content] : [],
  );
const conversation = async (id: string) =>
  (await database.select().from(channels).where(eq(channels.id, id)))[0];

const REUSSI = { status: "succeeded", waiting: null, error: null } as const;
/** Les tables de la base où ce texte paraît. */
async function tablesOuParait(texte: string) {
  const tables = (await database.execute(
    sql`select table_name as nom from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  )) as unknown as { nom: string }[];
  const trouvees: string[] = [];
  for (const { nom } of tables) {
    const [lue] = (await database.execute(
      sql`select exists (select 1 from ${sql.identifier(nom)} t where position(${texte} in t::text) > 0) as la`,
    )) as unknown as { la: boolean }[];
    if (lue?.la) trouvees.push(nom);
  }
  return trouvees.sort();
}
/** La dernière demande mise en veille pour cette personne. */
const derniereVeille = async ({ owner }: Tour) => {
  const [ligne] = await database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, HELP_WATCH_KIND),
        sql`${workItems.payload}->>'ownerUserId' = ${owner.id}`,
      ),
    )
    .orderBy(desc(workItems.createdAt))
    .limit(1);
  if (!ligne) throw new Error("Aucune demande n'est en veille.");
  return ligne;
};

describe("la personne a répondu dans le navigateur", () => {
  test("la main rendue : le collègue IA reprend une seule fois, et le passage porte son vrai résultat", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await passer();
    expect(await passage()).toMatchObject({ status: "waiting" });
    await s.moi.prendre();
    await passer();
    // La personne a encore la main : rien ne part.
    expect(requetes).toHaveLength(1);
    await s.moi.rendre();
    // Deux serveurs regardent et reprennent ensemble.
    await Promise.all([serveur("b").passer(), serveur("c").passer()]);
    await passer();
    expect(requetes).toHaveLength(2);
    expect(recit(requetes[1])).toContain("did what you asked");
    expect(await passage()).toMatchObject(REUSSI);
    expect((await conversation(s.own.id))?.lastMessage).toBe("Réponse 2");
    expect((await file(HELP_RESUME_KIND, id))?.finishedAt).toBeInstanceOf(Date);
  }, 30_000);

  test("la conversation est occupée : la reprise attend la fin de l'autre tour", async () => {
    const { s, passage } = await tacheArreteeSur(AIDE);
    const finir = await occuper(s);
    await s.moi.aider();
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject({ status: "waiting" });
    await finir();
    await passer();
    expect(requetes).toHaveLength(3);
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("la main déjà prise : l'appel arrêté n'a rien fait, et le collègue IA le lit", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.prendre();
    const { passage } = await tacheArreteeSur(
      appeler("computer_list_files"),
      s,
    );
    await s.moi.rendre();
    await passer();
    expect(requetes).toHaveLength(2);
    const lu = recit(requetes[1]);
    expect(lu).toContain("notPerformed");
    expect(lu).toContain("so this call did nothing");
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("une page qui demandait une personne : le collègue IA lit qu'elle s'en est occupée", async () => {
    const { s, passage } = await tacheArreteeSur(
      appeler("computer_navigate", { url: "https://exemple.fr/" }),
    );
    await s.moi.aider();
    await passer();
    expect(recit(requetes[1])).toContain("The page needed a person");
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("l'application ne propose de reprendre que le tour que le serveur ne relance pas", async () => {
    const { s } = await tacheArreteeSur(AIDE);
    expect(await s.moi.proposeLaReprise()).toBe(false);
    await s.moi.aider();
    await serveur("a").voir();
    expect(await s.moi.proposeLaReprise()).toBe(false);
    await passer();
    // Le tour est repris : le bouton en lancerait un second.
    expect(await s.moi.proposeLaReprise()).toBe(false);
    expect(requetes).toHaveLength(2);

    // Le fil d'un sous-agent n'a rien qui l'attend : le serveur ne le relance pas, et ne le dit pas.
    const seul = await seed();
    const ailleurs = { threadId: randomUUID() };
    await arreterSur(seul, AIDE, ailleurs);
    expect(await seul.moi.proposeLaReprise()).toBe(true);
    await seul.moi.aider();
    await serveur("a").voir();
    expect(await seul.moi.proposeLaReprise()).toBe(true);
    await serveur("a", {
      busyRetry: { firstMs: 0, maxMs: 0, tries: 0 },
    }).reprendre();
    expect(await seul.moi.proposeLaReprise()).toBe(true);

    // Coupée juste après avoir clos le passage : le tour a tourné, le bouton ne revient pas.
    const coupe = await tacheArreteeSur(AIDE);
    await coupe.s.moi.aider();
    await passer();
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        finishedAt: null,
        leaseUntil: new Date(0),
      })
      .where(
        and(eq(workItems.kind, HELP_RESUME_KIND), eq(workItems.key, coupe.id)),
      );
    await passer();
    expect((await file(HELP_RESUME_KIND, coupe.id))?.finishedAt).toBeInstanceOf(
      Date,
    );
    expect(await coupe.s.moi.proposeLaReprise()).toBe(false);

    // Un passage arrêté par la main d'un autre appel ne dit rien de cet appel-là.
    await arreterSur(seul, AIDE, ailleurs);
    await seul.moi.prendre();
    await tacheArreteeSur(appeler("computer_list_files"), seul);
    expect(await seul.moi.proposeLaReprise()).toBe(true);
  }, 30_000);

  test("une conversation et une tâche sur la même demande : seul l'appel de la tâche est dit repris", async () => {
    const { s, passage } = await tacheArreteeSur(AIDE);
    const deLaTache = posteDe(s.botId).control.get().request?.toolCallId;
    // La conversation demande de l'aide à son tour : l'ordinateur rend la demande de la tâche.
    const { request } = await passerelle.requestHelp(
      await passerelle.seatFor(s.botId, s.owner.id),
      { id: s.owner.id, userId: s.owner.id },
      "Encore une étape.",
      "appel-de-la-conversation",
    );
    expect(request?.toolCallId).toBe(deLaTache as string);
    // Prendre et rendre la main le disent aussi, sans attendre la lecture suivante.
    expect((await s.moi.prendre()).resumedByServer).toBe(deLaTache as string);
    expect((await s.moi.rendre()).resumedByServer).toBe(deLaTache as string);
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("deux passages arrêtés par la même main : chacun reprend une fois", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.prendre();
    const liste = appeler("computer_list_files");
    const premier = await tacheArreteeSur(liste, s);
    const second = await tacheArreteeSur(liste, s);
    expect(second.waiting.requestId).toBe(premier.waiting.requestId as string);
    await s.moi.rendre();
    await passer();
    expect(requetes).toHaveLength(4);
    expect(await premier.passage()).toMatchObject(REUSSI);
    expect(await second.passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("le tour repris redemande de l'aide : le passage attend cette demande, puis se termine", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await s.moi.aider();
    script = () => AIDE;
    await passer();
    const attente = await passage();
    expect(attente).toMatchObject({ status: "waiting" });
    expect(attente?.waiting?.computerWaitId).not.toBe(id);
    script = () => ({ content: "Terminé." });
    await s.moi.aider();
    await passer();
    expect(await passage()).toMatchObject(REUSSI);
    expect((await conversation(s.own.id))?.lastMessage).toBe("Terminé.");
  }, 30_000);

  test("rendue avant que le passage soit écrit : la reprise l'attend", async () => {
    const s = await seed();
    const { waiting } = await arreterSur(s, AIDE, {
      initiator: { kind: "routine", id: "pas-encore-ecrite" },
    });
    await s.moi.aider();
    await passer();
    // Une tâche programmée a sa ligne : la conversation ne reprend pas à sa place.
    expect(requetes).toHaveLength(1);
    const passage = await passageQuiAttend(s, waiting);
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("la main se termine à peine : l'appel est à refaire, le tour ne s'arrête pas", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.aider();
    // Ce que répond l'ordinateur tant que l'enregistrement de la personne se termine.
    const poste = posteDe(s.botId);
    const admettre = poste.control.admitBotAction;
    poste.control.admitBotAction = () => {
      poste.control.admitBotAction = admettre;
      throw new ControlError("L'enregistrement se termine.");
    };
    script = () =>
      requetes.length === 1
        ? appeler("computer_list_files")
        : { content: "Fait." };
    expect((await ecrire(s, "Liste mes fichiers.")).replyText).toBe("Fait.");
    expect(recit(requetes[1])).toContain("se termine");
  }, 30_000);
});

describe("un secret", () => {
  test("donné : le passage se termine, et la valeur n'est nulle part que dans la page", async () => {
    const VALEUR = `valeur-${randomUUID()}`;
    const libelle = `le code ${randomUUID()}`;
    const journaux = (["log", "info", "warn", "error", "debug"] as const).map(
      (niveau) => spyOn(console, niveau),
    );
    const { s, id, passage } = await tacheArreteeSur(
      appeler("computer_request_secret", {
        label: libelle,
        ref: "e12",
        snapshotId: 1,
      }),
    );
    await s.moi.donner(VALEUR);
    // La file, l'attente et le registre, avant et après la reprise.
    await serveur("a").voir();
    const enAttente = await tablesOuParait(VALEUR);
    await passer();
    expect(requetes).toHaveLength(2);
    const lu = recit(requetes[1]);
    expect(lu).toContain("straight into the field");
    expect(lu).toContain("must never ask for it another way");
    expect(await passage()).toMatchObject(REUSSI);

    expect(posteDe(s.botId).champs.get("e12")).toBe(VALEUR);
    expect(enAttente).toEqual([]);
    expect(await tablesOuParait(VALEUR)).toEqual([]);
    // La même recherche trouve le libellé : elle sait lire ces tables.
    expect(await tablesOuParait(libelle)).toContain("audit_events");
    const journal = JSON.stringify(journaux.map(({ mock }) => mock.calls));
    for (const espion of journaux) espion.mockRestore();
    expect(journal).not.toContain(VALEUR);
    expect(JSON.stringify(requetes)).not.toContain(VALEUR);
    expect((await file(HELP_RESUME_KIND, id))?.payload).toEqual({
      ownerUserId: s.owner.id,
      botId: s.botId,
      requestId: expect.any(String),
      demande: "secret",
      threadId: s.own.threadId,
      toolCallId: expect.any(String),
      fin: "rendue",
    });
  }, 60_000);

  test("la personne prend la main au lieu de remplir le champ : le tour reprend quand elle la rend", async () => {
    const { s, passage } = await tacheArreteeSur(DEMANDE_DE_SECRET);
    await s.moi.demander();
    await s.moi.prendre();
    await passer();
    expect(await passage()).toMatchObject({ status: "waiting" });
    expect(requetes).toHaveLength(1);
    await s.moi.rendre();
    await passer();
    expect(recit(requetes[1])).toContain("instead of filling the field");
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);
});

describe("la demande se termine sans que le travail continue", () => {
  const echoir = ({ botId }: Tour) => {
    posteDe(botId).decalage = HELP_REQUEST_TTL_MS + 1_000;
  };
  const eteindre = ({ botId }: Tour) => {
    posteDe(botId).etat = "absent";
  };
  test.each([
    {
      cause: "l'aide est annulée",
      pas: AIDE,
      finir: (s: Tour) => s.moi.annuler(),
      status: "skipped",
      texte: SANS_REPRISE.aide.annulee,
    },
    {
      cause: "personne n'aide",
      pas: AIDE,
      finir: echoir,
      status: "failed",
      texte: SANS_REPRISE.aide.expiree,
    },
    {
      cause: "l'ordinateur redémarre pendant la demande d'aide",
      pas: AIDE,
      finir: ({ botId }: Tour) => redemarrer(botId),
      status: "failed",
      texte: SANS_REPRISE.aide.interrompue,
    },
    {
      cause: "l'ordinateur redémarre pendant que la personne a la main",
      pas: AIDE,
      finir: async (s: Tour) => {
        await s.moi.prendre();
        redemarrer(s.botId);
      },
      status: "failed",
      texte: SANS_REPRISE.aide.mainPerdue,
    },
    {
      cause: "l'ordinateur est arrêté",
      pas: AIDE,
      finir: eteindre,
      status: "failed",
      texte: SANS_REPRISE.aide.interrompue,
    },
    {
      cause: "l'ordinateur est remis à zéro",
      pas: AIDE,
      finir: ({ botId }: Tour) => postes.set(botId, allumer()),
      status: "failed",
      texte: SANS_REPRISE.aide.interrompue,
    },
    {
      cause: "personne ne remplit le champ",
      pas: DEMANDE_DE_SECRET,
      finir: echoir,
      status: "failed",
      texte: SANS_REPRISE.secret.expiree,
    },
    {
      cause: "l'ordinateur redémarre pendant la demande de secret",
      pas: DEMANDE_DE_SECRET,
      finir: ({ botId }: Tour) => redemarrer(botId),
      status: "failed",
      texte: SANS_REPRISE.secret.interrompue,
    },
    {
      cause: "le champ n'est plus dans la page",
      pas: DEMANDE_DE_SECRET,
      finir: ({ botId }: Tour) =>
        posteDe(botId).control.secretFailed("field-gone"),
      status: "failed",
      texte: SANS_REPRISE.secret.champDisparu,
    },
    {
      cause: "le champ ne prend pas la valeur (#1872)",
      pas: DEMANDE_DE_SECRET,
      finir: ({ botId }: Tour) =>
        posteDe(botId).control.secretFailed("field-refused"),
      status: "failed",
      texte: SANS_REPRISE.secret.champRefuse,
    },
    {
      cause: "le navigateur ne confirme pas la saisie (#1872)",
      pas: DEMANDE_DE_SECRET,
      finir: ({ botId }: Tour) =>
        posteDe(botId).control.secretFailed("unknown"),
      status: "failed",
      texte: SANS_REPRISE.secret.saisieNonConfirmee,
    },
    {
      cause: "un autre secret est demandé à la place",
      pas: DEMANDE_DE_SECRET,
      finir: ({ botId }: Tour) =>
        posteDe(botId).control.requestSecret({ ref: "e30" }),
      status: "failed",
      texte: SANS_REPRISE.secret.interrompue,
    },
  ])(
    "$cause : aucun tour, le passage est clos, et la personne sait pourquoi",
    async ({ pas, finir, status, texte }) => {
      const { s, passage } = await tacheArreteeSur(pas);
      await finir(s);
      await passer();
      await passer();
      expect(requetes).toHaveLength(1);
      expect(await passage()).toMatchObject({
        status: status as "failed",
        waiting: null,
        error: texte,
      });
      expect(await dits(s)).toEqual([texte]);
      expect(avis).toEqual([texte]);
    },
    30_000,
  );

  test("l'avis manque une écriture : il est redit, puis le passage est clos", async () => {
    const { s, passage } = await tacheArreteeSur(AIDE);
    await s.moi.annuler();
    let essais = 0;
    await serveur("avis", {
      notify: async (_scope, { text }) => {
        essais += 1;
        if (essais === 1) throw new Error("la base coupe");
        avis.push(text);
      },
    }).passer();
    expect(essais).toBe(2);
    expect(avis).toEqual([SANS_REPRISE.aide.annulee]);
    expect(await dits(s)).toEqual([SANS_REPRISE.aide.annulee]);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
  }, 30_000);

  test("un ordinateur arrêté n'est pas réveillé, un ordinateur muet est attendu un jour au plus", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    posteDe(s.botId).etat = "unreachable";
    reveils.clear();
    await passer();
    expect(await passage()).toMatchObject({ status: "waiting" });
    expect(await file(HELP_WATCH_KIND, id)).toMatchObject({
      attempts: 0,
      finishedAt: null,
      claimedBy: null,
    });
    const ilYAUnJour = Date.now() - INJOIGNABLE_MAX_MS - 1_000;
    // La demande est vieille d'un jour (une main tenue longtemps) : une lecture manquée ne la perd pas.
    await noter(id, { depuis: ilYAUnJour, injoignableDepuis: null });
    await passer();
    expect(await passage()).toMatchObject({ status: "waiting" });
    // Une lecture réussie efface les lectures manquées d'avant.
    await noter(id, { injoignableDepuis: ilYAUnJour });
    posteDe(s.botId).etat = "ready";
    await passer();
    expect((await file(HELP_WATCH_KIND, id))?.payload).toMatchObject({
      injoignableDepuis: null,
    });
    reveils.clear();
    posteDe(s.botId).etat = "unreachable";
    await noter(id, { injoignableDepuis: ilYAUnJour });
    await passer();
    expect(reveils.get(s.botId)).toBeUndefined();
    expect(await passage()).toMatchObject({
      status: "failed",
      error: SANS_REPRISE.aide.interrompue,
    });
  }, 30_000);
});

describe("la réponse d'une autre personne", () => {
  test.each([
    {
      geste: "rend la main",
      pas: AIDE,
      repondre: (autre: ReturnType<typeof gestes>) => autre.aider(),
      texte: SANS_REPRISE.aide.autre,
    },
    {
      geste: "donne le secret",
      pas: DEMANDE_DE_SECRET,
      repondre: (autre: ReturnType<typeof gestes>) => autre.donner("1234"),
      texte: SANS_REPRISE.secret.autre,
    },
  ])(
    "une autre personne $geste : aucun tour au nom de celle de la tâche",
    async ({ pas, repondre, texte }) => {
      const s = await seed();
      partages.add(s.botId);
      const { passage } = await tacheArreteeSur(pas, s);
      const autre = await seed();
      await repondre(gestes(autre.owner.id, s.botId));
      await passer();
      expect(requetes).toHaveLength(1);
      expect(await passage()).toMatchObject({
        status: "skipped",
        waiting: null,
        error: texte,
      });
      expect(await dits(s)).toEqual([texte]);
    },
    30_000,
  );

  test("sur le même ordinateur, la personne de la tâche rend la main, ou donne le secret : le tour reprend", async () => {
    const s = await seed();
    partages.add(s.botId);
    const aide = await tacheArreteeSur(AIDE, s);
    const autre = await seed();
    await gestes(autre.owner.id, s.botId).prendre();
    await s.moi.rendre();
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await aide.passage()).toMatchObject(REUSSI);
    const secret = await tacheArreteeSur(DEMANDE_DE_SECRET, s);
    await s.moi.donner("1234");
    await passer();
    expect(requetes).toHaveLength(4);
    expect(await secret.passage()).toMatchObject(REUSSI);
  }, 30_000);

  test.each([
    { partage: false, passe: REUSSI, tours: 2 },
    {
      partage: true,
      passe: { status: "skipped", error: SANS_REPRISE.aide.autre },
      tours: 1,
    },
  ])(
    "un ordinateur qui ne dit pas qui a répondu (partagé : $partage)",
    async ({ partage, passe, tours }) => {
      const s = await seed();
      if (partage) partages.add(s.botId);
      posteDe(s.botId).ancien = true;
      const { passage } = await tacheArreteeSur(AIDE, s);
      await s.moi.aider();
      await passer();
      expect(requetes).toHaveLength(tours);
      expect(await passage()).toMatchObject(passe as typeof REUSSI);
    },
    30_000,
  );
});

describe("les redémarrages, les départs et les échecs", () => {
  test("le serveur s'arrête pendant la veille : un autre la refait, et le tour reprend", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await s.moi.aider();
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
      })
      .where(eq(workItems.key, id));
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("le serveur s'arrête pendant le tour repris : jamais refait, et la personne l'apprend une fois", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await s.moi.aider();
    await serveur("a").voir();
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
      })
      .where(and(eq(workItems.kind, HELP_RESUME_KIND), eq(workItems.key, id)));
    await passer();
    await passer();
    expect(requetes).toHaveLength(1);
    expect(await passage()).toMatchObject({ status: "failed", waiting: null });
    expect(avis).toEqual([AIDE_REPRISE_COUPEE]);
  }, 30_000);

  test("la reprise ne se met pas en file : la veille reste due", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await s.moi.aider();
    const regarder = createHelpWatchTick({
      queue,
      owner: `aide-${suite}-coupe`,
      database: {
        transaction: (travail: (t: unknown) => Promise<unknown>) =>
          database.transaction(async (transaction) => {
            await travail(transaction);
            throw new Error("la base coupe avant la fin");
          }),
      } as unknown as typeof database,
      gateway: passerelle,
    });
    await regarder();
    expect((await file(HELP_WATCH_KIND, id))?.finishedAt).toBeNull();
    expect(await file(HELP_RESUME_KIND, id)).toBeUndefined();
    await database
      .update(workItems)
      .set({ leaseUntil: new Date(0) })
      .where(eq(workItems.key, id));
    await passer();
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("une personne écartée : aucun tour en son nom, rien n'est dit", async () => {
    const { s, passage } = await tacheArreteeSur(AIDE);
    await s.moi.aider();
    await serveur("ecartee", { ecart: async () => "person_removed" }).passer();
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([]);
    expect(await dits(s)).toEqual([]);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
  }, 30_000);

  test("écartée pendant qu'une clôture était coupée : rien ne lui est dit", async () => {
    const { s, id, passage } = await tacheArreteeSur(AIDE);
    await s.moi.annuler();
    await serveur("a").voir();
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
      })
      .where(and(eq(workItems.kind, HELP_RESUME_KIND), eq(workItems.key, id)));
    await serveur("ecartee", { ecart: async () => "person_removed" }).passer();
    expect(avis).toEqual([]);
    expect(await dits(s)).toEqual([]);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
  }, 30_000);

  test("la conversation est supprimée : aucun tour, et rien n'attend plus", async () => {
    const { s, passage } = await tacheArreteeSur(AIDE);
    await channelStore.softDelete(s.owner, s.own.id);
    await s.moi.aider();
    await passer();
    expect(requetes).toHaveLength(1);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
    expect(avis).toEqual([]);
  }, 30_000);

  test.each([
    {
      cause: "échoue",
      erreur: new Error("le modèle ne répond pas"),
      status: "failed",
      phrases: [AIDE_NON_REPRISE],
      arrets: [],
    },
    {
      cause: "atteint son délai",
      erreur: new TurnStoppedError("délai", "deadline"),
      status: "failed",
      phrases: [AIDE_REPRISE_AU_DELAI],
      arrets: ["computer_help_resume"],
    },
  ])(
    "le tour repris $cause : jamais refait, et la personne l'apprend",
    async ({ erreur, status, phrases, arrets }) => {
      const { s, passage } = await tacheArreteeSur(AIDE);
      await s.moi.aider();
      let tours = 0;
      await serveur("arret", {
        runTurn: (async () => {
          tours += 1;
          throw erreur;
        }) as unknown as LanceurDesReprises,
      }).passer();
      await passer();
      expect(tours).toBe(1);
      expect(await passage()).toMatchObject({
        status: status as "failed",
        waiting: null,
      });
      expect(avis).toEqual([...phrases]);
      const lignes = await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.actorUserId, s.owner.id),
            eq(auditEvents.eventType, "agent.turn_stopped"),
          ),
        );
      expect(lignes.map(({ payload }) => String(payload.work))).toEqual([
        ...arrets,
      ]);
    },
    30_000,
  );

  test("une tâche attend tant que la personne n'a pas répondu, et travaille dès qu'elle l'a fait", async () => {
    const s = await seed();
    await arreterSur(s, AIDE);
    const auTravail = async () =>
      (
        await readTaskStates(
          database,
          s.owner.id,
          [
            {
              id: "tache",
              channelId: s.own.id,
              resolvedAt: null,
              createdAt: new Date(0),
            } as Parameters<typeof readTaskStates>[2][number],
          ],
          new Date(),
        )
      ).get("tache")?.working;
    await serveur("a").voir();
    expect(await auTravail()).toBe(false);
    await s.moi.aider();
    await serveur("a").voir();
    expect(await auTravail()).toBe(true);
    await passer();
    expect(await auTravail()).toBe(false);
    await tacheArreteeSur(AIDE, s);
    await serveur("a").voir();
    expect(await auTravail()).toBe(false);
    await s.moi.aider();
    await serveur("a").voir();
    expect(await auTravail()).toBe(true);
    await passer();
    expect(await auTravail()).toBe(false);
  }, 30_000);

  test("ni la file ni l'attente ne gardent l'adresse de la page, et la file se vide après sept jours", async () => {
    const { s, id, waiting } = await tacheArreteeSur(AIDE);
    expect(posteDe(s.botId).control.pageToRestore()).toContain(JETON);
    expect(JSON.stringify(waiting)).not.toContain(JETON);
    await s.moi.aider();
    await passer();
    const lignes = () =>
      Promise.all([file(HELP_WATCH_KIND, id), file(HELP_RESUME_KIND, id)]);
    expect(JSON.stringify(await lignes())).not.toContain("vérification");
    await purgeSettledHelp(queue);
    expect((await lignes()).filter(Boolean)).toHaveLength(2);
    await database
      .update(workItems)
      .set({ finishedAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(workItems.key, id));
    await purgeSettledHelp(queue);
    expect((await lignes()).filter(Boolean)).toHaveLength(0);
  }, 30_000);
});

describe("une tâche confiée, ou une conversation à deux (#1871)", () => {
  const lieu = (s: Tour) => ({
    ownerUserId: s.owner.id,
    channelId: s.own.id,
    agentId: s.botId,
    threadId: s.own.threadId,
  });
  const texte = "Fais ma démarche.";
  /** Les vrais lanceurs du serveur, sans onglet ouvert. */
  const LANCEURS: Record<string, (s: Tour) => Promise<unknown>> = {
    "une tâche confiée": (s) =>
      createTaskTurn({ channels: channelStore, actorFor, runTurn, auditStore })(
        lieu(s),
        {
          runId: randomUUID(),
          askId: randomUUID(),
          text: texte,
          signal: new AbortController().signal,
          final: true,
        },
      ),
    "un message de la file d'attente": (s) =>
      queueTurn({
        channels: channelStore,
        forgetTurn: async () => {},
        actorFor,
        runner: runTurn as LanceurDesReprises,
      })({
        ...lieu(s),
        messageId: randomUUID(),
        reserve: async () => {},
        checkAccess: async () => {},
        remainingMs: async () => 60 * 60_000,
        text: texte,
        content: texte,
      }),
    "un message de Slack": (s) =>
      deliveryTurn({
        authoriseScope: async () => true,
        actorFor,
        channels: channelStore,
        forgetTurn: async () => {},
        runner: runTurn,
      })({
        ...lieu(s),
        runId: randomUUID(),
        text: texte,
        signal: new AbortController().signal,
        source: "slack",
      }),
    "un rappel": (s) =>
      ecrire(s, texte, undefined, followUpInitiator(randomUUID())),
  };
  /** Ce tour s'arrête sur `pas`, et sa demande est en veille. */
  async function lancer(s: Tour, lanceur: string, pas: Pas = AIDE) {
    const normal = script;
    script = () => pas;
    await LANCEURS[lanceur]?.(s).catch((error: unknown) => {
      if (!(error instanceof HeadlessToolSuspension)) throw error;
    });
    script = normal;
    return (await derniereVeille(s)).key;
  }

  test.each(Object.keys(LANCEURS))(
    "%s, la main rendue : il reprend une seule fois, sans onglet, et sa réponse arrive",
    async (lanceur) => {
      const s = await seed();
      const id = await lancer(s, lanceur);
      await passer();
      expect(requetes).toHaveLength(1);
      // L'application ne le relance pas en plus.
      expect(await s.moi.proposeLaReprise()).toBe(false);
      await s.moi.aider();
      await Promise.all([serveur("b").passer(), serveur("c").passer()]);
      await passer();
      expect(requetes).toHaveLength(2);
      expect(recit(requetes[1])).toContain("did what you asked");
      expect(await dits(s)).toEqual(["Réponse 2"]);
      expect((await conversation(s.own.id))?.lastMessage).toBe("Réponse 2");
      // Aussi là où la personne a écrit, comme après une validation.
      expect(avis).toEqual(["Réponse 2"]);
      expect(await s.moi.proposeLaReprise()).toBe(false);
      expect((await file(HELP_RESUME_KIND, id))?.lastError).toBeNull();
    },
    30_000,
  );

  test("le tour repris redemande de l'aide : il reprend encore, une fois par main rendue", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée");
    const normal = script;
    script = () => AIDE;
    await s.moi.aider();
    await passer();
    script = normal;
    expect(requetes).toHaveLength(2);
    expect(avis).toEqual([]);
    await s.moi.aider();
    await passer();
    await passer();
    expect(requetes).toHaveLength(3);
    expect(await dits(s)).toEqual(["Réponse 3"]);
  }, 30_000);

  test("un champ rempli : il reprend, et la valeur n'est nulle part que dans la page", async () => {
    const VALEUR = `valeur-${randomUUID()}`;
    const s = await seed();
    const id = await lancer(s, "une tâche confiée", DEMANDE_DE_SECRET);
    await s.moi.donner(VALEUR);
    await serveur("a").voir();
    expect(await tablesOuParait(VALEUR)).toEqual([]);
    await passer();
    expect(recit(requetes[1])).toContain("straight into the field");
    expect(posteDe(s.botId).champs.get("e12")).toBe(VALEUR);
    expect(await tablesOuParait(VALEUR)).toEqual([]);
    expect(JSON.stringify(requetes)).not.toContain(VALEUR);
    // La file n'en porte que des identifiants, pas la conversation.
    expect((await file(HELP_RESUME_KIND, id))?.payload).toEqual({
      ownerUserId: s.owner.id,
      botId: s.botId,
      requestId: expect.any(String),
      demande: "secret",
      threadId: s.own.threadId,
      toolCallId: expect.any(String),
      runId: expect.any(String),
      fin: "rendue",
    });
  }, 60_000);

  test.each([
    {
      cause: "annulée",
      finir: (s: Tour) => s.moi.annuler(),
      phrase: SANS_REPRISE.aide.annulee,
    },
    {
      cause: "restée sans réponse",
      finir: async ({ botId }: Tour) => {
        posteDe(botId).decalage = HELP_REQUEST_TTL_MS + 1_000;
      },
      phrase: SANS_REPRISE.aide.expiree,
    },
    {
      cause: "réglée par une autre personne",
      finir: async ({ botId }: Tour) => {
        const autre = await seed();
        partages.add(botId);
        await gestes(autre.owner.id, botId).aider();
      },
      phrase: SANS_REPRISE.aide.autre,
    },
  ])(
    "la demande est $cause : aucun tour, et la conversation dit pourquoi, une fois",
    async ({ cause, finir, phrase }) => {
      const s = await seed();
      if (cause === "réglée par une autre personne") partages.add(s.botId);
      await lancer(s, "une tâche confiée");
      // Un message suivant s'arrête sur la même demande : la raison n'est dite qu'une fois.
      await lancer(s, "un message de Slack", appeler("computer_read"));
      await finir(s);
      await Promise.all([serveur("b").passer(), serveur("c").passer()]);
      await passer();
      expect(requetes).toHaveLength(2);
      expect(await dits(s)).toEqual([phrase]);
      expect(avis).toEqual([phrase]);
      expect((await conversation(s.own.id))?.lastMessage).toBe(phrase);
    },
    30_000,
  );

  test("personne ne remplit le champ : la raison est dite, même si une autre réponse s'est servie de l'ordinateur entre-temps", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée", DEMANDE_DE_SECRET);
    const normal = script;
    script = (request) =>
      requetes.length === 2 ? appeler("computer_list_files") : normal(request);
    await ecrire(s, "Où en es-tu ?");
    posteDe(s.botId).decalage = HELP_REQUEST_TTL_MS + 1_000;
    await passer();
    await passer();
    expect(requetes).toHaveLength(3);
    expect(await dits(s)).toEqual(["Réponse 3", SANS_REPRISE.secret.expiree]);
  }, 30_000);

  test("le champ est redemandé dans la même conversation : la première demande se tait, la seconde reprend", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée", DEMANDE_DE_SECRET);
    await lancer(s, "un message de Slack", DEMANDE_DE_SECRET);
    await passer();
    expect(await dits(s)).toEqual([]);
    expect(avis).toEqual([]);
    await s.moi.donner("1234");
    await passer();
    expect(requetes).toHaveLength(3);
    expect(await dits(s)).toEqual(["Réponse 3"]);
  }, 30_000);

  test("deux tours de la conversation arrêtés par la même main : un seul reprend, et la tâche programmée aussi", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.prendre();
    const liste = appeler("computer_list_files");
    const premier = await lancer(s, "une tâche confiée", liste);
    const { passage } = await tacheArreteeSur(liste, s);
    const second = await lancer(s, "un message de Slack", liste);
    await s.moi.rendre();
    await passer();
    await passer();
    expect(requetes).toHaveLength(5);
    expect(await passage()).toMatchObject(REUSSI);
    expect((await file(HELP_RESUME_KIND, premier))?.lastError).toContain(
      "already waiting for a later request",
    );
    expect((await file(HELP_RESUME_KIND, second))?.lastError).toBeNull();
  }, 30_000);

  test("deux actions demandées d'un coup, arrêtées par la même main : le tour reprend, une seule fois", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.prendre();
    const [liste] = appeler("computer_list_files").toolCalls ?? [];
    if (!liste) throw new Error("Aucun appel.");
    await lancer(s, "une tâche confiée", { toolCalls: [liste, liste] });
    await s.moi.rendre();
    await passer();
    await passer();
    expect(requetes).toHaveLength(2);
    expect(await dits(s)).toEqual(["Réponse 2"]);
  }, 30_000);

  test("deux conversations arrêtées par la même main reprennent toutes les deux", async () => {
    const s = await seed();
    const autre = { ...s, own: await channelStore.create(s.owner, [s.botId]) };
    await s.moi.demander();
    await s.moi.prendre();
    const liste = appeler("computer_list_files");
    await lancer(s, "une tâche confiée", liste);
    await lancer(autre, "une tâche confiée", liste);
    await s.moi.rendre();
    await passer();
    await passer();
    expect(requetes).toHaveLength(4);
    expect(await dits(s)).toHaveLength(1);
    expect(await dits(autre)).toHaveLength(1);
  }, 30_000);

  test("la main rendue, puis une autre demande dans la même conversation : le premier tour reprend quand même", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée");
    await s.moi.aider();
    const seconde = await lancer(s, "un message de Slack");
    await passer();
    expect(requetes).toHaveLength(3);
    expect(await dits(s)).toEqual(["Réponse 3"]);
    expect((await file(HELP_WATCH_KIND, seconde))?.finishedAt).toBeNull();
  }, 30_000);

  test("le tour arrêté ne se relit plus : aucun tour, et l'application propose de reprendre", async () => {
    const s = await seed();
    const id = await lancer(s, "une tâche confiée");
    await database
      .update(localThreadRuns)
      .set({
        events: sql`replace(${localThreadRuns.events}::text, ${id}, ${randomUUID()})::jsonb`,
      })
      .where(eq(localThreadRuns.threadId, s.own.threadId));
    await s.moi.aider();
    await serveur("a", {
      busyRetry: { firstMs: 0, maxMs: 0, tries: 0 },
    }).passer();
    expect(requetes).toHaveLength(1);
    expect(await s.moi.proposeLaReprise()).toBe(true);
  }, 30_000);

  test("le fil d'une autre personne ne fait pas une conversation à deux", async () => {
    const s = await seed();
    const autre = await seed();
    await withApprovalContext(
      {
        threadId: autre.own.threadId,
        runId: randomUUID(),
        toolCallId: randomUUID(),
        toolName: "computer_request_help",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
        initiator: PERSON_INITIATOR,
      },
      () =>
        veiller({
          ownerUserId: s.owner.id,
          botId: s.botId,
          requestId: randomUUID(),
          demande: "aide",
        }),
    );
    expect((await derniereVeille(s)).payload).not.toHaveProperty("runId");
  }, 30_000);

  test("une tâche programmée arrêtée ensuite par la même main ne prend pas la place du tour de la conversation", async () => {
    const s = await seed();
    await s.moi.demander();
    await s.moi.prendre();
    const liste = appeler("computer_list_files");
    await lancer(s, "une tâche confiée", liste);
    const { passage } = await tacheArreteeSur(liste, s);
    await s.moi.rendre();
    await passer();
    expect(requetes).toHaveLength(4);
    expect(await passage()).toMatchObject(REUSSI);
  }, 30_000);

  test("la conversation répond à autre chose : il reprend quand cette réponse est finie", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée");
    const finir = await occuper(s);
    await s.moi.aider();
    await passer();
    expect(requetes).toHaveLength(2);
    await finir();
    await passer();
    expect(requetes).toHaveLength(3);
    // Il lit ce qui s'est dit depuis.
    expect(recit(requetes[2])).toContain("Je réponds à autre chose.");
  }, 30_000);

  /** Le serveur s'arrête pendant ou juste après le tour repris : la ligne reste prise. */
  const couper = (id: string) =>
    database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        finishedAt: null,
        leaseUntil: new Date(0),
      })
      .where(and(eq(workItems.kind, HELP_RESUME_KIND), eq(workItems.key, id)));

  test("le serveur s'arrête pendant le tour repris : jamais refait, et la personne l'apprend une fois", async () => {
    const s = await seed();
    const id = await lancer(s, "une tâche confiée");
    await s.moi.aider();
    await serveur("a").voir();
    await couper(id);
    await passer();
    await passer();
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([AIDE_REPRISE_COUPEE]);
  }, 30_000);

  test("le serveur s'arrête juste après le tour repris : rien n'est refait, ni dit interrompu", async () => {
    const s = await seed();
    const id = await lancer(s, "une tâche confiée");
    await s.moi.aider();
    await passer();
    await runner.flush();
    avis.length = 0;
    await couper(id);
    await passer();
    expect(requetes).toHaveLength(2);
    expect(avis).toEqual([]);
    expect(await dits(s)).toEqual(["Réponse 2"]);
    expect((await file(HELP_RESUME_KIND, id))?.finishedAt).toBeInstanceOf(Date);
  }, 30_000);

  test("la conversation est supprimée : aucun tour, et rien n'est dit", async () => {
    const s = await seed();
    await lancer(s, "une tâche confiée");
    await channelStore.softDelete(s.owner, s.own.id);
    await s.moi.aider();
    await passer();
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([]);
  }, 30_000);
});

describe("un objectif", () => {
  async function objectifArreteSur(pas: Pas) {
    const s = await seed();
    const { id, waiting, message } = await arreterSur(s, pas);
    const objectifs = createResponsibilityStore(database, {
      resolveTarget: async () => ({ threadId: s.own.threadId }),
      ecart: async () => null,
    });
    const objectif = await objectifs.create(s.owner.id, {
      agentId: s.botId,
      channelId: s.own.id,
      title: "Suivre la démarche",
      instruction: "Suis la démarche.",
      successCriteria: "Elle est à jour.",
      subscriptions: [{ source: "github", eventType: "issues.opened" }],
    });
    const {
      runIds: [runId],
    } = await objectifs.ingestEvent({
      ownerUserId: s.owner.id,
      source: "manual",
      externalId: randomUUID(),
      type: "requested",
      responsibilityId: objectif.id,
      payload: {},
    });
    if (!runId) throw new Error("L'objectif n'a pas de run.");
    objectifsLances.push(runId);
    await objectifs.beginRun(runId);
    await objectifs.settleRun(runId, {
      status: "waiting",
      waiting: waiting as HeadlessWaiting,
      error: message,
    });
    return {
      s,
      id,
      passer: serveur("objectif", { responsibilityStore: objectifs }).passer,
      run: async () =>
        (
          await database
            .select()
            .from(responsibilityRuns)
            .where(eq(responsibilityRuns.id, runId))
        )[0],
    };
  }

  test("la main rendue : son run est remis en file avec le résultat, sans tour ici", async () => {
    const { s, id, passer, run } = await objectifArreteSur(AIDE);
    await s.moi.aider();
    await passer();
    expect(await run()).toMatchObject({
      status: "queued",
      continuation: {
        waiting: { computerWaitId: id },
        response: expect.stringContaining("did what you asked"),
      },
    });
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([]);
    expect((await file(HELP_RESUME_KIND, id))?.finishedAt).toBeInstanceOf(Date);
  }, 30_000);

  test("personne n'aide : son run est clos avec la raison", async () => {
    const { s, passer, run } = await objectifArreteSur(AIDE);
    posteDe(s.botId).decalage = HELP_REQUEST_TTL_MS + 1_000;
    await passer();
    expect(await run()).toMatchObject({
      status: "failed",
      waiting: null,
      error: SANS_REPRISE.aide.expiree,
    });
    expect(avis).toEqual([SANS_REPRISE.aide.expiree]);
  }, 30_000);
});

describe("un groupe", () => {
  /** Un groupe de deux personnes, dont un collègue IA attend de l'aide. */
  async function groupeQuiAttend() {
    const s = await seed();
    const autre = await seed();
    const { id: channelId } = await channelStore.create(s.owner, [
      s.botId,
      await collegueDe(s.owner),
    ]);
    const normal = script;
    script = () => AIDE;
    const groupe = conversationsDeGroupe();
    await groupe.send(s.owner.id, channelId, {
      id: randomUUID(),
      text: "Fais la démarche.",
      agentId: s.botId,
    });
    while (await groupe.sweep());
    script = normal;
    const ligne = async () => {
      const lues = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.channelId, channelId));
      const lue = lues.find(({ agentId }) => agentId);
      if (!lue) throw new Error("Le collègue IA n'a pas de ligne.");
      return lue;
    };
    const [fil] = await database
      .select()
      .from(groupBotThreads)
      .where(eq(groupBotThreads.channelId, channelId));
    expect(fil).toBeDefined();
    expect(await ligne()).toMatchObject({
      status: "waiting",
      details: { kind: "computer_handoff" },
    });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: autre.owner.id });
    return { s, channelId, ligne };
  }

  test("la ligne qui attendait porte la réponse", async () => {
    const { s, channelId, ligne } = await groupeQuiAttend();
    // Sa ligne l'attend, pas une conversation à deux.
    expect((await derniereVeille(s)).payload).not.toHaveProperty("runId");
    await s.moi.aider();
    await passer();
    expect(await ligne()).toMatchObject({
      status: "completed",
      text: "Réponse 2",
    });
    expect((await conversation(channelId))?.lastMessage).toBe("Réponse 2");
    // Elle appartient au groupe : rien ne part dans la messagerie de la personne.
    expect(avis).toEqual([]);
  }, 30_000);

  test("à plusieurs, la réponse attend l'accord de partage", async () => {
    const { s, channelId, ligne } = await groupeQuiAttend();
    const PRIVE = "Le remboursement de Claire est de 412 euros.";
    script = () => ({ content: PRIVE });
    await s.moi.aider();
    await serveur("partage", {
      groupConversations: conversationsDeGroupe({
        privateShare: createPrivateShareCheck({ approvals: validations }),
      }),
    }).passer();
    const retenue = await ligne();
    expect(retenue).toMatchObject({ status: "waiting", text: "" });
    expect((await conversation(channelId))?.lastMessage).not.toBe(PRIVE);
    // Ce qu'elle attend maintenant est l'accord de la personne.
    const accord = await validations.get(
      s.owner.id,
      String(retenue.details.approvalId),
    );
    expect(accord?.status).toBe("pending");
  }, 30_000);

  test("personne n'aide : la ligne est close avec la phrase, sans tour", async () => {
    const { s, ligne } = await groupeQuiAttend();
    posteDe(s.botId).decalage = HELP_REQUEST_TTL_MS + 1_000;
    await passer();
    expect(requetes).toHaveLength(1);
    expect(await ligne()).toMatchObject({
      status: "failed",
      text: SANS_REPRISE.aide.expiree,
    });
  }, 30_000);
});

describe("ce que le serveur branche", () => {
  const lire = (chemin: string) =>
    readFileSync(join(import.meta.dir, "../src", chemin), "utf8").replace(
      /\s+/g,
      " ",
    );
  const source = lire("index.ts");

  test("tout outil d'ordinateur sans écran met sa demande en veille", () => {
    const outils = source.split("createHeadlessComputerTools({").slice(1);
    expect(outils).toHaveLength(4);
    for (const bloc of outils)
      expect(bloc.slice(0, 300)).toContain("veiller: veillerSurLAide,");
    expect(source).toContain("signInService, veiller: veillerSurLAide,");
    expect(source).toContain(
      "repriseParLeServeur: createRepriseParLeServeur(database),",
    );
    expect(lire("app.ts")).toContain("coworker?.repriseParLeServeur, ), );");
    expect(lire("responsibilities/wiring.ts")).toContain(
      "...(deps.veiller ? { veiller: deps.veiller } : {}),",
    );
  });

  test("la veille et la reprise tournent, et s'arrêtent avec le serveur", () => {
    expect(source).toContain("const helpWatchSweep = computerGateway ?");
    expect(source).toContain(
      "const helpResumeSweep = repeatApprovalResumes( createHelpResumeTick({ ...reprises,",
    );
    expect(source).toContain("runTurn: approvalContinuationRunner,");
    expect(source).toContain("helpResumeSweep.stop();");
    expect(source).toContain("helpWatchSweep?.stop();");
    expect(source).toContain("purgeSettledHelp(approvalQueue)");
  });
});
