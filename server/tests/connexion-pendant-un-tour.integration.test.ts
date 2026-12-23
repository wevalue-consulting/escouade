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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import {
  HeadlessToolSuspension,
  type HeadlessWaiting,
} from "@openbot/toolkit/headless-tools";
import type { ComponentCatalog } from "@openbot/toolkit/ports";
import { createTurnRunner, TurnStoppedError } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import type { LanceurDesReprises } from "../src/approvals/person-response-sweep";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { currentApprovalContext } from "../src/approvals/types";
import {
  type AuditInitiator,
  createAuditStore,
  PERSON_INITIATOR,
} from "../src/audit";
import { activiteDuGroupe } from "../src/channels/apercu";
import {
  createGroupConversations,
  createGroupStore,
} from "../src/channels/group";
import { createOuvertureHorsDuGroupe } from "../src/channels/hors-du-groupe";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { personSeat } from "../src/computer/computer-key";
import type { ComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { RegisteredAgent } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channelMemberships,
  channels,
  responsibilities,
  responsibilityRuns,
  routineRuns,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import { groupBotThreads, groupMessages } from "../src/db/schema/group";
import { signInRequests } from "../src/db/schema/passwords";
import { localThreads } from "../src/db/schema/threads";
import {
  mettreEnFileLaReprise,
  SIGN_IN_RESUME_KIND,
} from "../src/passwords/resume-queue";
import {
  createSignInResumeTick,
  NON_REPRISE,
  purgeSettledSignInResumes,
  REPRISE_AU_DELAI,
  REPRISE_COUPEE,
} from "../src/passwords/resume-sweep";
import { createSignInService } from "../src/passwords/service";
import { createPasswordStore } from "../src/passwords/store";
import { REFUSAL_MARKER, vendorAnswer } from "../src/plugins/tools";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { createResponsibilityStore } from "../src/responsibilities/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createServerResponsibilityEngine } from "../src/responsibilities/wiring";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore, MAX_RUN_ERROR } from "../src/routines/store";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { readTaskStates } from "../src/tasks/state";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#1856) : UNE CONNEXION FAITE PENDANT UN AUTRE TOUR.
 *
 * Un tour sans écran s'arrête sur une connexion à un site. La personne se connecte pendant que le
 * collègue IA répond à un autre message : le tour repris était refusé par le verrou de la
 * conversation, noté au journal, et rien ne le retentait.
 *
 * Le banc prend les vraies pièces : le magasin et le service des connexions sur Postgres, l'outil
 * `computer_request_sign_in`, le runner durable et la boucle d'outils du collègue IA. Seuls le modèle
 * et l'ordinateur sont programmés.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const MOT_DE_PASSE = `secret-${randomUUID()}`;
const NOM = `alice-${randomUUID()}`;
const SITE = "https://impots.example.com";
const AUTRE_SITE = "https://urssaf.example.com";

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
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

const ouvrir = createOuvertureHorsDuGroupe(channelStore, actorFor);

const ACTION = "essai/agir";
const QUOI = z.object({ quoi: z.string() });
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
const roster = new Map<string, RegisteredAgent>();
const resolver = createActorAgentResolver({
  loadAgents: async () => [...roster.values()],
  model: { provider: "openai", defaultModel: "gpt-5.5" },
  resolveModelApiKey: async () => "test-key",
  selectionForActor: () => ({
    loadSkills: async () => [],
    choose: async () => null,
  }),
  // Une action que la personne valide d'abord (#1866).
  loadToolsForActor: (actorId) => async (botId) => [
    {
      name: "agir",
      ref: ACTION,
      description: "Fait une action que la personne valide d'abord.",
      parameters: QUOI,
      execute: (args: unknown) => agir({ actorId, botId, args }),
    },
  ],
});
const validations = createApprovalStore(database);
const approvalService = createApprovalService(validations);
/** Les actions faites, dans l'ordre. */
const faites: string[] = [];
async function agir(action: { actorId: string; botId: string; args: unknown }) {
  const { quoi } = QUOI.parse(action.args);
  await approvalService.gate({
    actorId: action.actorId,
    botId: action.botId,
    toolRef: ACTION,
    effect: "send",
    scope: "*",
    args: action.args,
    continuation: currentApprovalContext(),
  });
  faites.push(quoi);
  return "Fait.";
}
const ordinateur: Pick<
  ComputerGateway,
  "signIn" | "signInCode" | "requestHelp" | "seatFor"
> = {
  seatFor: async (botId, personId) => personSeat(personId, botId),
  signIn: async (_seat, { origin }) => ({
    submitted: true,
    passwordFieldVisible: false,
    codeRequested: false,
    url: `${origin}/accueil`,
  }),
  signInCode: async () => {
    throw new Error("Aucun code dans cet essai.");
  },
  requestHelp: async () => {
    throw new Error("Aucune prise en main dans cet essai.");
  },
};
const runner = await PostgresAgentRunner.create({ database });
const platform = createLocalThreadPlatform(runner);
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
      gateway: ordinateur as ComputerGateway,
      seat: personSeat(ownerUserId, agentId),
      actor: { id: ownerUserId, userId: ownerUserId, initiator },
      signIn: connexions,
    }).filter(
      ({ definition }) => definition.name === "computer_request_sign_in",
    ),
});

const conversationsDeGroupe = (
  options: Partial<Parameters<typeof createGroupConversations>[0]> = {},
) =>
  createGroupConversations({
    ecart: async () => null,
    store: createGroupStore(database, randomUUID),
    queue,
    owner: `connexion-${suite}`,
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

type Boucle = Parameters<typeof createSignInResumeTick>[0];
/** Ce qui est parti hors de l'écran (Slack, téléphone). */
const avis: string[] = [];
/** Un serveur : son service des connexions, et un passage de ses reprises. Deux noms, deux serveurs. */
function serveur(nom: string, autrement: Partial<Boucle> = {}) {
  const service = createSignInService({
    store: createPasswordStore(database),
    gateway: ordinateur,
    encryptionKey: KEY,
    onResolved: mettreEnFileLaReprise,
  });
  const passer = createSignInResumeTick({
    queue,
    owner: `connexion-${suite}-${nom}`,
    database,
    requests: createPasswordStore(database),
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
  return { service, passer };
}
const { service: connexions, passer } = serveur("a");
const toutReprendre = async (tick = passer) => {
  for (let i = 0; i < 6; i += 1) await tick();
};

/** Un passage de la boucle des validations. */
const jamais = async () => {
  throw new Error("Cet essai ne passe pas par là.");
};
function validationsReprises(
  autrement: Partial<Parameters<typeof createApprovalResumeTick>[0]> = {},
) {
  return createApprovalResumeTick({
    recordDeadlineLine: jamais,
    approvalQueue: queue,
    approvalOwner: `connexion-${suite}-validations`,
    approvalService,
    executeApprovedAction: agir,
    database,
    auditStore,
    responsibilityStore: {} as ResponsibilityStore,
    groupConversations: conversationsDeGroupe(),
    approvalContinuationRunner: runTurn as LanceurDesReprises,
    channelStore,
    actorFor,
    sourceForCoordinationRun: async () => null,
    notify: async () => {},
    ecart: async () => null,
    ...autrement,
  });
}

const people: string[] = [];
const objectifsLances: string[] = [];
const bots: string[] = [];
const avant: Record<string, string | undefined> = {};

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
/** Les tours encore retenus : un test qui échoue avant de les finir ne bloque pas les suivants. */
const retenus: Array<() => void> = [];
afterEach(() => {
  for (const liberer of retenus.splice(0)) liberer();
});
beforeEach(() => {
  requetes.length = 0;
  avis.length = 0;
  faites.length = 0;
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
  const id = `connexion-${suite}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Alice" });
  people.push(id);
  const owner = await actorFor(id);
  const botId = await collegueDe(owner);
  const own = await channelStore.direct(owner, botId);
  return { owner, botId, own };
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
    routineId: `connexion-${suite}`,
    agentId: s.botId,
    threadId,
    instruction: texte,
    userMessage: { id: randomUUID(), role: "user", content: texte },
    initiator,
  });
const seConnecterA = (site: string): Pas => ({
  toolCalls: [
    { name: "computer_request_sign_in", arguments: JSON.stringify({ site }) },
  ],
});
/** Un tour qui s'arrête sur une connexion. Sans `rejects`, qui dans Bun bloque le reste du test. */
async function demander(
  s: Tour,
  texte: string,
  site = SITE,
  fil?: string,
  initiator?: AuditInitiator,
) {
  const normal = script;
  script = () => seConnecterA(site);
  const arret = await ecrire(s, texte, fil, initiator).then(
    () => undefined,
    (error: unknown) => error,
  );
  script = normal;
  if (!(arret instanceof HeadlessToolSuspension)) throw arret;
  const id = String(arret.waiting.signInRequestId);
  return { id, waiting: arret.waiting, message: arret.message };
}
const seConnecter = (s: Tour, id: string, service = connexions) =>
  service.submit(
    s.owner.id,
    id,
    { id: s.owner.id, userId: s.owner.id },
    { username: NOM, password: MOT_DE_PASSE },
  );
/** Un tour qui tient la conversation jusqu'à `finir`. */
async function occuper(s: Tour, texte: string, fil?: string) {
  const normal = script;
  const parti = Promise.withResolvers<void>();
  const retenu = Promise.withResolvers<void>();
  retenus.push(retenu.resolve);
  script = async () => {
    script = normal;
    parti.resolve();
    await retenu.promise;
    return { content: "Je suis encore sur votre premier message." };
  };
  const tour = ecrire(s, texte, fil);
  await parti.promise;
  return async () => {
    retenu.resolve();
    await tour;
  };
}
const recit = (request: ChatCompletionRequest | undefined) =>
  JSON.stringify(request?.messages ?? []);
const conversation = async (id: string) =>
  (await database.select().from(channels).where(eq(channels.id, id)))[0];
const apercu = async (s: Tour) => (await conversation(s.own.id))?.lastMessage;
const file = async (id: string) =>
  (
    await database
      .select()
      .from(workItems)
      .where(
        and(eq(workItems.kind, SIGN_IN_RESUME_KIND), eq(workItems.key, id)),
      )
  )[0];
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
/** Une tâche programmée dont le passage attend cette connexion. */
async function routineQuiAttend(s: Tour, waiting: Record<string, unknown>) {
  const routineId = `connexion-${suite}-${randomUUID()}`;
  await database.insert(routines).values({
    id: routineId,
    ownerUserId: s.owner.id,
    agentId: s.botId,
    channelId: s.own.id,
    instruction: "Va voir ma déclaration chaque lundi.",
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

describe("une connexion faite pendant un autre tour", () => {
  test("le collègue IA reprend quand ce tour finit, une seule fois, et la personne n'attend pas", async () => {
    const s = await seed();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const { id } = await demander(s, "Va voir ma déclaration.");
    const finir = await occuper(s, "Où en es-tu ?");
    // La personne voit sa connexion faite alors que l'autre tour répond encore.
    expect(await seConnecter(s, id)).toMatchObject({ status: "signed_in" });
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    await finir();
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    const lu = recit(requetes[2]);
    expect(lu).toContain(`Signed in to ${SITE}`);
    expect(lu).toContain("Où en es-tu ?");
    expect(lu).toContain("encore sur votre premier message");
    expect(await apercu(s)).toBe("Réponse 3");
    await toutReprendre();
    expect(requetes).toHaveLength(3);
  }, 30_000);

  test("sans autre tour, la personne n'attend pas non plus la réponse du collègue IA", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    const retenu = Promise.withResolvers<void>();
    script = async () => {
      await retenu.promise;
      return { content: "Réponse" };
    };
    const vu = await Promise.race([
      seConnecter(s, id).then(({ status }) => status),
      Bun.sleep(3_000).then(() => "attend"),
    ]);
    retenu.resolve();
    expect(vu).toBe("signed_in");
    await toutReprendre();
    expect(await apercu(s)).toBe("Réponse");
  }, 30_000);

  test("le serveur redémarre entre la connexion et la reprise : un autre la fait, une seule fois", async () => {
    const s = await seed();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const { id } = await demander(s, "Va voir ma déclaration.");
    const finir = await occuper(s, "Où en es-tu ?");
    await seConnecter(s, id);
    await finir();
    // Le premier serveur n'a rien repris. Deux autres démarrent ensemble.
    const [b, c] = [serveur("b"), serveur("c")];
    await Promise.all([toutReprendre(b.passer), toutReprendre(c.passer)]);
    expect(requetes).toHaveLength(3);
    expect(recit(requetes[2])).toContain(`Signed in to ${SITE}`);
    await toutReprendre(b.passer);
    expect(requetes).toHaveLength(3);
    expect((await file(id))?.finishedAt).toBeInstanceOf(Date);
  }, 30_000);

  test("la connexion annulée pendant l'autre tour : le collègue IA reprend avec ce refus", async () => {
    const s = await seed();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const { id } = await demander(s, "Va voir ma déclaration.");
    const finir = await occuper(s, "Où en es-tu ?");
    await connexions.cancel(s.owner.id, id, {
      id: s.owner.id,
      userId: s.owner.id,
    });
    await toutReprendre();
    await finir();
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    expect(recit(requetes[2])).toContain("chose not to sign in");
  }, 30_000);

  test("la demande échue pendant l'autre tour : le collègue IA reprend et le lit", async () => {
    const s = await seed();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const { id } = await demander(s, "Va voir ma déclaration.");
    const finir = await occuper(s, "Où en es-tu ?");
    await database
      .update(signInRequests)
      .set({ expiresAt: new Date(0) })
      .where(eq(signInRequests.id, id));
    expect(await connexions.sweepExpired({ ownerUserId: s.owner.id })).toBe(1);
    await toutReprendre();
    await finir();
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    expect(recit(requetes[2])).toContain("before the request expired");
  }, 30_000);

  test("deux connexions pendant le même tour : chacune reprend une fois, la seconde lit la première", async () => {
    const s = await seed();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const premiere = await demander(s, "Va voir ma déclaration.");
    const seconde = await demander(s, "Et mes cotisations.", AUTRE_SITE);
    const finir = await occuper(s, "Où en es-tu ?");
    await seConnecter(s, premiere.id);
    await seConnecter(s, seconde.id);
    await toutReprendre();
    await finir();
    // Deux voies du même serveur, comme en service.
    await Promise.all([toutReprendre(), toutReprendre()]);
    await toutReprendre();
    expect(requetes).toHaveLength(5);
    const lus = [requetes[3], requetes[4]].map(recit);
    expect(lus.join()).toContain(`Signed in to ${SITE}`);
    expect(lus.join()).toContain(`Signed in to ${AUTRE_SITE}`);
    expect(lus[1]).toContain("Réponse 4");
    await toutReprendre();
    expect(requetes).toHaveLength(5);
  }, 30_000);

  test("une conversation toujours occupée : au bout des attentes, le collègue IA le dit", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    const finir = await occuper(s, "Où en es-tu ?");
    await seConnecter(s, id);
    const presse = serveur("presse", {
      busyRetry: { firstMs: 0, maxMs: 0, tries: 2 },
    });
    await toutReprendre(presse.passer);
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject({ status: "failed", waiting: null });
    expect(avis).toEqual([NON_REPRISE]);
    await finir();
    expect(await dits(s)).toContain(NON_REPRISE);
    await toutReprendre();
    expect(requetes).toHaveLength(2);
  }, 30_000);
});

describe("ce que la reprise d'une connexion ne fait pas", () => {
  test("la conversation est supprimée pendant l'attente : aucun tour, et rien n'attend plus", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    const finir = await occuper(s, "Où en es-tu ?");
    await seConnecter(s, id);
    await toutReprendre();
    await channelStore.softDelete(s.owner, s.own.id);
    await finir();
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
    expect(await file(id)).toMatchObject({
      finishedAt: expect.any(Date),
      lastError: expect.stringContaining("conversation is gone"),
    });
    expect(avis).toEqual([]);
  }, 30_000);

  test("un fil qu'aucune conversation ne porte reprend quand même, sans rien annoncer", async () => {
    const s = await seed();
    const fil = randomUUID();
    const { id } = await demander(s, "Va voir ma déclaration.", SITE, fil);
    script = () => ({ content: "Réponse" });
    await seConnecter(s, id);
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(await apercu(s)).toBeNull();
  }, 30_000);

  test("une reprise coupée par un redémarrage n'est jamais refaite, et la personne l'apprend une fois", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    await seConnecter(s, id);
    // Un serveur la prend, puis s'arrête.
    await queue.claim({
      kind: SIGN_IN_RESUME_KIND,
      owner: "serveur-arrete",
      leaseMs: 1,
      only: sql`"work_items"."key" = ${id}`,
    });
    await Bun.sleep(20);
    await toutReprendre();
    expect(requetes).toHaveLength(1);
    expect(await dits(s)).toContain(REPRISE_COUPEE);
    expect(avis).toEqual([REPRISE_COUPEE]);
    expect(await passage()).toMatchObject({ status: "failed", waiting: null });
  }, 30_000);

  test("coupée depuis plus de sept jours, elle n'est pas purgée : ce qui l'attendait est clos", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    await seConnecter(s, id);
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
        updatedAt: new Date(Date.now() - 8 * 86_400_000),
      })
      .where(eq(workItems.key, id));
    await purgeSettledSignInResumes(queue);
    await toutReprendre();
    expect(requetes).toHaveLength(1);
    expect(await passage()).toMatchObject({ status: "failed", waiting: null });
    expect(avis).toEqual([REPRISE_COUPEE]);
  }, 30_000);

  test("une personne écartée : aucun tour en son nom, rien n'est dit", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    await seConnecter(s, id);
    await toutReprendre(
      serveur("ecartee", { ecart: async () => "person_removed" }).passer,
    );
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([]);
    expect(await dits(s)).toEqual([]);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
  }, 30_000);

  test("la base manque une lecture avant le tour : la reprise attend, puis se fait", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    script = () => ({ content: "Réponse" });
    await seConnecter(s, id);
    await toutReprendre(
      serveur("panne", {
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      }).passer,
    );
    expect(await file(id)).toMatchObject({ attempts: 0, finishedAt: null });
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(eq(workItems.key, id));
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(await apercu(s)).toBe("Réponse");
  }, 30_000);

  test.each([
    {
      cause: "échoue",
      erreur: new Error("le modèle ne répond pas"),
      passe: { status: "failed", error: "le modèle ne répond pas" },
      phrases: [NON_REPRISE],
      arrets: 0,
    },
    {
      cause: "est arrêté par la personne",
      erreur: new TurnStoppedError("arrêté", "person"),
      passe: { status: "skipped" },
      phrases: [],
      arrets: 1,
    },
    {
      cause: "atteint son délai",
      erreur: new TurnStoppedError("délai", "deadline"),
      passe: { status: "failed" },
      phrases: [REPRISE_AU_DELAI],
      arrets: 1,
    },
  ])(
    "le tour repris $cause : jamais refait, et rien n'attend plus",
    async ({ erreur, passe, phrases, arrets }) => {
      const s = await seed();
      const { id, waiting } = await demander(s, "Va voir ma déclaration.");
      const passage = await routineQuiAttend(s, waiting);
      await seConnecter(s, id);
      let tours = 0;
      const { passer: tick } = serveur("arret", {
        runTurn: (async () => {
          tours += 1;
          throw erreur;
        }) as unknown as LanceurDesReprises,
      });
      await toutReprendre(tick);
      await toutReprendre();
      expect(tours).toBe(1);
      expect(requetes).toHaveLength(1);
      expect(await passage()).toMatchObject({ ...passe, waiting: null });
      expect(await dits(s)).toEqual([...phrases]);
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
      expect(lignes.map(({ payload }) => String(payload.work))).toEqual(
        Array.from({ length: arrets }, () => "sign_in_resume"),
      );
    },
    30_000,
  );

  test("le tour repris garde l'initiateur du tour qui attendait", async () => {
    const s = await seed();
    const routine: AuditInitiator = { kind: "routine", id: `r-${suite}` };
    const { id } = await demander(s, "Va voir.", SITE, undefined, routine);
    await seConnecter(s, id);
    const lances: unknown[] = [];
    await toutReprendre(
      serveur("initiateur", {
        runTurn: (async (tour: { initiator: unknown }) => {
          lances.push(tour.initiator);
          return { replyText: "Réponse" };
        }) as unknown as LanceurDesReprises,
      }).passer,
    );
    expect(lances).toEqual([routine]);
  }, 30_000);

  test("un accord de connexion n'est pas repris, ni une demande retirée, ni celle de l'écran", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    const moi = { id: s.owner.id, userId: s.owner.id };
    await connexions.withdraw(s.owner.id, id, moi, "Rendu.");
    const ecran = await connexions.request({
      ownerUserId: s.owner.id,
      botId: s.botId,
      site: SITE,
      actor: moi,
      threadId: s.own.threadId,
    });
    await seConnecter(s, ecran.id);
    expect(await file(id)).toBeUndefined();
    expect(await file(ecran.id)).toBeUndefined();
  }, 30_000);

  test("la reprise ne se met pas en file : la demande n'est pas close", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    const service = createSignInService({
      store: createPasswordStore(database),
      gateway: ordinateur,
      encryptionKey: KEY,
      onResolved: async () => {
        throw new Error("la file ne répond pas");
      },
    });
    const erreur = await seConnecter(s, id, service).then(
      () => undefined,
      (raison: unknown) => raison,
    );
    expect(String(erreur)).toContain("la file ne répond pas");
    const [demande] = await database
      .select()
      .from(signInRequests)
      .where(eq(signInRequests.id, id));
    expect(demande?.status).toBe("filling");
  }, 30_000);

  test("la clôture est défaite après la mise en file : la reprise l'est aussi", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    let enFile = 0;
    const service = createSignInService({
      store: createPasswordStore(database),
      gateway: ordinateur,
      encryptionKey: KEY,
      onResolved: async (request, transaction) => {
        await mettreEnFileLaReprise(request, transaction);
        enFile += 1;
        throw new Error("la base coupe avant la fin");
      },
    });
    await seConnecter(s, id, service).catch(() => undefined);
    expect(enFile).toBe(1);
    // Écrite à côté de la transaction, elle resterait : un tour partirait pour une demande ouverte.
    expect(await file(id)).toBeUndefined();
  }, 30_000);
});

describe("ce qui attendait la connexion", () => {
  test("une routine : le tour repris s'arrête sur une autre connexion, elle l'attend, puis réussit", async () => {
    const s = await seed();
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const passage = await routineQuiAttend(s, waiting);
    script = () => seConnecterA(AUTRE_SITE);
    await seConnecter(s, id);
    await toutReprendre();
    const attente = await passage();
    expect(attente).toMatchObject({
      status: "waiting",
      waiting: { kind: "computer_sign_in", site: AUTRE_SITE },
    });
    expect(await apercu(s)).toContain(AUTRE_SITE);
    script = () => ({ content: `Réponse ${requetes.length}` });
    await seConnecter(s, String(attente?.waiting?.signInRequestId));
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
      error: null,
    });
    expect(await apercu(s)).toBe("Réponse 3");
  }, 30_000);

  /** Un objectif dont le run attend une connexion. */
  async function objectifQuiAttend() {
    const s = await seed();
    const { id, waiting, message } = await demander(s, "Va voir.");
    const objectifs = createResponsibilityStore(database, {
      resolveTarget: async () => ({ threadId: s.own.threadId }),
      ecart: async () => null,
    });
    const objectif = await objectifs.create(s.owner.id, {
      agentId: s.botId,
      channelId: s.own.id,
      title: "Suivre la déclaration",
      instruction: "Va voir la déclaration.",
      successCriteria: "Elle est à jour.",
      subscriptions: [{ source: "github", eventType: "issues.opened" }],
    });
    const { runIds } = await objectifs.ingestEvent({
      ownerUserId: s.owner.id,
      source: "manual",
      externalId: randomUUID(),
      type: "requested",
      responsibilityId: objectif.id,
      payload: {},
    });
    const [runId] = runIds;
    if (!runId) throw new Error("L'objectif n'a pas de run.");
    objectifsLances.push(runId);
    await objectifs.beginRun(runId);
    await objectifs.settleRun(runId, {
      status: "waiting",
      waiting: waiting as HeadlessWaiting,
      error: message,
    });
    const run = async () =>
      (
        await database
          .select()
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId))
      )[0];
    return { s, id, objectif, objectifs, run };
  }

  test("un objectif : son run est remis en file avec le résultat, sans tour ici, même après une coupure", async () => {
    const { s, id, objectifs, run } = await objectifQuiAttend();
    await seConnecter(s, id);
    const { passer: tick } = serveur("objectif", {
      responsibilityStore: objectifs,
    });
    await tick();
    expect(await run()).toMatchObject({
      status: "queued",
      continuation: { response: expect.stringContaining(SITE) },
    });
    // Coupée après la remise en file du run : rien n'est refait, ni dit.
    await database
      .update(workItems)
      .set({
        finishedAt: null,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
      })
      .where(eq(workItems.key, id));
    await toutReprendre(tick);
    expect((await file(id))?.finishedAt).toBeInstanceOf(Date);
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([]);
    expect(await dits(s)).toEqual([]);
  }, 30_000);

  test("un objectif en pause : son run n'attend plus une connexion déjà faite, et la personne l'apprend", async () => {
    const { s, id, objectif, objectifs, run } = await objectifQuiAttend();
    await database
      .update(responsibilities)
      .set({ status: "paused" })
      .where(eq(responsibilities.id, objectif.id));
    await seConnecter(s, id);
    await toutReprendre(
      serveur("pause", { responsibilityStore: objectifs }).passer,
    );
    expect(await run()).toMatchObject({ status: "failed", waiting: null });
    expect(requetes).toHaveLength(1);
    expect(avis).toEqual([NON_REPRISE]);
  }, 30_000);

  /**
   * Escouade (#1861) : une tâche programmée ou un objectif qui visait un groupe a maintenant sa
   * conversation. Chacun lance son passage, et rend où il publie et comment le finir.
   */
  const deplaces = {
    "une tâche programmée": async (s: Tour) => {
      const magasin = createRoutineStore(database, { ouvrir });
      const routineId = `connexion-${suite}-${randomUUID()}`;
      await database.insert(routines).values({
        id: routineId,
        ownerUserId: s.owner.id,
        agentId: s.botId,
        channelId: s.own.id,
        title: "La déclaration",
        instruction: "Va voir ma déclaration chaque lundi.",
        cron: "0 9 * * 1",
        nextRunAt: new Date(Date.now() + 86_400_000),
      });
      const { runId } = await magasin.insertRun(routineId);
      await createRoutineRunner({
        routineStore: magasin,
        channelStore,
        runTurn,
        auditStore,
        ecart: async () => null,
        ecrireDansLeFil: (line) => runner.recordDeadlineLine(line),
      }).run(runId);
      return {
        channelId: async () =>
          (
            await database
              .select()
              .from(routines)
              .where(eq(routines.id, routineId))
          )[0]?.channelId,
        run: async () =>
          (
            await database
              .select()
              .from(routineRuns)
              .where(eq(routineRuns.id, runId))
          )[0],
        finir: () => toutReprendre(),
      };
    },
    "un objectif": async (s: Tour) => {
      const objectifs = createResponsibilityStore(database, {
        resolveTarget: async (_personne, _collegue, channelId) =>
          (await channelStore.get(s.owner, channelId)) ?? null,
        ecart: async () => null,
        ouvrir,
      });
      const seule = await channelStore.create(s.owner, [s.botId]);
      const { id } = await objectifs.create(s.owner.id, {
        agentId: s.botId,
        channelId: seule.id,
        title: "La déclaration",
        instruction: "Va voir la déclaration.",
        successCriteria: "Elle est à jour.",
      });
      // D'avant la règle : il vise le groupe, ce que sa création refuse maintenant.
      await database
        .update(responsibilities)
        .set({ channelId: s.own.id, threadId: s.own.threadId })
        .where(eq(responsibilities.id, id));
      const moteur = createServerResponsibilityEngine({
        database,
        responsibilityStore: objectifs,
        threadPlatform: platform,
        routineAgentRunner: serverRunnerView(runner),
        componentCatalog: { names: new Set(), toolsForTurn: async () => [] },
        buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
          resolver.resolveAgentForActor(
            { id: ownerUserId, role: "user" },
            agentId,
            { initiator },
          ),
        actorFor,
        computerGateway: ordinateur as ComputerGateway,
        agentProfileStore: profileStore,
        bootAuditStore: auditStore,
        signInService: connexions,
        channelStore,
        ecrireDansLeFil: (line) => runner.recordDeadlineLine(line),
        notify: async () => {},
      });
      // Le run qu'un autre test de ce fichier laisse en file serait servi ici.
      if (objectifsLances.length)
        await database
          .delete(workItems)
          .where(inArray(sql`${workItems.payload}->>'runId'`, objectifsLances));
      const { runIds } = await objectifs.ingestEvent({
        ownerUserId: s.owner.id,
        source: "manual",
        externalId: randomUUID(),
        type: "requested",
        responsibilityId: id,
        payload: {},
      });
      const [runId] = runIds;
      if (!runId) throw new Error("L'objectif n'a pas de run.");
      objectifsLances.push(runId);
      const tourner = () =>
        moteur.dispatch({ owner: `connexion-${suite}`, limit: 50 });
      await tourner();
      return {
        channelId: async () => (await objectifs.get(s.owner.id, id)).channelId,
        run: async () =>
          (
            await database
              .select()
              .from(responsibilityRuns)
              .where(eq(responsibilityRuns.id, runId))
          )[0],
        finir: async () => {
          await toutReprendre(
            serveur("objectif-deplace", { responsibilityStore: objectifs })
              .passer,
          );
          await tourner();
        },
      };
    },
  };
  test.each(Object.entries(deplaces))(
    "%s qui vient de quitter un groupe : la connexion faite, sa réponse arrive dans sa conversation neuve",
    async (_nom, lancer) => {
      const s = await seed();
      // Une autre personne est dans sa conversation : c'est un groupe.
      await database
        .insert(channelMemberships)
        .values({ channelId: s.own.id, userId: (await seed()).owner.id });
      script = () => seConnecterA(SITE);
      const travail = await lancer(s);
      const attente = await travail.run();
      expect(attente).toMatchObject({
        status: "waiting",
        waiting: { kind: "computer_sign_in", site: SITE },
      });
      const own = await channelStore.get(
        s.owner,
        (await travail.channelId()) ?? "",
      );
      if (!own) throw new Error("La conversation n'est pas la sienne.");
      expect(own.id).not.toBe(s.own.id);

      script = () => ({ content: `Réponse ${requetes.length}` });
      await seConnecter(s, String(attente?.waiting?.signInRequestId));
      await travail.finir();
      expect(await travail.run()).toMatchObject({
        status: "succeeded",
        waiting: null,
        error: null,
      });
      expect(requetes).toHaveLength(2);
      const neuve = { ...s, own };
      expect(await apercu(neuve)).toBe("Réponse 2");
      expect(await dits(neuve)).toEqual([
        expect.stringContaining("visait une conversation de groupe"),
        "Réponse 2",
      ]);
      // Rien dans le groupe, ni dans le fil que la personne y a.
      expect(await apercu(s)).toBeNull();
      expect(await dits(s)).toEqual([]);
    },
    30_000,
  );

  test("une tâche se lit au travail tant que la reprise est due", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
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
    expect(await auTravail()).toBe(false);
    await seConnecter(s, id);
    expect(await auTravail()).toBe(true);
    script = () => ({ content: "Réponse" });
    await toutReprendre();
    expect(await auTravail()).toBe(false);
  }, 30_000);

  test("la file ne porte ni identifiant ni mot de passe, et la reprise finie en part après sept jours", async () => {
    const s = await seed();
    const { id } = await demander(s, "Va voir ma déclaration.");
    await seConnecter(s, id);
    const ligne = await file(id);
    expect(ligne?.payload).toEqual({ ownerUserId: s.owner.id, requestId: id });
    script = () => ({ content: "Réponse" });
    await toutReprendre();
    const lus = JSON.stringify([await file(id), requetes, await dits(s)]);
    expect(lus).not.toContain(MOT_DE_PASSE);
    expect(lus).not.toContain(NOM);
    await purgeSettledSignInResumes(queue);
    expect(await file(id)).toBeDefined();
    await database
      .update(workItems)
      .set({ finishedAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(workItems.key, id));
    await purgeSettledSignInResumes(queue);
    expect(await file(id)).toBeUndefined();
  }, 30_000);
});

/*
 * Escouade (#1866) : un tour repris peut s'arrêter de nouveau, sur une demande d'un autre genre. Ce qui
 * attendait la première attend la seconde. Le passage d'une tâche programmée gardait la première,
 * déjà close : il restait « en attente » dans l'historique pour toujours.
 */
describe("une validation, puis une connexion, et l'inverse", () => {
  const demanderA = (quoi: string): Pas => ({
    toolCalls: [{ name: "agir", arguments: JSON.stringify({ quoi }) }],
  });
  /** Un tour qui s'arrête sur l'étape donnée. */
  async function arreterSur(s: Tour, pas: Pas) {
    script = () => pas;
    const arret = await ecrire(s, "Fais ta tâche.").then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(arret instanceof HeadlessToolSuspension)) throw arret;
    return arret.waiting;
  }
  async function personne() {
    const s = await seed();
    await validations.setEnabled(s.owner.id, true);
    return s;
  }
  const autoriser = async (s: Tour, attente: unknown) => {
    const { approvalId } = attente as { approvalId: string };
    await approvalService.decide(s.owner.id, approvalId, "allow_once");
    await toutReprendre(validationsReprises());
  };
  const moi = (s: Tour) => ({ id: s.owner.id, userId: s.owner.id });

  test.each([
    {
      fin: "faite",
      repondre: async (s: Tour, id: string) => void (await seConnecter(s, id)),
      lu: `Signed in to ${SITE}`,
    },
    {
      fin: "refusée",
      repondre: async (s: Tour, id: string) =>
        void (await connexions.cancel(s.owner.id, id, moi(s))),
      lu: "chose not to sign in",
    },
    {
      fin: "échue",
      repondre: async (s: Tour, id: string) => {
        await database
          .update(signInRequests)
          .set({ expiresAt: new Date(0) })
          .where(eq(signInRequests.id, id));
        await connexions.sweepExpired({ ownerUserId: s.owner.id });
      },
      lu: "before the request expired",
    },
  ])(
    "une tâche programmée validée, puis la connexion $fin : son passage se termine",
    async ({ repondre, lu }) => {
      const s = await personne();
      const passage = await routineQuiAttend(
        s,
        await arreterSur(s, demanderA("un")),
      );
      script = () => seConnecterA(SITE);
      await autoriser(s, (await passage())?.waiting);
      expect(faites).toEqual(["un"]);
      // Le passage attend la connexion, et le dit.
      const attente = await passage();
      expect(attente).toMatchObject({
        status: "waiting",
        waiting: { kind: "computer_sign_in", site: SITE },
        error: expect.stringContaining(SITE),
      });
      expect(attente?.waiting).not.toHaveProperty("approvalId");
      script = () => ({ content: "Réponse" });
      await repondre(s, String(attente?.waiting?.signInRequestId));
      await toutReprendre();
      expect(requetes).toHaveLength(3);
      expect(recit(requetes[2])).toContain(lu);
      expect(await passage()).toMatchObject({
        status: "succeeded",
        waiting: null,
        error: null,
      });
      expect(faites).toEqual(["un"]);
    },
    30_000,
  );

  test("une tâche programmée connectée, puis une validation : son passage se termine", async () => {
    const s = await personne();
    const passage = await routineQuiAttend(
      s,
      await arreterSur(s, seConnecterA(SITE)),
    );
    script = () => demanderA("un");
    await seConnecter(s, String((await passage())?.waiting?.signInRequestId));
    await toutReprendre();
    const attente = await passage();
    expect(attente).toMatchObject({
      status: "waiting",
      waiting: { kind: "approval" },
    });
    // Rien ne reste de la connexion close : une clôture tardive de celle-ci n'y touche pas.
    expect(attente?.waiting).not.toHaveProperty("signInRequestId");
    script = () => ({ content: "Réponse" });
    await autoriser(s, attente?.waiting);
    expect(faites).toEqual(["un"]);
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
      error: null,
    });
  }, 30_000);

  test("seul le passage de cette demande change, et sa phrase reste courte", async () => {
    const s = await personne();
    const long = async (): Promise<never> => {
      throw new HeadlessToolSuspension("a".repeat(MAX_RUN_ERROR + 1), {
        kind: "computer_sign_in",
        signInRequestId: "suivante",
      });
    };
    const attendu = {
      status: "waiting" as const,
      waiting: { kind: "computer_sign_in", signInRequestId: "suivante" },
      error: "a".repeat(MAX_RUN_ERROR),
    };
    const autre = { kind: "approval", approvalId: `autre-${randomUUID()}` };
    const intact = await routineQuiAttend(s, autre);
    const apresValidation = await arreterSur(s, demanderA("un"));
    const passage = await routineQuiAttend(s, apresValidation);
    await approvalService.decide(
      s.owner.id,
      String(apresValidation.approvalId),
      "allow_once",
    );
    await toutReprendre(
      validationsReprises({ approvalContinuationRunner: long }),
    );
    expect(await passage()).toMatchObject(attendu);
    const { id, waiting } = await demander(s, "Va voir ma déclaration.");
    const second = await routineQuiAttend(s, waiting);
    await seConnecter(s, id);
    await toutReprendre(
      serveur("long", { runTurn: long as unknown as LanceurDesReprises })
        .passer,
    );
    expect(await second()).toMatchObject(attendu);
    expect(await intact()).toMatchObject({
      status: "waiting",
      waiting: autre,
      error: null,
    });
  }, 30_000);

  test("deux validations, puis une connexion, puis une validation : le passage suit chaque demande", async () => {
    const s = await personne();
    const passage = await routineQuiAttend(
      s,
      await arreterSur(s, demanderA("un")),
    );
    const premiere = (await passage())?.waiting;
    script = () => demanderA("deux");
    await autoriser(s, premiere);
    const deuxieme = (await passage())?.waiting;
    expect(deuxieme).toMatchObject({ kind: "approval" });
    expect(deuxieme?.approvalId).not.toBe(premiere?.approvalId);
    expect(deuxieme?.requestId).toBe(deuxieme?.approvalId);
    script = () => seConnecterA(SITE);
    await autoriser(s, deuxieme);
    const connexion = (await passage())?.waiting;
    expect(connexion).toMatchObject({ kind: "computer_sign_in" });
    script = () => demanderA("trois");
    await seConnecter(s, String(connexion?.signInRequestId));
    await toutReprendre();
    const derniere = await passage();
    expect(derniere).toMatchObject({
      status: "waiting",
      waiting: { kind: "approval" },
    });
    script = () => ({ content: "Réponse" });
    await autoriser(s, derniere?.waiting);
    expect(faites).toEqual(["un", "deux", "trois"]);
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
      error: null,
    });
  }, 30_000);

  test.each([
    { ordre: "une validation puis une connexion", validation: true },
    { ordre: "une connexion puis une validation", validation: false },
  ])(
    "un objectif, $ordre : son run suit chaque demande et se termine",
    async ({ validation }) => {
      const s = await personne();
      const objectifs = createResponsibilityStore(database, {
        resolveTarget: async () => ({ threadId: s.own.threadId }),
        ecart: async () => null,
      });
      // Le moteur du serveur : les tours de l'objectif tournent chez lui, pas dans ces boucles.
      const moteur = createServerResponsibilityEngine({
        database,
        responsibilityStore: objectifs,
        threadPlatform: platform,
        routineAgentRunner: serverRunnerView(runner),
        componentCatalog: {
          names: new Set(),
          toolsForTurn: async () => [],
        } as unknown as ComponentCatalog,
        buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
          resolver.resolveAgentForActor(
            { id: ownerUserId, role: "user" },
            agentId,
            { initiator },
          ),
        actorFor,
        computerGateway: ordinateur as ComputerGateway,
        agentProfileStore: profileStore,
        bootAuditStore: auditStore,
        signInService: connexions,
        channelStore,
        notify: async () => {},
      });
      const objectif = await objectifs.create(s.owner.id, {
        agentId: s.botId,
        channelId: s.own.id,
        title: "Suivre la déclaration",
        instruction: "Va voir la déclaration.",
        successCriteria: "Elle est à jour.",
        subscriptions: [{ source: "github", eventType: "issues.opened" }],
      });
      const { runIds } = await moteur.ingest({
        ownerUserId: s.owner.id,
        source: "manual",
        externalId: randomUUID(),
        type: "requested",
        responsibilityId: objectif.id,
        payload: {},
      });
      const [runId] = runIds;
      if (!runId) throw new Error("L'objectif n'a pas de run.");
      objectifsLances.push(runId);
      const run = async () =>
        (
          await database
            .select()
            .from(responsibilityRuns)
            .where(eq(responsibilityRuns.id, runId))
        )[0];
      const avancer = () =>
        moteur.dispatch({ owner: `connexion-${suite}-objectif`, limit: 50 });
      const etapes = [demanderA("un"), seConnecterA(SITE)];
      if (!validation) etapes.reverse();
      for (const [rang, etape] of etapes.entries()) {
        script = () => etape;
        await avancer();
        const attente = await run();
        expect(attente?.status).toBe("waiting");
        const connexion = attente?.waiting?.signInRequestId;
        expect(connexion === undefined).toBe(validation === (rang === 0));
        if (connexion) {
          await seConnecter(s, String(connexion));
          await toutReprendre(
            serveur("objectif", { responsibilityStore: objectifs }).passer,
          );
        } else {
          await approvalService.decide(
            s.owner.id,
            String(attente?.waiting?.approvalId),
            "allow_once",
          );
          await toutReprendre(
            validationsReprises({ responsibilityStore: objectifs }),
          );
        }
        expect((await run())?.status).toBe("queued");
      }
      script = () => ({ content: "Réponse" });
      await avancer();
      expect(await run()).toMatchObject({
        status: "succeeded",
        waiting: null,
        error: null,
        replyText: "Réponse",
      });
      expect(faites).toEqual(["un"]);
      expect(requetes).toHaveLength(3);
      expect(recit(requetes[2])).toContain(`Signed in to ${SITE}`);
    },
    30_000,
  );
});

describe("une connexion demandée dans un groupe", () => {
  /** Un groupe de deux collègues IA, dont le premier attend une connexion. */
  async function groupeQuiAttend() {
    const s = await seed();
    const second = await seed();
    const { id: channelId } = await channelStore.create(s.owner, [
      s.botId,
      await collegueDe(s.owner),
    ]);
    const groupe = conversationsDeGroupe();
    script = () => seConnecterA(SITE);
    await groupe.send(s.owner.id, channelId, {
      id: randomUUID(),
      text: "Va voir la déclaration.",
      agentId: s.botId,
    });
    while (await groupe.sweep());
    const [fil] = await database
      .select()
      .from(groupBotThreads)
      .where(eq(groupBotThreads.channelId, channelId));
    if (!fil) throw new Error("Le collègue IA n'a pas de fil dans le groupe.");
    const lignes = () =>
      database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.channelId, channelId));
    const ligne = async () => {
      const [lue] = (await lignes()).filter(({ agentId }) => agentId);
      if (!lue) throw new Error("Le collègue IA n'a pas de ligne.");
      return lue;
    };
    const attente = await ligne();
    expect(attente).toMatchObject({
      status: "waiting",
      details: { kind: "computer_sign_in" },
    });
    return {
      s,
      autre: second.owner,
      channelId,
      fil: fil.threadId,
      id: String(attente.details.signInRequestId),
      ligne,
      lignes,
    };
  }

  test("la ligne qui attendait porte la réponse, même quand un autre tour tenait le fil", async () => {
    const { s, fil, id, channelId, ligne } = await groupeQuiAttend();
    script = () => ({ content: `Réponse ${requetes.length}` });
    const finir = await occuper(s, "Où en es-tu ?", fil);
    await seConnecter(s, id);
    await toutReprendre();
    expect(await ligne()).toMatchObject({ status: "waiting", text: "" });
    await finir();
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    expect(await ligne()).toMatchObject({
      status: "completed",
      text: "Réponse 3",
    });
    expect((await conversation(channelId))?.lastMessage).toBe("Réponse 3");
  }, 30_000);

  test.each([
    { choix: "allow_once" as const, status: "completed" },
    { choix: "deny" as const, status: "failed" },
  ])(
    "à plusieurs, la réponse attend l'accord de partage ($choix)",
    async ({ choix, status }) => {
      const { s, autre, id, channelId, ligne } = await groupeQuiAttend();
      await database
        .insert(channelMemberships)
        .values({ channelId, userId: autre.id });
      const SECRET = "Le remboursement de Claire est de 412 euros.";
      script = () => ({ content: SECRET });
      const groupConversations = conversationsDeGroupe({
        privateShare: createPrivateShareCheck({ approvals: validations }),
      });
      await seConnecter(s, id);
      await toutReprendre(
        serveur(`partage-${choix}`, { groupConversations }).passer,
      );
      // Rien n'est montré aux autres, ni dans l'aperçu, avant l'accord.
      const retenue = await ligne();
      expect(retenue).toMatchObject({ status: "waiting", text: "" });
      expect((await conversation(channelId))?.lastMessage).not.toBe(SECRET);
      const approvalId = String(retenue.details.approvalId);
      // La ligne attend l'accord, plus la connexion : une clôture tardive de celle-ci n'y touche pas.
      expect(await groupConversations.closeWaiting(id, "Trop tard.")).toBe(
        false,
      );
      await approvalService.decide(s.owner.id, approvalId, choix);
      await toutReprendre(
        validationsReprises({
          groupConversations,
          // L'accord de partage n'appelle rien, et ne relance aucun tour.
          approvalContinuationRunner: jamais,
          executeApprovedAction: createApprovedActionExecutor({
            sourceFor: async () => ({}),
            gate: approvalService.gate,
            computerTools: async () => [],
            hostTools: () => [],
            callTool: jamais,
            credentialActorFor: async (actorId) => actorId,
            spendOneTimeConsent: async () => {},
            coordinationCall: async () => null,
            answer: vendorAnswer,
            privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
            refusalMarker: REFUSAL_MARKER,
            personInitiator: PERSON_INITIATOR,
          }),
        }),
      );
      const close = await ligne();
      expect(close.status).toBe(status as never);
      if (choix === "allow_once") expect(close.text).toBe(SECRET);
      else expect(close.text).not.toContain("Claire");
      expect(requetes).toHaveLength(2);
    },
    30_000,
  );

  test("le tour repris s'arrête sur une autre connexion : la ligne attend celle-là, puis porte la réponse", async () => {
    const { s, id, ligne } = await groupeQuiAttend();
    script = () => seConnecterA(AUTRE_SITE);
    await seConnecter(s, id);
    await toutReprendre();
    const attente = await ligne();
    expect(attente).toMatchObject({
      status: "waiting",
      text: "",
      details: { kind: "computer_sign_in", site: AUTRE_SITE },
    });
    const suivante = String(attente.details.signInRequestId);
    expect(suivante).not.toBe(id);
    // La première connexion n'ouvre plus cette ligne : elle ne peut plus la clore.
    expect(await conversationsDeGroupe().closeWaiting(id, "Trop tard.")).toBe(
      false,
    );
    script = () => ({ content: `Réponse ${requetes.length}` });
    await seConnecter(s, suivante);
    await toutReprendre();
    expect(requetes).toHaveLength(3);
    expect(await ligne()).toMatchObject({
      status: "completed",
      text: "Réponse 3",
    });
  }, 30_000);

  test("sans ligne qui l'attende, la réponse n'est écrite nulle part dans le groupe", async () => {
    const { s, id, channelId, ligne, lignes } = await groupeQuiAttend();
    await database
      .update(groupMessages)
      .set({ status: "failed", details: {}, text: "Close." })
      .where(eq(groupMessages.id, (await ligne()).id));
    script = () => ({ content: "Le remboursement est de 412 euros." });
    await seConnecter(s, id);
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    const vus = JSON.stringify([
      await lignes(),
      await conversation(channelId),
      avis,
    ]);
    expect(vus).not.toContain("412 euros");
  }, 30_000);

  test("le délai, ou une coupure : la ligne est close avec la phrase du collègue IA", async () => {
    const delai = await groupeQuiAttend();
    await seConnecter(delai.s, delai.id);
    await toutReprendre(
      serveur("delai", {
        runTurn: (async () => {
          throw new TurnStoppedError("délai", "deadline");
        }) as unknown as LanceurDesReprises,
      }).passer,
    );
    expect(await delai.ligne()).toMatchObject({
      status: "failed",
      text: REPRISE_AU_DELAI,
    });
    expect((await conversation(delai.channelId))?.lastMessage).toBe(
      REPRISE_AU_DELAI,
    );
    const coupe = await groupeQuiAttend();
    await seConnecter(coupe.s, coupe.id);
    await database
      .update(workItems)
      .set({ attempts: 1, claimedBy: "arrete", leaseUntil: new Date(0) })
      .where(eq(workItems.key, coupe.id));
    await toutReprendre();
    expect(await coupe.ligne()).toMatchObject({
      status: "failed",
      text: REPRISE_COUPEE,
    });
  }, 30_000);

  test("un échec : la ligne est close, la personne est prévenue, l'aperçu du groupe reste neutre", async () => {
    const { s, autre, id, channelId, ligne } = await groupeQuiAttend();
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: autre.id });
    await seConnecter(s, id);
    await toutReprendre(
      serveur("echec", {
        runTurn: (async () => {
          throw new Error("le modèle ne répond pas");
        }) as unknown as LanceurDesReprises,
      }).passer,
    );
    expect(await ligne()).toMatchObject({ status: "failed" });
    expect(avis).toEqual([NON_REPRISE]);
    expect((await conversation(channelId))?.lastMessage).not.toBe(NON_REPRISE);
  }, 30_000);

  test("le groupe est supprimé pendant l'attente : aucun tour", async () => {
    const { s, id, channelId } = await groupeQuiAttend();
    await seConnecter(s, id);
    await channelStore.softDelete(s.owner, channelId);
    await toutReprendre();
    expect(requetes).toHaveLength(1);
  }, 30_000);
});

/** `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Son branchement se lit. */
describe("ce que le serveur branche", () => {
  const source = readFileSync(
    join(import.meta.dir, "../src/index.ts"),
    "utf8",
  ).replace(/\s+/g, " ");

  test("la clôture met la reprise en file, et la boucle la prend avec le lanceur borné", () => {
    expect(source).toContain("onResolved: mettreEnFileLaReprise,");
    const boucle = source.slice(
      source.indexOf("const signInResumeSweep = repeatApprovalResumes("),
      source.indexOf("const signInResumeReaper = "),
    );
    expect(boucle).toStartWith(
      "const signInResumeSweep = repeatApprovalResumes( createSignInResumeTick({",
    );
    for (const branche of [
      'owner: workOwner("sign-in-resume"),',
      "runTurn: approvalContinuationRunner,",
      "groupConversations,",
      "ecart: ecartDeLaPersonne,",
    ])
      expect(boucle).toContain(branche);
    expect(source).toContain("signInResumeSweep.stop();");
  });
});
