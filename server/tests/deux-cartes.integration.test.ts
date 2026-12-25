// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message, RunAgentInput, ToolCall } from "@ag-ui/client";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import {
  APPROVED_IN_PROGRESS,
  AVIS_DE_PANNE,
  CARD_UNAVAILABLE,
  DECLINED_BY_PERSON,
  MAYBE_RUN,
  OUTCOME_UNKNOWN,
  WAITING_FOR_DECISION,
} from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import { createTurnRunner, TurnStoppedError } from "@openbot/toolkit/run-turn";
import { GRIST_UPDATE, GRIST_UPDATE_TOOL } from "@openbot/shared/grist-update";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import {
  createEtatDesAppels,
  createResultatsDuFil,
  filsAvecEtat,
} from "../src/approvals/etat-des-appels";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import {
  createApprovalResumeTick,
  RESUME_CUT_OFF_GROUP_LINE,
  phraseDePanne,
  RESUME_CUT_OFF_LINE,
} from "../src/approvals/resume-sweep";
import type { GristOrganizationsOf } from "../src/approvals/grist-update";
import { createParolesDepuis } from "../src/approvals/paroles-depuis";
import { createApprovalRoutes } from "../src/approvals/routes";
import {
  createApprovalService,
  isApprovalRecheck,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createTourPartage } from "../src/approvals/un-seul-tour";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import { activiteDuGroupe } from "../src/channels/apercu";
import {
  createGroupConversations,
  createGroupStore,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, type RegisteredAgent } from "../src/copilot";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalRequests,
  auditEvents,
  channelMemberships,
  channels,
  channelThreads,
  credentials,
  mcpServers,
  mcpTools,
  pluginGrants,
  responsibilityRuns,
  routineRuns,
  routines,
  users,
  workItems,
} from "../src/db/schema";
import { groupBotThreads, groupMessages } from "../src/db/schema/group";
import { localThreads } from "../src/db/schema/threads";
import {
  COFFRE_MESSAGERIE,
  installerCoffreMessagerie,
  poserAccesMessagerie,
} from "../src/plugins/messagerie-coffre";
import { gristOrganizationId } from "../src/plugins/grist-config";
import { groupScopeForThread } from "../src/plugins/group-source";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import {
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "../src/plugins/tools";
import { PRIVATE_SHARE_TOOL_REF } from "../src/proactive/private-share";
import { createResponsibilityStore } from "../src/responsibilities/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createPrivateShareCheck } from "../src/proactive/private-share";
import { RECU_GRIST_MASQUE } from "../src/runtime/historique-grist";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createWorkQueue, DEFAULT_MAX_ATTEMPTS } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * Escouade (#1845) : DEUX CARTES D'UN MÊME MESSAGE, UNE SEULE REPRISE.
 *
 * Chaque réponse relançait un tour depuis le même point. Le premier lisait « Maybe run » pour l'action
 * dont la carte attendait encore, et le second ne savait rien de ce que le premier avait fait : la
 * personne recevait deux réponses, et une action demandée ensuite était faite deux fois.
 *
 * Le banc prend les vraies pièces : la messagerie (SMTP et IMAP de test), la porte et le magasin des
 * validations sur Postgres, la boucle des reprises, le runner durable, et la boucle d'outils du
 * collègue IA. Seul le modèle est programmé.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const SERVEUR = "messagerie";
const ENVOI = `mcp__${SERVEUR}__send_mail`;
const BROUILLON = `mcp__${SERVEUR}__create_draft`;
const messagerie = await demarrerMessagerieDeTest({});
const CONFIGURATION = messagerie.environnement();

const auditStore = createAuditStore(database);
const credentialStore = createCredentialStore(database);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const queue = createWorkQueue(database);
const approvalStore = createApprovalStore(database);
const approvalService = createApprovalService(approvalStore);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: credentialStore,
  encryptionKey: KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: async (candidate) => {
    await avantLaPorte?.(candidate.args);
    return approvalService.gate(candidate);
  },
});
/** Retient un appel avant sa porte, pour ouvrir sa carte après une autre. */
let avantLaPorte: ((args: unknown) => Promise<void>) | undefined;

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
  // Deux compétences que la personne choisit avec `/`. Aucune ne déclare d'outil.
  selectionForActor: () => ({
    loadSkills: async () =>
      ["compte-rendu", "traduire"].map((slug) => ({
        slug,
        title: slug,
        summary: slug,
        tools: [],
        instructions: `Méthode de ${slug}.`,
      })),
    choose: async () => null,
  }),
  loadToolsForActor: (actorId, initiator) => (botId) =>
    grantedTools({
      store: plugins,
      botId,
      actorId,
      ...(initiator ? { initiator } : {}),
    }),
});
const runner = await PostgresAgentRunner.create({ database });
const etat = createEtatDesAppels(database);
const enregistres = createLocalThreadPlatform(runner);
const platform = filsAvecEtat(enregistres, etat);
const tourSur = (fils: typeof platform) =>
  createTurnRunner({
    admission: serverTurnAdmission,
    intelligence: fils,
    runner: serverRunnerView(runner),
    buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
      resolver.resolveAgentForActor(
        { id: ownerUserId, role: "user" },
        agentId,
        {
          initiator,
        },
      ),
  });
const runTurn = tourSur(platform);
const reponses: string[] = [];
type Boucle = Parameters<typeof createApprovalResumeTick>[0];
const envoyer = createApprovedActionExecutor({
  sourceFor: async () => ({}),
  gate: approvalService.gate,
  computerTools: async () => [],
  hostTools: () => [],
  callTool: (input) => plugins.callTool(input),
  credentialActorFor: async (actorId) => actorId,
  spendOneTimeConsent: async () => {},
  coordinationCall: async () => null,
  answer: vendorAnswer,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});
/** La boucle des reprises d'un serveur. Deux boucles de noms différents sont deux serveurs. */
const serveur = (nom: string, autrement: Partial<Boucle> = {}) =>
  createApprovalResumeTick({
    recordDeadlineLine: async () => {},
    ecart: async () => null,
    approvalQueue: queue,
    approvalOwner: `deux-cartes-${suite}-${nom}`,
    approvalService,
    executeApprovedAction: envoyer,
    database,
    auditStore,
    responsibilityStore: {} as ResponsibilityStore,
    groupConversations: {
      continueWaiting: (_id, run) => run(),
      closeWaiting: async () => false,
    },
    approvalContinuationRunner: runTurn,
    channelStore,
    actorFor,
    sourceForCoordinationRun: async () => null,
    notify: async (_scope, { text }) => {
      reponses.push(text);
    },
    runEnCours: (run) => runner.runEnCours(run),
    busyRetry: { firstMs: 1, maxMs: 1, tries: 40 },
    ...autrement,
  });
const reprendre = serveur("a");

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
    ...CONFIGURATION,
    OPENAI_BASE_URL: `${model}/v1`,
    OPENAI_API_KEY: "test-key",
    // Le runtime CopilotKit appellerait son éditeur au montage.
    COPILOTKIT_TELEMETRY_DISABLED: "true",
  })) {
    avant[cle] = process.env[cle];
    process.env[cle] = valeur;
  }
  installerCoffreMessagerie({ store: credentialStore, encryptionKey: KEY });
  await plugins.addServer({ key: SERVEUR, by: "admin@example.test" });
});
beforeEach(() => {
  requetes.length = 0;
  reponses.length = 0;
  messagerie.recus.length = 0;
  avantLaPorte = undefined;
});
afterAll(async () => {
  await llm.stop();
  runner.dispose();
  for (const [cle, valeur] of Object.entries(avant)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }
  installerCoffreMessagerie(null);
  // Les runs d'objectif aussi : laissés dus, la boucle d'une autre suite les prendrait.
  await database
    .delete(workItems)
    .where(
      sql`${workItems.payload}->>'ownerUserId' in ${people} or ${workItems.payload}->>'runId' = any(string_to_array(${objectifsLances.join(",")}, ','))`,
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
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, bots));
  await database.delete(mcpTools).where(eq(mcpTools.serverId, SERVEUR));
  await database.delete(mcpServers).where(eq(mcpServers.id, SERVEUR));
  await database
    .delete(credentials)
    .where(
      and(
        eq(credentials.provider, COFFRE_MESSAGERIE.provider),
        inArray(credentials.keyId, people),
      ),
    );
  await database.delete(users).where(inArray(users.id, people));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, bots));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
  await messagerie.arreter();
});

async function seed() {
  const id = `deux-cartes-${suite}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Alice" });
  people.push(id);
  const owner = await actorFor(id);
  const bot = await profileStore.create(owner, {
    name: "Assistant",
    title: "Courrier",
    roleDescription: "Écrit pour la personne.",
    visibility: "private",
  });
  bots.push(bot.id);
  roster.set(bot.id, {
    id: bot.id,
    name: "Assistant",
    type: "built_in",
    systemPrompt: "Écris ce que la personne demande.",
  });
  await database.insert(pluginGrants).values(
    ["send_mail", "create_draft"].map((outil) => ({
      kind: "mcp" as const,
      ref: `${SERVEUR}/${outil}`,
      agentId: bot.id,
    })),
  );
  await poserAccesMessagerie(
    { encryptionKey: KEY, store: credentialStore, auditStore },
    id,
    {
      identifiant: IDENTIFIANT,
      motDePasse: MOT_DE_PASSE,
      adresse: IDENTIFIANT,
    },
  );
  const own = await channelStore.direct(owner, bot.id);
  return { owner, botId: bot.id, own };
}
const courriel = (nom: string) => ({
  name: ENVOI,
  arguments: JSON.stringify({
    to: [`${nom}@${DOMAINE}`],
    subject: `Réunion ${nom}`,
    body: `Bonjour ${nom}, la réunion est jeudi.`,
  }),
});
const demandes = (owner: string) =>
  database
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner))
    .orderBy(approvalRequests.createdAt);

/** Un tour qui s'arrête sur ses cartes. Sans `rejects`, qui dans Bun bloque le reste du test. */
async function demander(
  { owner, botId, own }: Awaited<ReturnType<typeof seed>>,
  texte: string,
) {
  const arret = await runTurn({
    ownerUserId: owner.id,
    routineId: `deux-cartes-${suite}`,
    agentId: botId,
    threadId: own.threadId,
    instruction: texte,
    userMessage: { id: randomUUID(), role: "user", content: texte },
    initiator: PERSON_INITIATOR,
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(arret).toBeInstanceOf(HeadlessToolSuspension);
}
type Tour = Awaited<ReturnType<typeof seed>>;
/** Un message de la personne qui n'ouvre pas de carte. */
const ecrire = (s: Tour, texte: string, tour = runTurn) =>
  tour({
    ownerUserId: s.owner.id,
    routineId: `deux-cartes-${suite}`,
    agentId: s.botId,
    threadId: s.own.threadId,
    instruction: texte,
    userMessage: { id: randomUUID(), role: "user", content: texte },
    initiator: PERSON_INITIATOR,
  });
/** Ce que le modèle lit de chaque envoi, par destinataire. */
function lu(request: ChatCompletionRequest | undefined) {
  if (!request) throw new Error("Le modèle n'a pas été rappelé.");
  type Appel = { id: string; function: { name: string; arguments: string } };
  const appels = request.messages.flatMap(
    (message) => (message as { tool_calls?: Appel[] }).tool_calls ?? [],
  );
  return Object.fromEntries(
    appels.map(({ id, function: { arguments: args } }) => {
      const reponses = request.messages.filter(
        (message) =>
          message.role === "tool" &&
          (message as { tool_call_id?: string }).tool_call_id === id,
      );
      expect(reponses).toHaveLength(1);
      return [
        String(JSON.parse(args).to[0]).split("@")[0],
        String(reponses[0]?.content),
      ];
    }),
  );
}
const PARTI = expect.stringContaining("The mail server accepted 1 address");
const envoyes = () => messagerie.recus.flatMap((recu) => recu.a).sort();
const a = (...noms: string[]) => noms.map((nom) => `${nom}@${DOMAINE}`).sort();
const carteDe = async (owner: string, nom: string) => {
  const cartes = (await demandes(owner)).filter(
    ({ action }) =>
      (action.args as { to?: string[] }).to?.[0] === `${nom}@${DOMAINE}`,
  );
  const [carte] = cartes;
  if (!carte || cartes.length !== 1)
    throw new Error(
      `Une carte attendue pour ${nom}, ${cartes.length} trouvées.`,
    );
  return carte;
};
const repondre = async (
  owner: string,
  nom: string,
  choix: "allow_once" | "deny",
) => approvalService.decide(owner, (await carteDe(owner, nom)).id, choix);
const decisions = async (owner: string) =>
  (
    await database
      .select({ id: auditEvents.targetId })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, owner),
          eq(auditEvents.eventType, "approval.person_decided"),
        ),
      )
  )
    .map(({ id }) => id)
    .sort();
/** Les brouillons rangés sur le serveur de messagerie, tous tests confondus. */
const brouillons = async () => {
  const client = await messagerie.ouvrir();
  const dossier = await client.status("Drafts", { messages: true });
  await client.logout();
  return dossier ? (dossier.messages ?? 0) : 0;
};
/** Toutes les reprises dues, et une de plus : rien ne doit rester à faire. */
const toutReprendre = async (tick = reprendre) => {
  for (let i = 0; i < 6; i += 1) await tick();
};

/**
 * Le modèle programmé : il demande les courriels de `noms` dans un même message, redemande ce qu'il
 * lit « Maybe run », comme un vrai modèle peut le faire, et répond sinon.
 */
function ecrireA(...noms: string[]) {
  script = (request) => {
    if (!request.messages.some((message) => message.role === "tool"))
      return { toolCalls: noms.map(courriel) };
    const doute = Object.entries(lu(request))
      .filter(([, texte]) => texte.startsWith("Maybe run"))
      .map(([nom]) => courriel(nom));
    return doute.length
      ? { toolCalls: doute }
      : { content: `Réponse ${requetes.length}` };
  };
}

describe("les cartes d'un même message, répondues l'une après l'autre", () => {
  test.each([
    ["bob", "carole"],
    ["carole", "bob"],
  ])(
    "%s d'abord, %s ensuite : une seule reprise, une seule réponse, chaque courriel parti une fois",
    async (premier, second) => {
      const s = await seed();
      ecrireA("bob", "carole");
      await demander(s, "Écris à Bob et à Carole.");
      expect(requetes).toHaveLength(1);

      await repondre(s.owner.id, premier, "allow_once");
      await toutReprendre();
      // L'action autorisée est faite tout de suite. Le tour, lui, attend l'autre carte.
      expect(envoyes()).toEqual(a(premier));
      expect(await carteDe(s.owner.id, premier)).toMatchObject({
        status: "completed",
        result: { content: PARTI },
      });
      expect((await carteDe(s.owner.id, second)).status).toBe("pending");
      expect(requetes).toHaveLength(1);
      expect(reponses).toEqual([]);

      await repondre(s.owner.id, second, "allow_once");
      await toutReprendre();
      expect(requetes).toHaveLength(2);
      expect(lu(requetes[1])).toEqual({ bob: PARTI, carole: PARTI });
      expect(reponses).toEqual(["Réponse 2"]);
      expect(envoyes()).toEqual(a("bob", "carole"));
      const cartes = await demandes(s.owner.id);
      expect(cartes.map(({ status }) => status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(await decisions(s.owner.id)).toEqual(
        cartes.map(({ id }) => id).sort(),
      );
    },
    30_000,
  );

  test.each([
    ["bob", "allow_once", "carole", "deny"],
    ["carole", "deny", "bob", "allow_once"],
  ] as const)(
    "une autorisée, l'autre refusée (%s %s, puis %s %s) : le modèle lit les deux réponses",
    async (premier, choix, second, autre) => {
      const s = await seed();
      ecrireA("bob", "carole");
      await demander(s, "Écris à Bob et à Carole.");
      await repondre(s.owner.id, premier, choix);
      await toutReprendre();
      expect(requetes).toHaveLength(1);
      await repondre(s.owner.id, second, autre);
      await toutReprendre();
      expect(requetes).toHaveLength(2);
      expect(lu(requetes[1])).toEqual({
        bob: PARTI,
        carole: DECLINED_BY_PERSON,
      });
      expect(reponses).toEqual(["Réponse 2"]);
      expect(envoyes()).toEqual(a("bob"));
      expect(await decisions(s.owner.id)).toHaveLength(2);
    },
    30_000,
  );

  test("trois cartes : le tour repart à la troisième réponse, une fois", async () => {
    const s = await seed();
    ecrireA("bob", "carole", "david");
    await demander(s, "Écris à Bob, à Carole et à David.");
    for (const nom of ["carole", "david"]) {
      await repondre(s.owner.id, nom, "allow_once");
      await toutReprendre();
      expect(requetes).toHaveLength(1);
    }
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({
      bob: PARTI,
      carole: PARTI,
      david: PARTI,
    });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(envoyes()).toEqual(a("bob", "carole", "david"));
  }, 30_000);

  test("les deux retirées ensemble par une règle : une seule reprise", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await approvalStore.policy?.withdrawPending(
      s.owner.id,
      "Withdrawn.",
      () => true,
    );
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({
      bob: "Withdrawn.",
      carole: "Withdrawn.",
    });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(envoyes()).toEqual([]);
  }, 30_000);

  test("la suite demandée sans carte, un brouillon, n'est faite qu'une fois", async () => {
    const s = await seed();
    script = (request) => {
      const n = request.messages.filter(({ role }) => role === "tool").length;
      if (n === 0) return { toolCalls: [courriel("bob"), courriel("carole")] };
      if (n > 2) return { content: `Réponse ${requetes.length}` };
      return {
        toolCalls: [
          {
            name: BROUILLON,
            arguments: JSON.stringify({
              to: [`bob@${DOMAINE}`],
              subject: "Ordre du jour",
              body: "À compléter.",
            }),
          },
        ],
      };
    };
    const debut = await brouillons();
    await demander(s, "Écris à Bob et à Carole, puis prépare l'ordre du jour.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    expect(await brouillons()).toBe(debut);
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(await brouillons()).toBe(debut + 1);
    expect(reponses).toEqual(["Réponse 3"]);
  }, 30_000);
});

describe("les réponses qui arrivent ensemble", () => {
  /**
   * Deux serveurs ont fait chacun leur action, et arrivent au même instant à « suis-je la dernière ? ».
   * Une transaction tient d'abord les deux demandes : sans verrou à la lecture, chacune lirait l'autre
   * encore à traiter, et le tour ne repartirait jamais.
   */
  test("deux serveurs au même instant : une seule reprise, jamais zéro", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const tour = approvalStore.tour;
    if (!tour) throw new Error("Le magasin ne sait pas partager un tour.");
    let arrivees = 0;
    const ouvrir = Promise.withResolvers<void>();
    const ensemble = Promise.withResolvers<void>();
    // Un second serveur a ses propres connexions. Sur le même pool, les deux passeraient l'un après l'autre.
    const ailleurs = createDatabase(testDatabaseUrl(), TEST_POOL);
    const services = [tour, createTourPartage(ailleurs)].map((sien) =>
      createApprovalService({
        ...approvalStore,
        tour: {
          ...sien,
          suite: async (owner, id) => {
            arrivees += 1;
            if (arrivees === 2) ensemble.resolve();
            await ouvrir.promise;
            return sien.suite(owner, id);
          },
        },
      }),
    );
    await repondre(s.owner.id, "bob", "allow_once");
    await repondre(s.owner.id, "carole", "allow_once");
    const passages = services.map((service, rang) =>
      serveur(`simultane-${rang}`, { approvalService: service })(),
    );
    await ensemble.promise;
    expect(envoyes()).toEqual(a("bob", "carole"));
    await database.transaction(async (tx) => {
      await tx
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, s.owner.id))
        .for("update");
      ouvrir.resolve();
      await Bun.sleep(400);
    });
    await Promise.all(passages);
    await ailleurs.$client.close();
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({ bob: PARTI, carole: PARTI });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(envoyes()).toEqual(a("bob", "carole"));
  }, 30_000);

  test("deux onglets répondent à la même carte : une seule décision, un seul envoi", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const { id } = await carteDe(s.owner.id, "bob");
    const essais = await Promise.allSettled([
      approvalService.decide(s.owner.id, id, "allow_once"),
      approvalService.decide(s.owner.id, id, "allow_once"),
    ]);
    expect(essais.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    await Promise.all([serveur("un")(), serveur("deux")()]);
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob"));
    expect(await decisions(s.owner.id)).toEqual([id]);
    expect(requetes).toHaveLength(1);
  }, 30_000);

  test("une carte répondue avant que l'autre ne s'ouvre : le tour attend la seconde", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    const lacher = Promise.withResolvers<void>();
    // Le premier appel ouvre sa carte, l'autre attend devant la porte : leur ordre varie.
    let appels = 0;
    avantLaPorte = async () => {
      appels += 1;
      if (appels === 2) await lacher.promise;
    };
    const demande = demander(s, "Écris à Bob et à Carole.");
    try {
      let ouverte = (await demandes(s.owner.id))[0];
      while (!ouverte) {
        await Bun.sleep(20);
        ouverte = (await demandes(s.owner.id))[0];
      }
      while (appels < 2) await Bun.sleep(20);
      const premier = String((ouverte.action.args as { to: string[] }).to[0]);
      await approvalService.decide(s.owner.id, ouverte.id, "allow_once");
      await reprendre();
      // Le courriel est parti. Le run tourne encore : sa reprise est rendue, sans essai compté.
      expect(envoyes()).toEqual([premier]);
      expect((await approvalStore.get(s.owner.id, ouverte.id)).status).toBe(
        "consumed",
      );
      const [reprise] = await database
        .select()
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, ouverte.id),
          ),
        );
      expect(reprise).toMatchObject({ attempts: 0, finishedAt: null });
      expect(requetes).toHaveLength(1);
      lacher.resolve();
      await demande;
      await Bun.sleep(20);
      await toutReprendre();
      expect(requetes).toHaveLength(1);
      const seconde = (await demandes(s.owner.id)).find(
        ({ status }) => status === "pending",
      );
      if (!seconde) throw new Error("La seconde carte ne s'est pas ouverte.");
      await approvalService.decide(s.owner.id, seconde.id, "allow_once");
      await toutReprendre();
    } finally {
      lacher.resolve();
      await demande.catch(() => undefined);
    }
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({ bob: PARTI, carole: PARTI });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(envoyes()).toEqual(a("bob", "carole"));
  }, 30_000);

  /**
   * La réponse arrive pendant que le run ouvre encore ses cartes, et le run finit juste après « suis-je
   * la dernière ? ». Le verrou de la conversation ne retient alors plus rien : c'est la fin du run,
   * lue avant la question, qui compte.
   */
  test("une carte ouverte pendant que l'on demande si l'autre est la dernière : le tour l'attend", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    const lacher = Promise.withResolvers<void>();
    let appels = 0;
    avantLaPorte = async () => {
      appels += 1;
      if (appels === 2) await lacher.promise;
    };
    const tour = approvalStore.tour;
    if (!tour) throw new Error("Le magasin ne sait pas partager un tour.");
    const demande = demander(s, "Écris à Bob et à Carole.");
    const service = createApprovalService({
      ...approvalStore,
      tour: {
        ...tour,
        suite: async (owner, id) => {
          const reponse = await tour.suite(owner, id);
          lacher.resolve();
          await demande;
          await Bun.sleep(20);
          return reponse;
        },
      },
    });
    try {
      let ouverte = (await demandes(s.owner.id))[0];
      while (!ouverte || appels < 2) {
        await Bun.sleep(20);
        ouverte = (await demandes(s.owner.id))[0];
      }
      await approvalService.decide(s.owner.id, ouverte.id, "allow_once");
      await serveur("pressé", { approvalService: service })();
      lacher.resolve();
      await demande;
      await Bun.sleep(20);
      await toutReprendre();
      expect(requetes).toHaveLength(1);
      expect(await demandes(s.owner.id)).toHaveLength(2);
    } finally {
      lacher.resolve();
      await demande.catch(() => undefined);
    }
  }, 30_000);

  test("une reprise que rien ne reprendra ne retient pas le tour ; prise une dernière fois, si", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const bob = await carteDe(s.owner.id, "bob");
    const carole = await carteDe(s.owner.id, "carole");
    await repondre(s.owner.id, "bob", "allow_once");
    const deBob = and(
      eq(workItems.kind, "approval.resume"),
      eq(workItems.key, bob.id),
    );
    await database
      .update(workItems)
      .set({ attempts: DEFAULT_MAX_ATTEMPTS, claimedBy: "un serveur" })
      .where(deBob);
    expect(await approvalStore.tour?.retenu(s.owner.id, carole.id)).toBe(true);
    await database.update(workItems).set({ claimedBy: null }).where(deBob);
    expect(await approvalStore.tour?.retenu(s.owner.id, carole.id)).toBe(false);

    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(lu(requetes[1])).toEqual({ bob: OUTCOME_UNKNOWN, carole: PARTI });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(envoyes()).toEqual(a("carole"));
  }, 30_000);

  test("la même action, redemandée pendant qu'elle part : refusée, sans seconde carte", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await repondre(s.owner.id, "bob", "allow_once");
    // Autorisée, et sa reprise n'est pas encore passée : la personne écrit, le modèle insiste.
    script = (request) =>
      request.messages.at(-1)?.role === "user"
        ? { toolCalls: [courriel("bob")] }
        : { content: "Le courriel est en cours." };
    await runTurn({
      ownerUserId: s.owner.id,
      routineId: `deux-cartes-${suite}`,
      agentId: s.botId,
      threadId: s.own.threadId,
      instruction: "Renvoie à Bob.",
      userMessage: {
        id: randomUUID(),
        role: "user",
        content: "Renvoie à Bob.",
      },
      initiator: PERSON_INITIATOR,
    });
    expect(await demandes(s.owner.id)).toHaveLength(2);
    expect(String(requetes.at(-1)?.messages.at(-1)?.content)).toContain(
      APPROVED_IN_PROGRESS,
    );
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob"));
    // « En cours » n'était que provisoire : le tour suivant lit ce qui est arrivé.
    script = () => ({ content: "C'est fait." });
    const { messages } = await platform.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    });
    const { toolCallId } = await carteDe(s.owner.id, "bob");
    expect(
      messages.find((message) => message.toolCallId === toolCallId)?.content,
    ).toEqual(PARTI);
  }, 30_000);
});

/**
 * Tant qu'une carte attend, le résultat des autres n'est pas dans le fil. L'étape d'une action faite
 * y dit encore « attend votre réponse » : l'écran lit donc la demande, par cette route.
 */
const lire = async (
  personne: string,
  fil: string,
  appels: readonly string[],
  { role = "user" as "user" | "admin", etats = etat } = {},
) => {
  const routes = createApprovalRoutes(
    createApprovalService(approvalStore, undefined, undefined, {
      resultatsDuFil: createResultatsDuFil(database, etats),
    }),
    async (context, next) => {
      context.set("actor", {
        id: personne,
        email: `${personne}@example.test`,
        role,
      });
      await next();
    },
  );
  const question = new URLSearchParams({ threadId: fil });
  for (const appel of appels) question.append("toolCallId", appel);
  const reponse = await routes.request(`/results?${question}`);
  return {
    statut: reponse.status,
    corps: (await reponse.json()) as { results?: Record<string, string> },
  };
};
/** Ce que le fil enregistré dit de chaque appel. */
const dansLeFil = async (s: Awaited<ReturnType<typeof seed>>) => {
  const { messages } = await enregistres.getThreadMessages({
    threadId: s.own.threadId,
    userId: s.owner.id,
  });
  return messages.flatMap(({ role, content }) =>
    role === "tool" ? [content] : [],
  );
};

describe("une carte reste sans réponse", () => {
  test("la personne écrit : le modèle lit ce qui est fait et ce qui attend, et ne refait rien", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    const { replyText } = await runTurn({
      ownerUserId: s.owner.id,
      routineId: `deux-cartes-${suite}`,
      agentId: s.botId,
      threadId: s.own.threadId,
      instruction: "Où en es-tu ?",
      userMessage: { id: randomUUID(), role: "user", content: "Où en es-tu ?" },
      initiator: PERSON_INITIATOR,
    });
    expect(replyText).toBe("Réponse 2");
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({
      bob: PARTI,
      carole: WAITING_FOR_DECISION,
    });
    expect(envoyes()).toEqual(a("bob"));
    expect(await demandes(s.owner.id)).toHaveLength(2);
    // Le fil enregistré garde le vrai résultat.
    const { messages } = await enregistres.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    });
    expect(JSON.stringify(messages)).toContain(
      "The mail server accepted 1 address",
    );
    expect(JSON.stringify(messages)).not.toContain("Maybe run");

    // La seconde carte tient toujours, et son courriel part une fois.
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect(lu(requetes[2])).toEqual({ bob: PARTI, carole: PARTI });
    expect(requetes).toHaveLength(3);
  }, 30_000);

  /** Le message d'un navigateur, qui répond « Maybe run » à chaque appel sans réponse. */
  async function ecrireDuNavigateur(
    s: Awaited<ReturnType<typeof seed>>,
    etatDesAppels: typeof etat,
  ) {
    const { messages } = await enregistres.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    });
    const reparee = messages.flatMap(({ toolCalls, ...message }): Message[] => [
      {
        ...message,
        ...(toolCalls
          ? {
              toolCalls: toolCalls.map(({ id, name, args }) => ({
                id,
                type: "function",
                function: { name, arguments: args },
              })),
            }
          : {}),
      } as Message,
      ...(toolCalls ?? []).map(({ id }) => ({
        id: randomUUID(),
        role: "tool" as const,
        toolCallId: id,
        content: MAYBE_RUN,
      })),
    ]);
    const runtime = mountCopilotRuntime(
      loadConfig(testEnvironment()),
      resolver,
      async () => ({ id: s.owner.id, name: "Alice" }),
      async () => s.owner,
      { runner, etatDesAppels },
    );
    return runtime.handler.fetch(
      new Request(`http://127.0.0.1/api/copilotkit/agent/${s.botId}/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          threadId: s.own.threadId,
          runId: randomUUID(),
          state: {},
          messages: [
            ...reparee,
            { id: randomUUID(), role: "user", content: "Où en es-tu ?" },
          ],
          tools: [],
          context: [],
          forwardedProps: {},
        } satisfies RunAgentInput),
      }),
    );
  }

  test("depuis le navigateur, qui répond « Maybe run » à chaque appel sans réponse", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    const reponse = await ecrireDuNavigateur(s, etat);
    expect(reponse.status).toBe(200);
    await reponse.text();
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({
      bob: PARTI,
      carole: WAITING_FOR_DECISION,
    });
    expect(envoyes()).toEqual(a("bob"));
    expect(await demandes(s.owner.id)).toHaveLength(2);
  }, 30_000);

  test("depuis le navigateur, base illisible : aucun tour, et la phrase d'une conversation illisible", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const reponse = await ecrireDuNavigateur(s, async () => {
      throw new Error("la base ne répond pas");
    });
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "thread_unavailable" });
    expect(requetes).toHaveLength(1);
  }, 30_000);

  test("l'écran lit le résultat d'une action faite, alors que le fil dit « attend votre réponse »", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await (await ecrireDuNavigateur(s, etat)).text();
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob"));
    const appels = [
      (await carteDe(s.owner.id, "bob")).action.toolCallId,
      (await carteDe(s.owner.id, "carole")).action.toolCallId,
    ] as const;
    const fil = await dansLeFil(s);
    expect(fil).toEqual([WAITING_FOR_DECISION, WAITING_FOR_DECISION]);

    expect(await lire(s.owner.id, s.own.threadId, appels)).toEqual({
      statut: 200,
      corps: {
        results: { [appels[0]]: PARTI, [appels[1]]: WAITING_FOR_DECISION },
      },
    });
    // Rien n'est écrit dans le fil.
    expect(await dansLeFil(s)).toEqual(fil);
    expect((await lire(s.owner.id, s.own.threadId, [])).statut).toBe(400);
  }, 30_000);

  test("un résultat n'est rendu qu'à la personne qui a répondu, tant que la conversation lui est ouverte", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    const appels = [(await carteDe(s.owner.id, "bob")).action.toolCallId];
    // La réponse pour une demande qui n'existe pas, à laquelle toutes les autres ressemblent.
    const rien = await lire(s.owner.id, s.own.threadId, ["inconnu"]);
    expect(rien).toEqual({ statut: 200, corps: { results: {} } });
    const lu = async () => lire(s.owner.id, s.own.threadId, appels);
    expect((await lu()).corps.results).toEqual({ [appels[0] ?? ""]: PARTI });

    const autre = await seed();
    expect(await lire(autre.owner.id, s.own.threadId, appels)).toEqual(rien);
    expect(await lire(s.owner.id, autre.own.threadId, appels)).toEqual(rien);
    // Un administrateur qui n'est pas dans la conversation, puis un autre membre qui y est.
    expect(
      await lire(autre.owner.id, s.own.threadId, appels, { role: "admin" }),
    ).toEqual(rien);
    await database
      .insert(channelMemberships)
      .values({ channelId: s.own.id, userId: autre.owner.id });
    expect(await lire(autre.owner.id, s.own.threadId, appels)).toEqual(rien);

    // Elle a d'autres conversations : elles n'ouvrent pas celle-ci quand elle est supprimée.
    await database
      .insert(channelMemberships)
      .values({ channelId: autre.own.id, userId: s.owner.id });
    await database.insert(channelThreads).values({
      channelId: autre.own.id,
      userId: s.owner.id,
      threadId: randomUUID(),
    });
    await database.insert(groupBotThreads).values({
      ownerUserId: s.owner.id,
      channelId: autre.own.id,
      agentId: autre.botId,
      threadId: randomUUID(),
    });
    // Supprimée, puis rétablie.
    const supprimee = (deletedAt: Date | null) =>
      database
        .update(channels)
        .set({ deletedAt })
        .where(eq(channels.id, s.own.id));
    await supprimee(new Date());
    expect(await lu()).toEqual(rien);
    await supprimee(null);
    expect((await lu()).corps.results).not.toEqual({});

    // Un groupe : chaque personne y a son fil avec chaque collègue IA, et le garde après son départ.
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, s.own.id));
    expect(await lu()).toEqual(rien);
    await database.insert(groupBotThreads).values({
      ownerUserId: s.owner.id,
      channelId: s.own.id,
      agentId: s.botId,
      threadId: s.own.threadId,
    });
    expect((await lu()).corps.results).toEqual({ [appels[0] ?? ""]: PARTI });
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, s.own.id),
          eq(channelMemberships.userId, s.owner.id),
        ),
      );
    expect(await lu()).toEqual(rien);
  }, 30_000);

  test("le texte rendu est celui que le fil recevra, mot pour mot", async () => {
    const s = await seed();
    ecrireA("bob", "carole", "ines");
    await demander(s, "Écris aux trois.");
    await repondre(s.owner.id, "bob", "allow_once");
    await repondre(s.owner.id, "carole", "deny");
    await toutReprendre();
    const appels = [
      (await carteDe(s.owner.id, "bob")).action.toolCallId,
      (await carteDe(s.owner.id, "carole")).action.toolCallId,
    ];
    const { corps } = await lire(s.owner.id, s.own.threadId, appels);
    expect(Object.keys(corps.results ?? {}).sort()).toEqual([...appels].sort());
    await repondre(s.owner.id, "ines", "deny");
    await toutReprendre();
    const { messages } = await enregistres.getThreadMessages({
      threadId: s.own.threadId,
      userId: s.owner.id,
    });
    for (const appel of appels)
      expect(
        messages
          .filter(
            (message) =>
              message.role === "tool" &&
              (message as { toolCallId?: string }).toolCallId === appel,
          )
          .map(({ content }) => content),
      ).toEqual([corps.results?.[appel]]);
  }, 30_000);
});

/**
 * L'instantané d'une reprise date de l'ouverture de sa carte. Ce que les autres cartes y disaient
 * d'elles-mêmes peut être faux quand il ressert.
 */
/**
 * Escouade (#1848) : la personne laisse une carte, écrit autre chose, puis y répond. Le modèle
 * programmé fait ce que la conversation qu'il reçoit lui dit de faire : sans courriel, il le demande ;
 * sans brouillon après une réponse à la carte ou sur une demande, il le prépare ; sinon il répond.
 */
describe("une carte répondue après un autre message", () => {
  type Message = ChatCompletionRequest["messages"][number];
  type Appel = { id: string; function: { name: string; arguments: string } };
  const appelsDe = (message: Message) =>
    (message as { tool_calls?: Appel[] }).tool_calls ?? [];
  const nomsDe = (request: ChatCompletionRequest | undefined) =>
    (request?.messages ?? []).flatMap((message) =>
      appelsDe(message).map(({ function: { name } }) => name),
    );
  const brouillon = {
    name: BROUILLON,
    arguments: JSON.stringify({
      to: [`bob@${DOMAINE}`],
      subject: "Ordre du jour",
      body: "À compléter.",
    }),
  };
  /** Ce que la personne et le modèle ont dit et fait, dans l'ordre où la requête le porte. */
  const recit = (request: ChatCompletionRequest | undefined) =>
    (request?.messages ?? []).flatMap((message) =>
      message.role === "user"
        ? [String(message.content)]
        : message.role === "assistant"
          ? [
              ...(message.content ? [String(message.content)] : []),
              ...appelsDe(message).map(({ function: { name } }) => name),
            ]
          : message.role === "tool"
            ? ["résultat"]
            : [],
    );
  const ordreDuFil = async (s: Tour) =>
    (
      await enregistres.getThreadMessages({
        threadId: s.own.threadId,
        userId: s.owner.id,
      })
    ).messages.map(({ role, content, toolCalls }) =>
      toolCalls?.length
        ? toolCalls.map(({ name }) => name).join()
        : role === "tool"
          ? "résultat"
          : content,
    );
  const PREMIER = "Écris à Bob, puis prépare l'ordre du jour.";
  const SECOND = "Et l'ordre du jour ?";
  function faireCeQuiManque(...noms: string[]) {
    script = (request) => {
      const faits = nomsDe(request);
      if (!faits.includes(ENVOI)) return { toolCalls: noms.map(courriel) };
      if (!faits.includes(BROUILLON)) return { toolCalls: [brouillon] };
      return { content: `Réponse ${requetes.length}` };
    };
  }

  test.each([
    { choix: "allow_once" as const, partis: a("bob"), dit: PARTI },
    { choix: "deny" as const, partis: [] as string[], dit: DECLINED_BY_PERSON },
  ])(
    "$choix : rien de ce qui a été fait entre-temps n'est refait",
    async ({ choix, partis, dit }) => {
      const s = await seed();
      faireCeQuiManque("bob");
      const debut = await brouillons();
      await demander(s, PREMIER);
      expect((await ecrire(s, SECOND)).replyText).toBe("Réponse 3");
      expect(await brouillons()).toBe(debut + 1);
      const avant = await ordreDuFil(s);

      await repondre(s.owner.id, "bob", choix);
      await toutReprendre();
      expect(envoyes()).toEqual(partis);
      expect(await brouillons()).toBe(debut + 1);
      expect(requetes).toHaveLength(4);
      expect(reponses).toEqual(["Réponse 4"]);
      expect(await demandes(s.owner.id)).toHaveLength(1);
      // Le modèle lit tout ce qui a été dit et fait, et la réponse à la carte en dernier.
      expect(recit(requetes[3])).toEqual([
        PREMIER,
        SECOND,
        BROUILLON,
        "résultat",
        "Réponse 3",
        ENVOI,
        "résultat",
      ]);
      expect(lu(requetes[3])).toMatchObject({ bob: dit });
      // Le fil garde son ordre : le résultat à la place de l'attente, la réponse à la fin.
      expect(await ordreDuFil(s)).toEqual([...avant, "Réponse 4"]);
    },
    30_000,
  );

  test.each([
    { quand: "le nouveau message a sa réponse", enCours: false },
    { quand: "le nouveau message attend encore la sienne", enCours: true },
  ])(
    "refusée quand $quand : elle n'est pas redemandée avant que la personne reparle",
    async ({ enCours }) => {
      const s = await seed();
      const pas: Pas[] = [
        { toolCalls: [courriel("bob")] },
        { content: "Il est midi." },
        // La reprise : le modèle insiste, lit le refus, et répond.
        { toolCalls: [courriel("bob")] },
        { content: "Je ne l'ai pas envoyé." },
        { toolCalls: [courriel("bob")] },
      ];
      let finir = () => {};
      const retenu = new Promise<void>((resolve) => {
        finir = resolve;
      });
      script = async () => {
        const n = requetes.length;
        if (n === 2 && enCours) await retenu;
        return pas[n - 1] ?? { content: "Fin." };
      };
      await demander(s, "Écris à Bob.");
      const second = ecrire(s, "Quelle heure est-il ?");
      if (enCours) while (requetes.length < 2) await Bun.sleep(5);
      else await second;
      const carte = await carteDe(s.owner.id, "bob");
      await createApprovalService(approvalStore, undefined, undefined, {
        parolesDepuis: createParolesDepuis(enregistres, runner),
      }).decide(s.owner.id, carte.id, "deny");
      finir();
      await second;
      await toutReprendre();
      expect(reponses).toEqual(["Je ne l'ai pas envoyé."]);
      expect(await demandes(s.owner.id)).toHaveLength(1);
      expect(requetes[3]?.messages.at(-1)?.content).toContain(
        DECLINED_BY_PERSON,
      );
      // Elle change d'avis, en l'écrivant : une nouvelle carte s'ouvre, et rien n'est parti.
      await demander(s, "Finalement, envoie-le.");
      expect(await demandes(s.owner.id)).toHaveLength(2);
      expect(envoyes()).toEqual([]);
    },
    30_000,
  );

  test("ce qui part est ce que la carte disait, même si le modèle a proposé une autre version depuis", async () => {
    const s = await seed();
    const autre = {
      name: ENVOI,
      arguments: JSON.stringify({
        to: [`bob@${DOMAINE}`],
        subject: "Réunion annulée",
        body: "Bonjour Bob, la réunion est annulée.",
      }),
    };
    script = () =>
      requetes.length === 1
        ? { toolCalls: [courriel("bob")] }
        : requetes.length === 2
          ? { toolCalls: [autre] }
          : { content: `Réponse ${requetes.length}` };
    await demander(s, "Écris à Bob.");
    await demander(s, "Dis-lui plutôt qu'elle est annulée.");
    const [premiere] = await demandes(s.owner.id);
    await approvalService.decide(s.owner.id, premiere?.id ?? "", "allow_once");
    await toutReprendre();
    expect(messagerie.recus).toHaveLength(1);
    expect(JSON.stringify(messagerie.recus)).toContain("jeudi");
    expect(JSON.stringify(messagerie.recus)).not.toContain("annul");
    // L'autre version attend toujours sa réponse, et le modèle le sait.
    expect((await demandes(s.owner.id)).map(({ status }) => status)).toEqual([
      "completed",
      "pending",
    ]);
    expect(JSON.stringify(requetes[2]?.messages)).toContain(
      "waiting for the person's decision",
    );
  }, 30_000);

  test("deux cartes d'un même message, répondues de part et d'autre du nouveau message", async () => {
    const s = await seed();
    faireCeQuiManque("bob", "carole");
    const debut = await brouillons();
    await demander(s, "Écris à Bob et à Carole, puis prépare l'ordre du jour.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    await ecrire(s, SECOND);
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect(await brouillons()).toBe(debut + 1);
    expect(reponses).toEqual(["Réponse 4"]);
    expect(recit(requetes[3]).slice(-4)).toEqual([
      ENVOI,
      ENVOI,
      "résultat",
      "résultat",
    ]);
  }, 30_000);

  test("deux cartes de deux messages : la seconde sait ce que la reprise de la première a fait", async () => {
    const s = await seed();
    script = (request) => {
      if (requetes.length === 1) return { toolCalls: [courriel("bob")] };
      if (requetes.length === 2) return { toolCalls: [courriel("carole")] };
      return nomsDe(request).includes(BROUILLON)
        ? { content: `Réponse ${requetes.length}` }
        : { toolCalls: [brouillon] };
    };
    const debut = await brouillons();
    await demander(s, PREMIER);
    await demander(s, "Écris aussi à Carole.");
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    expect(await brouillons()).toBe(debut + 1);
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect(await brouillons()).toBe(debut + 1);
    expect(reponses).toEqual(["Réponse 4", "Réponse 5"]);
  }, 30_000);

  test("une routine relancée entre-temps : la reprise finit son propre passage, avec sa liste", async () => {
    const s = await seed();
    const passage = (instruction: string) =>
      runTurn({
        ownerUserId: s.owner.id,
        routineId: `deux-cartes-${suite}`,
        agentId: s.botId,
        threadId: s.own.threadId,
        instruction,
        initiator: PERSON_INITIATOR,
      });
    script = () =>
      requetes.length === 1
        ? { toolCalls: [courriel("bob")] }
        : { content: `Réponse ${requetes.length}` };
    await passage("1. Écris à Bob.\n2. Écris à Carole.").catch(() => {});
    await passage("1. Résume la presse.\n2. Classe les courriels.");
    const enTete = ({ messages }: ChatCompletionRequest) =>
      messages
        .filter(({ role }) => role === "user")
        .map(({ content }) => JSON.stringify(content));
    const [seule] = enTete(requetes[0] as ChatCompletionRequest);
    // La reprise se sert d'un outil, puis ouvre une seconde carte.
    const passages = requetes.length;
    script = () =>
      requetes.length === passages + 1
        ? { toolCalls: [brouillon] }
        : requetes.length === passages + 2
          ? { toolCalls: [courriel("carole")] }
          : { content: `Réponse ${requetes.length}` };
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob", "carole"));
    const avecSaListe = enTete(requetes[1] as ChatCompletionRequest)[1] ?? "";
    // À chaque pas, la liste à clore est sous le premier passage, comme quand il a commencé, et sous
    // lui seul.
    expect(requetes.length).toBeGreaterThan(passages + 2);
    for (const requete of requetes.slice(passages)) {
      const [premier, second] = enTete(requete);
      expect(premier).toBe(seule as string);
      expect(second).toContain("Résume la presse");
      expect(second?.length).toBeLessThan(avecSaListe.length);
      expect(JSON.stringify(requete.messages)).not.toContain(
        "still open: 1. Résume",
      );
    }
  }, 30_000);

  test.each(["Quelle heure est-il ?", "/traduire Bonjour"])(
    "la compétence choisie avec la demande de la carte sert encore après « %s »",
    async (depuis) => {
      const s = await seed();
      faireCeQuiManque("bob");
      await demander(
        s,
        "/compte-rendu Écris à Bob, puis fais le compte rendu.",
      );
      await ecrire(s, depuis);
      const avant = requetes.length;
      await repondre(s.owner.id, "bob", "allow_once");
      await toutReprendre();
      expect(envoyes()).toEqual(a("bob"));
      const lues = JSON.stringify(requetes.slice(avant));
      expect(lues).toContain("Méthode de compte-rendu.");
      expect(lues).not.toContain("Méthode de traduire.");
    },
    30_000,
  );

  test("un fil illisible n'empêche pas de refuser", async () => {
    const s = await seed();
    faireCeQuiManque("bob");
    await demander(s, PREMIER);
    const carte = await carteDe(s.owner.id, "bob");
    const service = createApprovalService(approvalStore, undefined, undefined, {
      parolesDepuis: async () => {
        throw new Error("fil illisible");
      },
    });
    expect(await service.decide(s.owner.id, carte.id, "deny")).toMatchObject({
      decision: "deny",
    });
    await toutReprendre();
    expect(envoyes()).toEqual([]);
  }, 30_000);

  test("un objectif ou une connexion, repris par le même tour, lisent aussi la suite du fil", async () => {
    const s = await seed();
    faireCeQuiManque("bob");
    await demander(s, PREMIER);
    await ecrire(s, SECOND);
    const { continuation } = (await carteDe(s.owner.id, "bob")).action;
    if (!continuation) throw new Error("La carte n'a pas de suite.");
    const { replyText } = await runTurn({
      ownerUserId: s.owner.id,
      routineId: `deux-cartes-${suite}`,
      agentId: s.botId,
      threadId: s.own.threadId,
      instruction: "",
      initiator: PERSON_INITIATOR,
      continuation: {
        snapshot: continuation,
        result: { content: "Connecté." },
        messageId: randomUUID(),
      },
    });
    expect(replyText).toBe("Réponse 4");
    expect(recit(requetes[3]).slice(-3)).toEqual([
      "Réponse 3",
      ENVOI,
      "résultat",
    ]);
  }, 30_000);

  test("le tour du nouveau message est encore en cours : la reprise l'attend, et lit ce qu'il a fait", async () => {
    const s = await seed();
    faireCeQuiManque("bob");
    const normal = script;
    let finir = () => {};
    const retenu = new Promise<void>((resolve) => {
      finir = resolve;
    });
    let demarre = () => {};
    const parti = new Promise<void>((resolve) => {
      demarre = resolve;
    });
    script = async (request) => {
      if (requetes.length === 2) {
        demarre();
        await retenu;
      }
      return normal(request);
    };
    const debut = await brouillons();
    await demander(s, PREMIER);
    const second = ecrire(s, SECOND);
    await parti;
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob"));
    expect(requetes).toHaveLength(2);
    finir();
    await second;
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob"));
    expect(await brouillons()).toBe(debut + 1);
    expect(recit(requetes.at(-1))).toContain(SECOND);
  }, 30_000);

  test("un tour finit entre la lecture du fil et la prise du verrou : la reprise relit", async () => {
    const s = await seed();
    faireCeQuiManque("bob");
    const debut = await brouillons();
    await demander(s, PREMIER);
    await repondre(s.owner.id, "bob", "allow_once");
    let glisse = false;
    const tick = serveur("course", {
      approvalContinuationRunner: tourSur({
        ...platform,
        getThreadMessages: async (qui) => {
          const lus = await platform.getThreadMessages(qui);
          if (!glisse) {
            glisse = true;
            await ecrire(s, SECOND);
          }
          return lus;
        },
      }),
    });
    await toutReprendre(tick);
    expect(envoyes()).toEqual(a("bob"));
    expect(await brouillons()).toBe(debut + 1);
    expect(recit(requetes.at(-1))).toContain(SECOND);
    // Sa réponse à elle, pas celle du tour qui vient de finir.
    expect(reponses).toEqual([`Réponse ${requetes.length}`]);
  }, 30_000);

  test("une reprise tardive qui échoue puis réessaie ne double ni l'action ni son résultat", async () => {
    const s = await seed();
    faireCeQuiManque("bob");
    const debut = await brouillons();
    await demander(s, PREMIER);
    await ecrire(s, SECOND);
    let echecs = 0;
    const tick = serveur("echec", {
      approvalContinuationRunner: async (tour) => {
        const rendu = await runTurn(tour);
        if (echecs++ === 0) throw new Error("coupé après la réponse");
        return rendu;
      },
    });
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre(tick);
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(eq(workItems.kind, "approval.resume"));
    await toutReprendre(tick);
    expect(echecs).toBe(2);
    expect(envoyes()).toEqual(a("bob"));
    expect(await brouillons()).toBe(debut + 1);
    expect(
      (await ordreDuFil(s)).filter((ligne) => ligne === "résultat"),
    ).toHaveLength(2);
  }, 30_000);
});

describe("un tour qui repart d'un instantané", () => {
  test("deux cartes de deux messages : un courriel parti n'est pas dit « rien n'a été fait »", async () => {
    const s = await seed();
    script = (request) => {
      const demande = request.messages.findLast(({ role }) => role === "user");
      const lus = request.messages.some(({ role }) => role === "tool")
        ? Object.keys(lu(request))
        : [];
      const nom = String(demande?.content).includes("Carole")
        ? "carole"
        : "bob";
      return lus.includes(nom)
        ? { content: `Réponse ${requetes.length}` }
        : { toolCalls: [courriel(nom)] };
    };
    await demander(s, "Écris à Bob.");
    await demander(s, "Écris aussi à Carole.");
    expect(lu(requetes[1])).toEqual({ bob: WAITING_FOR_DECISION });
    await repondre(s.owner.id, "bob", "allow_once");
    await toutReprendre();
    await repondre(s.owner.id, "carole", "allow_once");
    await toutReprendre();
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect(lu(requetes.at(-1))).toEqual({ bob: PARTI, carole: PARTI });
  }, 30_000);

  test("une carte à côté d'une autre attente, une connexion : lue « attend », pas « peut-être faite »", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    // Le second appel tient la place d'une connexion demandée à l'ordinateur : sa reprise ne passe pas
    // par les validations (`passwords/resume-sweep.ts`), et apporte sa propre réponse.
    const snapshot = (await carteDe(s.owner.id, "carole")).action.continuation;
    if (!snapshot) throw new Error("La carte n'a pas d'instantané.");
    const { replyText } = await runTurn({
      ownerUserId: s.owner.id,
      routineId: "sign-in",
      agentId: s.botId,
      threadId: s.own.threadId,
      instruction: "",
      initiator: PERSON_INITIATOR,
      continuation: {
        snapshot,
        result: { content: "The person signed in." },
        messageId: randomUUID(),
      },
    });
    expect(replyText).toBe("Réponse 2");
    expect(lu(requetes[1])).toEqual({
      bob: WAITING_FOR_DECISION,
      carole: "The person signed in.",
    });
    expect(await demandes(s.owner.id)).toHaveLength(2);
    expect(envoyes()).toEqual([]);
  }, 30_000);

  test("une écriture Grist que la dernière carte ne connaissait pas y entre masquée", async () => {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const grist = await carteDe(s.owner.id, "bob");
    const derniere = await carteDe(s.owner.id, "carole");
    const avec = (
      { action }: typeof grist,
      change: (appel: ToolCall) => ToolCall[],
    ) => {
      if (!action.continuation) throw new Error("La carte n'a pas de suite.");
      return {
        ...action.continuation,
        messages: action.continuation.messages.map((message) =>
          message.role === "assistant" && message.toolCalls
            ? { ...message, toolCalls: message.toolCalls.flatMap(change) }
            : message,
        ),
      };
    };
    await database
      .update(approvalRequests)
      .set({
        status: "completed",
        result: { content: "Cellules privées." },
        action: {
          ...grist.action,
          toolRef: GRIST_UPDATE,
          continuation: {
            ...avec(grist, (appel) =>
              appel.id === grist.toolCallId
                ? [
                    {
                      ...appel,
                      function: {
                        name: GRIST_UPDATE_TOOL,
                        arguments: '{"valeur":"Salaire 1234"}',
                      },
                    },
                  ]
                : [appel],
            ),
            toolName: GRIST_UPDATE_TOOL,
          },
        },
      })
      .where(eq(approvalRequests.id, grist.id));
    await database
      .update(approvalRequests)
      .set({
        status: "consumed",
        result: { content: "Envoyé." },
        action: {
          ...derniere.action,
          continuation: avec(derniere, (appel) =>
            appel.id === grist.toolCallId ? [] : [appel],
          ),
        },
      })
      .where(eq(approvalRequests.id, derniere.id));
    const suites: Message[][] = [];
    await approvalService.resume(s.owner.id, derniere.id, {
      validate: async (action) => action,
      execute: async () => {
        throw new Error("L'action est déjà faite.");
      },
      continue: async ({ continuation }) => {
        suites.push(continuation.messages);
      },
    });
    expect(suites).toHaveLength(1);
    const ecrit = JSON.stringify(suites[0]);
    expect(ecrit).toContain(grist.toolCallId);
    expect(ecrit).not.toContain("1234");
    expect(ecrit).not.toContain("Cellules privées");
  }, 30_000);
});

describe("ce qui attendait la carte répondue en premier", () => {
  /** Deux cartes ouvertes, la première répondue tenant l'attente de la conversation. */
  async function deuxCartes() {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    return {
      ...s,
      bob: await carteDe(s.owner.id, "bob"),
      carole: await carteDe(s.owner.id, "carole"),
    };
  }

  /** Une routine dont le passage attend cette carte. Rend de quoi relire le passage. */
  async function routineQuiAttend(
    s: Awaited<ReturnType<typeof deuxCartes>>,
    carte: { id: string },
  ) {
    const routineId = `deux-cartes-${suite}-${randomUUID()}`;
    await database.insert(routines).values({
      id: routineId,
      ownerUserId: s.owner.id,
      agentId: s.botId,
      channelId: s.own.id,
      instruction: "Écris à Bob et à Carole chaque lundi.",
      cron: "0 9 * * 1",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
    const id = randomUUID();
    await database.insert(routineRuns).values({
      id,
      routineId,
      status: "waiting",
      waiting: { kind: "approval", approvalId: carte.id, requestId: carte.id },
    });
    return async () =>
      (
        await database.select().from(routineRuns).where(eq(routineRuns.id, id))
      )[0];
  }

  test("une routine : elle attend la seconde carte, puis réussit", async () => {
    const s = await deuxCartes();
    const passage = await routineQuiAttend(s, s.bob);
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre();
    expect(await passage()).toMatchObject({
      status: "waiting",
      waiting: { approvalId: s.carole.id, requestId: s.carole.id },
    });
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre();
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
    });
    expect(requetes).toHaveLength(2);
  }, 30_000);

  /*
   * Escouade (#2181) : LE MODÈLE NE RÉPOND PLUS. Tous les essais échouent, et l'abandon aussi, qui
   * passe par lui. Hors d'un groupe, la reprise restait prise un quart d'heure, sans un mot.
   */
  const DIFFICULTES =
    "Your model provider is having problems right now. Wait a few minutes, then try again.";
  const TROP_LONGUE =
    "Your model provider turned down the request because this conversation is too long for the model. Start a new conversation, then try again.";
  test.each([
    {
      cas: "le fournisseur en panne",
      panne: DIFFICULTES,
      fin: AVIS_DE_PANNE,
      dit: "Je n'ai pas pu continuer après votre décision. Le fournisseur du modèle rencontre des difficultés en ce moment. Attendez quelques minutes, puis réessayez. Les 2 actions que vous avez autorisées pour cette demande sont faites : ne les redemandez pas. La suite a pu être faite en partie. Pour que je reprenne, écrivez « Continuez. »",
    },
    {
      cas: "la conversation trop longue, sans geste pour la reprendre",
      panne: TROP_LONGUE,
      fin: ":panne-close",
      dit: "Je n'ai pas pu continuer après votre décision. Le fournisseur du modèle a refusé la demande : cette conversation est trop longue pour le modèle. Commencez une nouvelle conversation, puis réessayez. Les 2 actions que vous avez autorisées pour cette demande sont faites : ne les redemandez pas. La suite a pu être faite en partie.",
    },
  ])(
    "$cas à chaque essai : la conversation le dit tout de suite, la routine finit en échec",
    async ({ panne, fin, dit }) => {
      const s = await deuxCartes();
      const passage = await routineQuiAttend(s, s.bob);
      const tick = serveur("panne-hors-groupe", {
        approvalContinuationRunner: async () => {
          throw new Error(panne);
        },
        recordDeadlineLine: (ligne) => runner.recordDeadlineLine(ligne),
        sourceForCoordinationRun: async () =>
          ({ channelId: s.own.id }) as never,
      });
      await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
      await toutReprendre(tick);
      await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
      for (let essai = 0; essai < DEFAULT_MAX_ATTEMPTS; essai += 1) {
        await database
          .update(workItems)
          .set({ runAt: new Date("1980-01-01T00:00:00Z") })
          .where(eq(workItems.key, s.carole.id));
        await tick();
      }
      const [reprise] = await database
        .select()
        .from(workItems)
        .where(eq(workItems.key, s.carole.id));
      expect(reprise?.finishedAt).not.toBeNull();
      expect(reponses).toEqual([dit]);
      const [fil] = await database
        .select()
        .from(localThreads)
        .where(eq(localThreads.id, s.own.threadId));
      expect(fil?.messages.at(-1)).toMatchObject({
        id: `approval:${s.carole.id}${fin}`,
        role: "assistant",
        content: dit,
      });
      expect(await passage()).toMatchObject({
        status: "failed",
        waiting: null,
        error: panne,
      });
      expect(envoyes()).toEqual(a("bob", "carole"));
      expect((await carteDe(s.owner.id, "carole")).status).toBe("completed");
      // Rien ne la reprend : ni action, ni second avis.
      await toutReprendre();
      expect(reponses).toEqual([dit]);
      expect(envoyes()).toEqual(a("bob", "carole"));
    },
    30_000,
  );

  test("la phrase d'une panne : ce qui est fait, ce qui est à vérifier, et toujours ce que la suite a pu faire", () => {
    const phrase = (faites: number, ...aVerifier: string[]) =>
      phraseDePanne({
        panne: "boom: select 1",
        faites,
        aVerifier,
        nonFaites: [],
      })
        .replace(
          "Je n'ai pas pu continuer après votre décision. Une erreur m'a arrêté à chaque essai. ",
          "",
        )
        .replace(
          " La suite a pu être faite en partie. Pour que je reprenne, écrivez « Continuez. »",
          "",
        );
    expect(phrase(1)).toBe(
      "L'action que vous avez autorisée est faite : ne la redemandez pas.",
    );
    expect(phrase(3, "envoyer un courriel")).toBe(
      "Les 3 actions que vous avez autorisées pour cette demande sont faites : ne les redemandez pas. Peut-être faite, à vérifier avant de la redemander : envoyer un courriel.",
    );
    expect(phrase(0, "a", "b", "c", "d", "e")).toBe(
      "Peut-être faite, à vérifier avant de la redemander : a ; b ; c ; et 2 de plus.",
    );
    // Tout refusé : le tour repris a pu agir quand même.
    expect(
      phraseDePanne({
        panne: "boom",
        faites: 0,
        aVerifier: [],
        nonFaites: [],
      }),
    ).toBe(
      "Je n'ai pas pu continuer après votre décision. Une erreur m'a arrêté à chaque essai. La suite a pu être faite en partie. Pour que je reprenne, écrivez « Continuez. »",
    );
  });

  test("le modèle en panne : l'avis nomme l'action au résultat inconnu, pas la dernière carte", async () => {
    const s = await deuxCartes();
    const dansLeFil: string[] = [];
    const tick = serveur("panne-a-verifier", {
      recordDeadlineLine: async ({ text }) => {
        dansLeFil.push(text);
      },
      approvalContinuationRunner: async () => {
        throw new Error(DIFFICULTES);
      },
      sourceForCoordinationRun: async () => ({ channelId: s.own.id }) as never,
    });
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre(tick);
    await database
      .update(approvalRequests)
      .set({
        result: { content: OUTCOME_UNKNOWN, error: OUTCOME_UNKNOWN },
        // Un dépôt : lui seul porte un nom de document.
        action: {
          ...s.bob.action,
          toolRef: "lasuite-drive/upload_file",
          scope: "lasuite-drive",
          args: { filename: "copie-3.md", name: "copie-3.md" },
        },
      })
      .where(eq(approvalRequests.id, s.bob.id));
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    for (let essai = 0; essai < DEFAULT_MAX_ATTEMPTS; essai += 1) {
      await database
        .update(workItems)
        .set({ runAt: new Date("1980-01-01T00:00:00Z") })
        .where(eq(workItems.key, s.carole.id));
      await tick();
    }
    expect(dansLeFil).toHaveLength(1);
    expect(dansLeFil[0]).toContain(
      "Une des actions que vous avez autorisées est faite : ne la redemandez pas. Peut-être faite, à vérifier avant de la redemander : déposer un fichier dans Fichiers, « copie-3.md ». La suite",
    );
    // Slack, un téléphone et l'aperçu : le nom du document n'y va pas.
    expect(reponses).toHaveLength(1);
    expect(reponses[0]).toContain(
      "à vérifier avant de la redemander : 1 action, nommée dans la conversation. La suite",
    );
    expect(reponses[0]).not.toContain("copie-3");
  }, 30_000);

  /** Une boucle des reprises dont le modèle ne répond plus, et ce qu'elle écrit dans le fil. */
  function reprisesEnPanne(s: Awaited<ReturnType<typeof deuxCartes>>) {
    const dansLeFil: string[] = [];
    const tick = serveur("panne-bilan", {
      approvalContinuationRunner: async () => {
        throw new Error(DIFFICULTES);
      },
      recordDeadlineLine: async ({ text }) => {
        dansLeFil.push(text);
      },
      sourceForCoordinationRun: async () => ({ channelId: s.own.id }) as never,
    });
    return {
      dansLeFil,
      tick,
      cinqEssais: async (carte: string) => {
        for (let essai = 0; essai < DEFAULT_MAX_ATTEMPTS; essai += 1) {
          await database
            .update(workItems)
            .set({ runAt: new Date("1980-01-01T00:00:00Z") })
            .where(eq(workItems.key, carte));
          await tick();
        }
      },
    };
  }

  test.each([
    {
      cas: "un accès retiré avant l'envoi",
      retirer: (s: Awaited<ReturnType<typeof deuxCartes>>) =>
        database.delete(pluginGrants).where(eq(pluginGrants.agentId, s.botId)),
    },
    {
      // L'accord a servi, et le reçu dit que rien n'est parti.
      cas: "un mot de passe de messagerie retiré",
      retirer: (s: Awaited<ReturnType<typeof deuxCartes>>) =>
        database
          .delete(credentials)
          .where(
            and(
              eq(credentials.provider, COFFRE_MESSAGERIE.provider),
              eq(credentials.keyId, s.owner.id),
            ),
          ),
    },
  ])(
    "le modèle en panne, $cas : le courriel non envoyé est dit « pas faite », pas à vérifier",
    async ({ retirer }) => {
      const s = await deuxCartes();
      const { tick, dansLeFil, cinqEssais } = reprisesEnPanne(s);
      await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
      await toutReprendre(tick);
      await retirer(s);
      await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
      await cinqEssais(s.carole.id);
      expect(envoyes()).toEqual(a("bob"));
      expect(dansLeFil).toHaveLength(1);
      expect(dansLeFil[0]).toContain(
        "Une des actions que vous avez autorisées est faite : ne la redemandez pas. Pas faite, malgré votre accord : ",
      );
      expect(dansLeFil[0]).not.toContain("à vérifier");
    },
    30_000,
  );

  test("le modèle en panne : un courriel refusé, puis redemandé et parti, n'est plus dit « pas fait »", async () => {
    const s = await deuxCartes();
    // L'adresse d'expédition change : l'accord donné à Bob ne vaut plus, et le courriel est redemandé.
    await poserAccesMessagerie(
      { encryptionKey: KEY, store: credentialStore, auditStore },
      s.owner.id,
      {
        identifiant: IDENTIFIANT,
        motDePasse: MOT_DE_PASSE,
        adresse: `autre@${DOMAINE}`,
      },
    );
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await approvalService.decide(s.owner.id, s.carole.id, "deny");
    let redemande = false;
    script = () => {
      if (redemande) return { content: "J'attends votre réponse." };
      redemande = true;
      return { toolCalls: [courriel("bob")] };
    };
    await toutReprendre();
    const seconde = (await demandes(s.owner.id)).find(
      ({ id, status }) => id !== s.bob.id && status === "pending",
    );
    if (!seconde) throw new Error("Le courriel n'a pas été redemandé.");
    expect(envoyes()).toEqual([]);
    const { dansLeFil, cinqEssais } = reprisesEnPanne(s);
    await approvalService.decide(s.owner.id, seconde.id, "allow_once");
    await cinqEssais(seconde.id);
    expect(envoyes()).toEqual(a("bob"));
    expect(dansLeFil).toHaveLength(1);
    expect(dansLeFil[0]).toContain(
      "L'action que vous avez autorisée est faite : ne la redemandez pas. La suite",
    );
  }, 30_000);

  test("le modèle en panne : une ligne Grist changée entre-temps, puis redemandée et faite, non plus", async () => {
    const s = await deuxCartes();
    const [bob] = await database
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, s.bob.id));
    if (!bob) throw new Error("La carte a disparu.");
    const ligne = (avant: string) => ({
      ...bob.action,
      toolRef: GRIST_UPDATE,
      args: {
        table: "Budget",
        updates: [{ id: 1, values: { Montant: 10 } }],
        verification: { avant },
      },
    });
    const conflit = {
      status: "completed" as const,
      decision: "allow_once" as const,
      consumedAt: new Date(),
      result: {
        content: "Non fait.",
        error: "Non fait.",
        gristUpdate: "conflict" as const,
      },
    };
    const deja = (
      toolCallId: string,
      action: typeof bob.action,
      ms: number,
    ) => ({
      ...bob,
      ...conflit,
      id: randomUUID(),
      toolCallId,
      actionDigest: toolCallId,
      action,
      createdAt: new Date(bob.createdAt.getTime() - ms),
    });
    await database.insert(approvalRequests).values([
      deja("premiere", ligne("1"), 3_000),
      {
        ...deja("refaite", ligne("2"), 2_000),
        result: { content: "Fait.", gristUpdate: "confirmed" as const },
      },
    ]);
    const { dansLeFil, cinqEssais } = reprisesEnPanne(s);
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await cinqEssais(s.carole.id);
    await cinqEssais(s.bob.id);
    expect(dansLeFil.at(-1)).toContain(
      "Les 3 actions que vous avez autorisées",
    );
    expect(dansLeFil.at(-1)).not.toContain("Pas faite");
  }, 30_000);

  test.each([
    {
      cas: "deux clics sur deux éléments",
      toolRef: "computer_click",
      un: { args: { ref: "e1", snapshotId: 1 }, target: { name: "Publier A" } },
      deux: {
        args: { ref: "e1", snapshotId: 1 },
        target: { name: "Supprimer B" },
      },
    },
    {
      cas: "deux branches d'une même application",
      toolRef: "depot/fusionner",
      un: { args: { ref: "branche-a" }, target: null },
      deux: { args: { ref: "branche-b" }, target: null },
    },
  ])(
    "le modèle en panne, $cas : l'une faite ne cache pas l'autre, pas faite",
    async ({ toolRef, un, deux }) => {
      const s = await deuxCartes();
      const [bob] = await database
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, s.bob.id));
      if (!bob) throw new Error("La carte a disparu.");
      const refus = "Not done: the target has changed.";
      const deja = (
        toolCallId: string,
        vise: { args: unknown; target: unknown },
        ms: number,
      ) => ({
        ...bob,
        id: randomUUID(),
        toolCallId,
        actionDigest: toolCallId,
        action: { ...bob.action, toolRef, ...vise },
        status: "completed" as const,
        decision: "allow_once" as const,
        createdAt: new Date(bob.createdAt.getTime() - ms),
      });
      await database.insert(approvalRequests).values([
        {
          ...deja("premier", un, 3_000),
          result: { content: refus, error: refus },
        },
        {
          ...deja("second", deux, 2_000),
          consumedAt: new Date(),
          result: { content: '{"ok":true}' },
        },
      ]);
      const { dansLeFil, cinqEssais } = reprisesEnPanne(s);
      await approvalService.decide(s.owner.id, s.carole.id, "deny");
      await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
      await cinqEssais(s.carole.id);
      await cinqEssais(s.bob.id);
      expect(dansLeFil.at(-1)).toContain("Les 2 actions que vous avez");
      expect(dansLeFil.at(-1)).toContain("Pas faite, malgré votre accord : ");
    },
    30_000,
  );

  const conversationsDeGroupe = (
    options: Partial<Parameters<typeof createGroupConversations>[0]> = {},
  ) =>
    createGroupConversations({
      ecart: async () => null,
      store: createGroupStore(database, randomUUID),
      queue,
      owner: `deux-cartes-${suite}`,
      roster: async () => [],
      runTurn,
      caps: { maxDepth: 1, maxPerRun: 1 },
      mayAddress: async () => false,
      auditStore,
      ...options,
    });

  /**
   * Un serveur à services : la carte de Carole y est une écriture Grist, dont la conversation garde
   * ou perd l'organisation. `acces` rend les organisations à chaque lecture.
   */
  async function avecUneCarteGrist(
    acces: GristOrganizationsOf,
    organisation = "organisation",
  ) {
    const s = await deuxCartes();
    const { continuation } = s.carole.action;
    if (!continuation) throw new Error("La carte n'a pas de suite.");
    await database
      .update(approvalRequests)
      .set({
        action: {
          ...s.carole.action,
          toolRef: GRIST_UPDATE,
          gristOrganizationId: organisation,
          continuation: { ...continuation, toolName: GRIST_UPDATE_TOOL },
        },
      })
      .where(eq(approvalRequests.id, s.carole.id));
    // Comme sur une instance à services : ailleurs, `decide` refuse toute carte Grist, même visible.
    const magasin = createApprovalStore(database, {
      gristOrganizationsOf: acces,
      servicesEnabled: true,
    });
    const etatDuService = createEtatDesAppels(database, acces);
    const service = createApprovalService(magasin, undefined, undefined, {
      gristOrganizationsOf: acces,
      resultatsDuFil: createResultatsDuFil(database, etatDuService),
    });
    return {
      ...s,
      magasin,
      service,
      tick: serveur("services", {
        approvalService: service,
        approvalContinuationRunner: tourSur(
          filsAvecEtat(enregistres, etatDuService),
        ),
      }),
      etat: etatDuService,
    };
  }

  test("une carte Grist que la personne ne voit plus ne retient pas le tour, ni la routine qui l'attend", async () => {
    const s = await avecUneCarteGrist(async () => []);
    const passage = await routineQuiAttend(s, s.bob);
    // La boîte ne la montre plus, et aucune réponse n'est reçue.
    await expect(
      s.service.decide(s.owner.id, s.carole.id, "deny"),
    ).rejects.toThrow("no longer available for approval");
    const lue = await s.etat(
      { ownerUserId: s.owner.id, threadId: s.own.threadId },
      s.carole.action.continuation?.messages ?? [],
    );
    expect(JSON.stringify(lue)).toContain(CARD_UNAVAILABLE);

    await s.service.decide(s.owner.id, s.bob.id, "allow_once");
    expect(
      await s.magasin.tour?.autreCarteEnAttente(s.owner.id, s.bob.id),
    ).toBe(false);
    await toutReprendre(s.tick);
    expect(envoyes()).toEqual(a("bob"));
    expect(requetes).toHaveLength(2);
    expect(lu(requetes[1])).toEqual({ bob: PARTI, carole: CARD_UNAVAILABLE });
    expect(reponses).toEqual(["Réponse 2"]);
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
    });
  }, 30_000);

  test("une écriture Grist faite : son résultat reste sur sa carte, que l'accès soit gardé ou perdu", async () => {
    let acces: string[] = ["organisation"];
    const s = await avecUneCarteGrist(async () => acces);
    const SECRET = "Ligne 12 : 35,25";
    await database
      .update(approvalRequests)
      .set({
        status: "completed",
        decision: "allow_once",
        consumedAt: new Date(),
        result: { content: SECRET },
      })
      .where(eq(approvalRequests.id, s.carole.id));
    const lue = () =>
      s.service.results(s.owner.id, s.own.threadId, [
        s.carole.action.toolCallId,
      ]);
    // Le masque du fil, dans les deux cas : sans l'accès, rien de plus n'est dit.
    const masquee = { [s.carole.action.toolCallId]: RECU_GRIST_MASQUE };
    expect(await lue()).toEqual(masquee);
    acces = [];
    expect(await lue()).toEqual(masquee);
  }, 30_000);

  test("une lecture Grist faite : l'écran dit qu'elle est autorisée, et le fil donne son résultat à la reprise", async () => {
    const s = await deuxCartes();
    const LUE = "Ligne 12 : 35,25";
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre();
    const poser = (ref: string, result: { content: string } | null) =>
      database
        .update(approvalRequests)
        .set({ action: { ...s.carole.action, toolRef: ref }, result })
        .where(eq(approvalRequests.id, s.carole.id));
    const lue = async () =>
      (await lire(s.owner.id, s.own.threadId, [s.carole.action.toolCallId]))
        .corps.results;
    await poser(s.carole.action.toolRef, { content: LUE });
    expect(await lue()).toEqual({ [s.carole.action.toolCallId]: LUE });
    // Sans résultat, rien n'est à cacher : l'écran dit ce que le serveur sait.
    await poser("grist/query_records", null);
    expect(await lue()).toEqual({
      [s.carole.action.toolCallId]: OUTCOME_UNKNOWN,
    });
    await poser("grist/query_records", { content: LUE });
    expect(await lue()).toEqual({});
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre();
    expect(await dansLeFil(s)).toContain(LUE);
  }, 30_000);

  /**
   * Le vrai lecteur des accès, et le vrai refus : dans un groupe d'un service que la personne a quitté,
   * il ne rend pas une liste vide, il refuse.
   */
  test("un groupe en lecture seule : la carte Grist ne retient pas le tour, et la ligne du groupe se clôt", async () => {
    const SERVICE = "Finances";
    const environnement = {
      LASUITE_GRIST_URL: "https://grist.example.test",
      LASUITE_GRIST_ORG: undefined,
      LASUITE_GRIST_API_KEY: undefined,
      LASUITE_GRIST_SERVICES: JSON.stringify({
        services: [
          {
            service: SERVICE,
            organisation: "finances",
            variableCle: "LASUITE_GRIST_CLE_FINANCES",
          },
        ],
      }),
      OPENBOT_SERVICES: SERVICE,
      LASUITE_GRIST_CLE_FINANCES: `cle-${"0".repeat(36)}`,
    };
    const precedent = Object.keys(environnement).map(
      (nom) => [nom, process.env[nom]] as const,
    );
    const poser = (
      valeurs: Iterable<readonly [string, string | undefined]>,
    ) => {
      for (const [nom, valeur] of valeurs)
        if (valeur === undefined) delete process.env[nom];
        else process.env[nom] = valeur;
    };
    poser(Object.entries(environnement));
    try {
      const { gristOrganizationsOf } = createPluginStore({
        brokerProvider: "composio",
        database,
        auditStore,
        credentials: credentialStore,
        encryptionKey: KEY,
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        declaredSourceServices: [SERVICE],
        sourceGroupOfThread: groupScopeForThread(database, [SERVICE]),
        sourceServicesOf: async () => [],
      });
      const s = await avecUneCarteGrist(
        gristOrganizationsOf,
        gristOrganizationId({
          origin: environnement.LASUITE_GRIST_URL,
          org: "finances",
        } as Parameters<typeof gristOrganizationId>[0]),
      );
      const groupes = (services: string[]) =>
        database
          .update(users)
          .set({ groups: services })
          .where(eq(users.id, s.owner.id));
      await database
        .update(channels)
        .set({ service: SERVICE })
        .where(eq(channels.id, s.own.id));
      await database.insert(groupBotThreads).values({
        ownerUserId: s.owner.id,
        channelId: s.own.id,
        agentId: s.botId,
        threadId: s.own.threadId,
      });
      const ligne = `${randomUUID()}:${s.botId}`;
      await database.insert(groupMessages).values({
        id: ligne,
        channelId: s.own.id,
        ownerUserId: s.owner.id,
        agentId: s.botId,
        threadId: s.own.threadId,
        text: "",
        status: "waiting",
        details: {
          kind: "approval",
          approvalId: s.bob.id,
          requestId: s.bob.id,
        },
      });
      const vues = async () =>
        (await s.service.inbox(s.owner.id)).requests.map(({ id }) => id);

      await groupes([SERVICE]);
      expect(await vues()).toContain(s.carole.id);
      await groupes([]);
      await expect(
        gristOrganizationsOf(s.owner.id, s.own.threadId),
      ).rejects.toBeInstanceOf(PluginRefusedError);
      expect(await vues()).toEqual([s.bob.id]);

      const tick = serveur("lecture-seule", {
        approvalService: s.service,
        approvalContinuationRunner: tourSur(filsAvecEtat(enregistres, s.etat)),
        groupConversations: conversationsDeGroupe(),
      });
      await s.service.decide(s.owner.id, s.bob.id, "allow_once");
      await tick();
      expect(envoyes()).toEqual(a("bob"));
      expect((await approvalStore.get(s.owner.id, s.bob.id)).status).toBe(
        "completed",
      );
      const [close] = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.id, ligne));
      expect(close?.status).not.toBe("waiting");
      expect(close?.text).not.toBe("");
    } finally {
      poser(precedent);
    }
  }, 30_000);

  test("une carte Grist encore visible, ou dont l'accès ne se lit pas, retient le tour", async () => {
    let panne = false;
    const s = await avecUneCarteGrist(async () => {
      if (panne) throw new Error("la base ne répond pas");
      return ["organisation"];
    });
    await s.service.decide(s.owner.id, s.bob.id, "allow_once");
    panne = true;
    await s.tick();
    // L'action est faite, sa suite sera reprise : rien n'est dit perdu sur une lecture en panne.
    expect(envoyes()).toEqual(a("bob"));
    expect(requetes).toHaveLength(1);
    expect((await approvalStore.get(s.owner.id, s.bob.id)).status).toBe(
      "consumed",
    );
    panne = false;
    await database
      .update(workItems)
      .set({ runAt: sql`now()` })
      .where(eq(workItems.key, s.bob.id));
    await toutReprendre(s.tick);
    expect(requetes).toHaveLength(1);
    expect(envoyes()).toEqual(a("bob"));
    expect((await approvalStore.get(s.owner.id, s.bob.id)).status).toBe(
      "completed",
    );
    const lue = await s.etat(
      { ownerUserId: s.owner.id, threadId: s.own.threadId },
      s.carole.action.continuation?.messages ?? [],
    );
    expect(JSON.stringify(lue)).toContain(WAITING_FOR_DECISION);
    // Le même refus, sur la même carte, est reçu : c'est l'accès perdu qui ferme celle du test d'avant.
    expect(
      (await s.service.decide(s.owner.id, s.carole.id, "deny")).status,
    ).toBe("denied");
  }, 30_000);

  test("une routine dont l'attente s'écrit après la première réponse finit aussi", async () => {
    const s = await deuxCartes();
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre();
    const passage = await routineQuiAttend(s, s.bob);
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre();
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
    });
  }, 30_000);

  test("une personne écartée entre les deux : rien ne part, et la routine est sautée", async () => {
    const s = await deuxCartes();
    const passage = await routineQuiAttend(s, s.carole);
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre(
      serveur("ecart", { ecart: async () => "person_removed" }),
    );
    expect(envoyes()).toEqual([]);
    expect(requetes).toHaveLength(1);
    expect(await passage()).toMatchObject({ status: "skipped", waiting: null });
  }, 30_000);

  test("refusées par le déploiement : ce qui attendait n'est clos qu'à la seconde", async () => {
    const s = await deuxCartes();
    const closes: string[] = [];
    const refuser = (id: string) =>
      approvalService.resume(s.owner.id, id, {
        refusal: async () => "Refus du déploiement.",
        closeRefusal: async (approvalId) => {
          closes.push(approvalId);
        },
        validate: async (action) => action,
        execute: async () => {
          throw new Error("Rien ne devait partir.");
        },
        continue: async () => {
          throw new Error("Aucun tour ne devait partir.");
        },
      });
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await refuser(s.bob.id);
    expect(closes).toEqual([]);
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await refuser(s.carole.id);
    expect(closes).toEqual([s.carole.id]);
    expect((await demandes(s.owner.id)).map(({ status }) => status)).toEqual([
      "completed",
      "completed",
    ]);
  }, 30_000);

  test("la dernière refusée par le déploiement : aucun tour ne repart, et l'écran sait que la première est faite", async () => {
    const s = await deuxCartes();
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre();
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await approvalService.resume(s.owner.id, s.carole.id, {
      refusal: async () => "Refus du déploiement.",
      validate: async (action) => action,
      execute: async () => {
        throw new Error("Rien ne devait partir.");
      },
      continue: async () => {
        throw new Error("Aucun tour ne devait partir.");
      },
    });
    expect(envoyes()).toEqual(a("bob"));
    const { corps } = await lire(s.owner.id, s.own.threadId, [
      s.bob.action.toolCallId,
      s.carole.action.toolCallId,
    ]);
    expect(corps.results).toEqual({
      [s.bob.action.toolCallId]: PARTI,
      [s.carole.action.toolCallId]: "Refus du déploiement.",
    });
  }, 30_000);

  test("une conversation de groupe : sa ligne attend la seconde carte, puis porte la réponse", async () => {
    const s = await deuxCartes();
    const ligne = `${randomUUID()}:${s.botId}`;
    await database.insert(groupMessages).values({
      id: ligne,
      channelId: s.own.id,
      ownerUserId: s.owner.id,
      agentId: s.botId,
      threadId: s.own.threadId,
      text: "",
      status: "waiting",
      details: { kind: "approval", approvalId: s.bob.id, requestId: s.bob.id },
    });
    const lire = async () =>
      (
        await database
          .select()
          .from(groupMessages)
          .where(eq(groupMessages.id, ligne))
      )[0];
    const tick = serveur("groupe", {
      groupConversations: conversationsDeGroupe(),
    });
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre(tick);
    expect(await lire()).toMatchObject({
      status: "waiting",
      details: { approvalId: s.carole.id },
    });
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre(tick);
    expect(await lire()).toMatchObject({
      status: "completed",
      text: "Réponse 2",
    });
  }, 30_000);

  test("un message entre les deux réponses : la routine réussit, la ligne du groupe porte la réponse", async () => {
    const s = await deuxCartes();
    const passage = await routineQuiAttend(s, s.bob);
    const ligne = `${randomUUID()}:${s.botId}`;
    await database.insert(groupMessages).values({
      id: ligne,
      channelId: s.own.id,
      ownerUserId: s.owner.id,
      agentId: s.botId,
      threadId: s.own.threadId,
      text: "",
      status: "waiting",
      details: { kind: "approval", approvalId: s.bob.id, requestId: s.bob.id },
    });
    const tick = serveur("groupe-tardif", {
      groupConversations: conversationsDeGroupe(),
    });
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre(tick);
    await runTurn({
      ownerUserId: s.owner.id,
      routineId: `deux-cartes-${suite}`,
      agentId: s.botId,
      threadId: s.own.threadId,
      instruction: "Où en es-tu ?",
      userMessage: { id: randomUUID(), role: "user", content: "Où en es-tu ?" },
      initiator: PERSON_INITIATOR,
    });
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre(tick);
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect(requetes).toHaveLength(3);
    const lus = JSON.stringify(requetes[2]?.messages);
    expect(lus).toContain("Où en es-tu ?");
    expect(lus).toContain("Réponse 2");
    expect(await passage()).toMatchObject({ status: "succeeded" });
    const [close] = await database
      .select()
      .from(groupMessages)
      .where(eq(groupMessages.id, ligne));
    expect(close).toMatchObject({ status: "completed", text: "Réponse 3" });
  }, 30_000);

  /** Un groupe dont une ligne attend la carte de Bob. */
  async function groupeQuiAttend() {
    const s = await seed();
    script = (request) =>
      request.messages.some(({ role }) => role === "tool")
        ? { content: `Réponse ${requetes.length}` }
        : { toolCalls: [courriel("bob")] };
    await demander(s, "Écris à Bob.");
    const { id: approvalId } = await carteDe(s.owner.id, "bob");
    const id = `${randomUUID()}:${s.botId}`;
    await database.insert(groupMessages).values({
      id,
      channelId: s.own.id,
      ownerUserId: s.owner.id,
      agentId: s.botId,
      threadId: s.own.threadId,
      text: "",
      status: "waiting",
      details: { kind: "approval", approvalId, requestId: approvalId },
    });
    const ligne = async () => {
      const [lue] = await database
        .select()
        .from(groupMessages)
        .where(eq(groupMessages.id, id));
      return lue;
    };
    return { s, approvalId, ligne };
  }

  test("un groupe, et un autre tour encore en cours : la ligne attend, puis porte la réponse", async () => {
    const { s, approvalId, ligne } = await groupeQuiAttend();
    const parti = Promise.withResolvers<void>();
    const finir = Promise.withResolvers<void>();
    script = async () => {
      if (requetes.length === 2) {
        parti.resolve();
        await finir.promise;
      }
      return { content: `Réponse ${requetes.length}` };
    };
    const tick = serveur("groupe-occupe", {
      groupConversations: conversationsDeGroupe(),
    });
    const second = ecrire(s, "Où en es-tu ?");
    await parti.promise;
    await approvalService.decide(s.owner.id, approvalId, "allow_once");
    await toutReprendre(tick);
    expect(await ligne()).toMatchObject({ status: "waiting" });
    finir.resolve();
    await second;
    await toutReprendre(tick);
    expect(envoyes()).toEqual(a("bob"));
    expect(await ligne()).toMatchObject({
      status: "completed",
      text: "Réponse 3",
    });
  }, 30_000);

  test.each([
    { choix: "allow_once" as const, status: "completed" },
    { choix: "deny" as const, status: "failed" },
  ])(
    "un groupe à plusieurs : la réponse d'une reprise attend l'accord de partage ($choix)",
    async ({ choix, status }) => {
      const { s, approvalId, ligne } = await groupeQuiAttend();
      const autre = await seed();
      await database
        .insert(channelMemberships)
        .values({ channelId: s.own.id, userId: autre.owner.id });
      const SECRET = "Le poste de Claire est supprimé en mars.";
      script = () => ({ content: SECRET });
      const tick = serveur(`partage-${choix}`, {
        groupConversations: conversationsDeGroupe({
          privateShare: createPrivateShareCheck({ approvals: approvalStore }),
        }),
      });
      await approvalService.decide(s.owner.id, approvalId, "allow_once");
      await toutReprendre(tick);
      expect(envoyes()).toEqual(a("bob"));
      // Rien n'est montré aux autres, ni ailleurs, avant l'accord.
      expect(await ligne()).toMatchObject({ status: "waiting", text: "" });
      expect(reponses).toEqual([]);
      const [partage] = (await approvalStore.list(s.owner.id)).filter(
        (demande) => demande.status === "pending",
      );
      expect(partage?.action.effect).toBe("share_private");
      await approvalService.decide(s.owner.id, partage?.id ?? "", choix);
      await toutReprendre(tick);
      const close = await ligne();
      expect(close?.status).toBe(status as never);
      if (choix === "allow_once") expect(close?.text).toBe(SECRET);
      else expect(close?.text).not.toContain("Claire");
      expect(envoyes()).toEqual(a("bob"));
    },
    30_000,
  );

  test("un groupe à plusieurs : une réponse trop longue pour la carte de partage n'est pas montrée", async () => {
    const { s, approvalId, ligne } = await groupeQuiAttend();
    const autre = await seed();
    await database
      .insert(channelMemberships)
      .values({ channelId: s.own.id, userId: autre.owner.id });
    script = () => ({ content: "Le poste de Claire. ".repeat(200) });
    const tick = serveur("partage-long", {
      groupConversations: conversationsDeGroupe({
        privateShare: createPrivateShareCheck({ approvals: approvalStore }),
      }),
    });
    await approvalService.decide(s.owner.id, approvalId, "allow_once");
    await toutReprendre(tick);
    const close = await ligne();
    expect(close?.status).toBe("failed");
    expect(close?.text).not.toContain("Claire");
    expect(reponses).toEqual([]);
  }, 30_000);

  /**
   * Un vrai groupe : deux collègues IA, deux personnes, le vrai contrôle de partage, et un tour
   * arrêté sur la carte de Bob. `vuPar` rend tout ce qu'une personne peut lire de ce groupe.
   */
  async function groupeADeux(
    nom: string,
    approbations = approvalStore,
    {
      seul = false,
      ...autrement
    }: Parameters<typeof conversationsDeGroupe>[0] & { seul?: boolean } = {},
  ) {
    const s = await seed();
    const autre = await seed();
    const second = await profileStore.create(s.owner, {
      name: "Relecteur",
      title: "Relecture",
      roleDescription: "Relit.",
      visibility: "public",
    });
    bots.push(second.id);
    // Lisible par l'autre membre, pour qu'il puisse lui aussi lui écrire.
    await database
      .update(agentProfiles)
      .set({ visibility: "public" })
      .where(eq(agentProfiles.agentId, s.botId));
    const canal = await channelStore.create(s.owner, [s.botId, second.id]);
    const conversations = conversationsDeGroupe({
      privateShare: createPrivateShareCheck({ approvals: approbations }),
      roster: async () => [
        { id: s.botId, name: "Assistant" },
        { id: second.id, name: "Relecteur" },
      ],
      activity: activiteDuGroupe(channelStore, actorFor),
      ...autrement,
    });
    if (!seul)
      await conversations.addMember(s.owner.id, canal.id, {
        email: `${autre.owner.id}@example.test`,
      });
    const ecrireAuGroupe = async (personne: string, texte: string) => {
      const { id } = await conversations.send(personne, canal.id, {
        id: randomUUID(),
        text: texte,
        agentId: s.botId,
      });
      while (await conversations.sweep());
      return id;
    };
    const vuPar = async (personne: string, mot: string) => {
      const acteur = await actorFor(personne);
      const fils = await database
        .select({ id: groupBotThreads.threadId })
        .from(groupBotThreads)
        .where(eq(groupBotThreads.channelId, canal.id));
      const demandes = await approvalStore.list(s.owner.id);
      const appels = demandes.flatMap(({ action }) =>
        action.continuation ? [action.continuation.toolCallId] : [],
      );
      return JSON.stringify([
        await conversations.list(personne, canal.id),
        (await channelStore.list(acteur, { limit: 50 })).channels,
        (await channelStore.list(acteur, { limit: 50, search: mot })).channels,
        await channelStore.get(acteur, canal.id),
        await approvalStore.list(personne),
        ...(await Promise.all(
          fils.map(async ({ id }) => (await lire(personne, id, appels)).corps),
        )),
      ]);
    };
    const partages = async () =>
      (await approvalStore.list(s.owner.id)).filter(
        ({ status, action }) =>
          status === "pending" && action.effect === "share_private",
      );
    const ligne = async (message: string) =>
      (
        await database
          .select()
          .from(groupMessages)
          .where(eq(groupMessages.id, `${message}:${s.botId}`))
      )[0];
    /** La ligne du collègue IA, telle que cette personne la reçoit. */
    const vueDe = async (personne: string, message: string) => {
      const { messages } = await conversations.list(personne, canal.id);
      const vue = messages.find(({ id }) => id === `${message}:${s.botId}`);
      if (!vue) throw new Error("La ligne du collègue IA manque.");
      return vue;
    };
    const apercuDe = async (personne: string) =>
      (
        await channelStore.list(await actorFor(personne), { limit: 50 })
      ).channels.find(({ id }) => id === canal.id);
    const serveurAvec = (options: Partial<Boucle> = {}) =>
      serveur(nom, {
        groupConversations: conversations,
        sourceForCoordinationRun:
          createRunSources(database).sourceForCoordinationRun,
        ...options,
      });
    return {
      s,
      autre: autre.owner.id,
      canal,
      conversations,
      ecrireAuGroupe,
      vuPar,
      vueDe,
      apercuDe,
      partages,
      ligne,
      serveurAvec,
      tick: serveurAvec(),
      /** Le même serveur, dont le tour repris atteint son délai. */
      tickAuDelai: serveurAvec({
        approvalContinuationRunner: async () => {
          throw new TurnStoppedError("The turn was stopped.", "deadline");
        },
      }),
    };
  }
  /** Le tour demande la carte de Bob, puis répond ce texte. */
  const bobPuis = (texte: string) => {
    script = (request) =>
      request.messages.at(-1)?.role === "tool"
        ? { content: texte }
        : { toolCalls: [courriel("bob")] };
  };

  test.each([
    { choix: "allow_once" as const, status: "completed" },
    { choix: "deny" as const, status: "failed" },
  ])(
    "un groupe à deux personnes : l'autre membre ne lit la réponse qu'une fois l'accord donné ($choix)",
    async ({ choix, status }) => {
      const g = await groupeADeux(`a-deux-${choix}`);
      const { s, autre } = g;
      bobPuis("Le poste de Claire est supprimé en mars.");
      const message = await g.ecrireAuGroupe(s.owner.id, "Écris à Bob.");
      expect(await g.ligne(message)).toMatchObject({ status: "waiting" });
      const { id } = await carteDe(s.owner.id, "bob");
      await approvalService.decide(s.owner.id, id, "allow_once");
      await toutReprendre(g.tick);
      expect(envoyes()).toEqual(a("bob"));

      // Retenue : ni le fil, ni l'aperçu, ni la recherche, ni les résultats, ni une notification.
      expect(await g.ligne(message)).toMatchObject({
        status: "waiting",
        text: "",
      });
      expect(await g.vuPar(autre, "Claire")).not.toContain("Claire");
      expect(reponses.join()).not.toContain("Claire");
      // Le tour d'un autre membre ne la reçoit pas non plus.
      script = () => ({ content: "Bonjour." });
      const avantLui = requetes.length;
      await g.ecrireAuGroupe(autre, "Que s'est-il dit ?");
      expect(requetes.length).toBeGreaterThan(avantLui);
      expect(JSON.stringify(requetes.slice(avantLui))).not.toContain("Claire");

      const [partage] = await g.partages();
      await approvalService.decide(s.owner.id, partage?.id ?? "", choix);
      await toutReprendre(g.tick);
      expect(await g.ligne(message)).toMatchObject({ status });
      const vu = await g.vuPar(autre, "Claire");
      if (choix === "allow_once") expect(vu).toContain("Claire");
      else expect(vu).not.toContain("Claire");
      expect(envoyes()).toEqual(a("bob"));
    },
    30_000,
  );

  test.each([
    { fin: "coupée", dit: RESUME_CUT_OFF_GROUP_LINE },
    {
      fin: "au délai",
      dit: "Le résultat de l'action validée a été enregistré. Le délai a été atteint avant la fin du travail. Les étapes déjà effectuées ne seront pas répétées.",
    },
  ])(
    "un groupe à deux personnes : la phrase d'une reprise $fin se lit dans l'aperçu",
    async ({ fin, dit }) => {
      const g = await groupeADeux(`a-deux-${fin}`);
      bobPuis("Le poste de Claire est supprimé en mars.");
      const message = await g.ecrireAuGroupe(g.s.owner.id, "Écris à Bob.");
      const { id } = await carteDe(g.s.owner.id, "bob");
      await approvalService.decide(g.s.owner.id, id, "allow_once");
      if (fin === "coupée") await couper(id);
      await toutReprendre(fin === "coupée" ? g.tick : g.tickAuDelai);
      expect(await g.ligne(message)).toMatchObject({
        status: "failed",
        text: dit,
      });
      const { channels: liste } = await channelStore.list(
        { id: g.autre, role: "user" },
        { limit: 50 },
      );
      expect(liste.find((each) => each.id === g.canal.id)?.lastMessage).toBe(
        dit,
      );
    },
    30_000,
  );

  test("un groupe à deux personnes : une réponse refusée ne ressort pas à la reprise suivante", async () => {
    const g = await groupeADeux("a-deux-ensuite");
    const { s, autre } = g;
    bobPuis("Le poste de Claire est supprimé en mars.");
    await g.ecrireAuGroupe(s.owner.id, "Écris à Bob.");
    const premiere = await carteDe(s.owner.id, "bob");
    await approvalService.decide(s.owner.id, premiere.id, "allow_once");
    await toutReprendre(g.tick);
    const [refuse] = await g.partages();
    await approvalService.decide(s.owner.id, refuse?.id ?? "", "deny");
    await toutReprendre(g.tick);

    // La reprise suivante redit la même chose : elle redemande, et rien n'est montré.
    script = (request) =>
      request.messages.at(-1)?.role === "tool"
        ? { content: "Le poste de Claire est supprimé en mars." }
        : { toolCalls: [courriel("carole")] };
    const suivant = await g.ecrireAuGroupe(s.owner.id, "Écris à Carole.");
    expect(await g.vuPar(autre, "Claire")).not.toContain("Claire");
    const seconde = await carteDe(s.owner.id, "carole");
    await approvalService.decide(s.owner.id, seconde.id, "allow_once");
    await toutReprendre(g.tick);
    expect(envoyes()).toEqual(a("bob", "carole"));
    expect((await g.ligne(suivant))?.text).not.toContain("Claire");
    expect(await g.vuPar(autre, "Claire")).not.toContain("Claire");
    expect(reponses.join()).not.toContain("Claire");
    await toutReprendre(g.tick);
    expect(await g.vuPar(autre, "Claire")).not.toContain("Claire");
  }, 30_000);

  test("un groupe : la réponse retenue garde sa place dans l'échange entre collègues IA", async () => {
    const g = await groupeADeux("a-deux-relais");
    bobPuis("C'est fait.");
    const message = await g.ecrireAuGroupe(g.s.owner.id, "Écris à Bob.");
    const chaine = { depth: 1, fromAgentId: "un-collegue" };
    const attente = await g.ligne(message);
    await database
      .update(groupMessages)
      .set({ details: { ...(attente?.details as object), ...chaine } })
      .where(eq(groupMessages.id, attente?.id ?? ""));
    const { id } = await carteDe(g.s.owner.id, "bob");
    await approvalService.decide(g.s.owner.id, id, "allow_once");
    await toutReprendre(g.tick);
    expect(await g.ligne(message)).toMatchObject({
      status: "waiting",
      details: chaine,
    });
  }, 30_000);

  test.each(["le tour", "la reprise"] as const)(
    "un groupe : une panne de la base pendant %s se dit par sa cause, sans la requête",
    async (quand) => {
      const g = await groupeADeux(`a-deux-panne-${quand}`, {
        ...approvalStore,
        open: async () => {
          await database.execute(
            sql`insert into approval_requests (id) values (${randomUUID()})`,
          );
          throw new Error("La base devait refuser.");
        },
      });
      if (quand === "la reprise") bobPuis("Fait.");
      else script = () => ({ content: "Fait." });
      const message = await g.ecrireAuGroupe(g.s.owner.id, "Écris à Bob.");
      let close = await g.ligne(message);
      if (quand === "la reprise") {
        // Escouade (#1873) : tous les essais passés, la ligne dit l'action faite. La cause est à
        // l'exploitant, sur la ligne de la file.
        const { id } = await carteDe(g.s.owner.id, "bob");
        await approvalService.decide(g.s.owner.id, id, "allow_once");
        await epuiser(g.tick, id);
        close = await g.ligne(message);
        expect(close?.text).toBe(PERDUE);
        const cause = (await reprise(id))?.lastError;
        expect(cause).toContain("null value in column");
        expect(cause).not.toContain("Failed query");
      } else expect(close?.text).toContain("null value in column");
      expect(close?.status).toBe("failed");
      expect(close?.text).not.toContain("Failed query");
      expect(close?.text).not.toContain(g.s.owner.id);
    },
    30_000,
  );

  test.each([
    { choix: "allow_once" as const, status: "completed" },
    { choix: "deny" as const, status: "failed" },
  ])(
    "un groupe à deux personnes : le contrôle de partage en panne une fois ne refait que lui ($choix)",
    async ({ choix, status }) => {
      const SECRET = "Le poste de Claire est supprimé en mars.";
      let pannes = 1;
      const g = await groupeADeux(`a-deux-controle-${choix}`, {
        ...approvalStore,
        open: async (...args: Parameters<typeof approvalStore.open>) => {
          if (pannes-- > 0) throw new Error("la base ne répond pas");
          return approvalStore.open(...args);
        },
      });
      bobPuis(SECRET);
      const message = await g.ecrireAuGroupe(g.s.owner.id, "Écris à Bob.");
      const { id } = await carteDe(g.s.owner.id, "bob");
      await approvalService.decide(g.s.owner.id, id, "allow_once");
      await g.tick();
      // L'action est faite, et la réponse est écrite mais retenue : personne d'autre ne la lit.
      for (const personne of [g.s.owner.id, g.autre])
        expect(await g.vueDe(personne, message)).toMatchObject({
          status: "waiting",
          text: "",
          reason: `${FAITE} ${A_VENIR}`,
          answering: true,
        });
      expect(await g.vuPar(g.autre, "Claire")).not.toContain("Claire");
      const avant = requetes.length;
      await redue(id);
      await toutReprendre(g.tick);
      // Le modèle n'est pas rappelé, et la ligne attend l'accord que ce contrôle a demandé.
      expect(requetes.length).toBe(avant);
      expect((await approvalStore.get(g.s.owner.id, id)).status).toBe(
        "completed",
      );
      const [partage, ...autres] = await g.partages();
      expect(autres).toEqual([]);
      expect(await g.ligne(message)).toMatchObject({
        status: "waiting",
        text: "",
        details: { approvalId: partage?.id },
      });
      expect((await g.vueDe(g.autre, message)).answering).toBeUndefined();
      expect(await g.vuPar(g.autre, "Claire")).not.toContain("Claire");
      expect(reponses).toEqual([]);
      await approvalService.decide(g.s.owner.id, partage?.id ?? "", choix);
      await toutReprendre(g.tick);
      const close = await g.ligne(message);
      expect(close?.status).toBe(status as never);
      if (choix === "allow_once") expect(close?.text).toBe(SECRET);
      else {
        expect(close?.text).toStartWith(`${FAITE} Cette réponse n'a pas été`);
        expect(await g.vuPar(g.autre, "Claire")).not.toContain("Claire");
      }
      expect(requetes.length).toBe(avant);
      expect(envoyes()).toEqual(a("bob"));
    },
    30_000,
  );

  /*
   * Escouade (#1873) : LA RÉPONSE PERDUE APRÈS UNE ACTION FAITE. Une panne pendant la suite fermait la
   * ligne du groupe sur « réessayez », alors que l'action était faite, et la réponse de l'essai suivant
   * n'avait plus où s'écrire.
   */
  const PANNE =
    "Your model provider is having problems right now. Wait a few minutes, then try again.";
  const FAITE = "L'action validée a été faite.";
  const A_VENIR = "La réponse n'est pas encore arrivée.";
  const PERDUE =
    "L'action validée a été faite : ne la redemandez pas. La réponse n'est pas arrivée, et la suite a pu être faite en partie.";
  /** Le fournisseur tombe pendant les `combien` premières suites. */
  const enPanne = (combien: number): Partial<Boucle> => {
    let reste = combien;
    return {
      approvalContinuationRunner: async (input) => {
        if (reste-- > 0) throw new Error(PANNE);
        return runTurn(input);
      },
    };
  };
  /** L'action autorisée part, et son outil rend ceci. */
  const quiRend = (rendre: () => unknown): Partial<Boucle> => ({
    executeApprovedAction: async (action) =>
      isApprovalRecheck() ? envoyer(action) : rendre(),
  });
  /** Une reprise laissée prise : son bail est passé. */
  const bailPasse = (id: string) =>
    database
      .update(workItems)
      .set({ leaseUntil: sql`now() - interval '1 second'` })
      .where(eq(workItems.key, id));
  /** Une reprise rendue attend dix secondes : elle est due tout de suite. */
  const redue = (id: string) =>
    database
      .update(workItems)
      .set({ runAt: new Date("1980-01-01T00:00:00Z") })
      .where(eq(workItems.key, id));
  /** Tous les essais d'une reprise. */
  async function epuiser(tick: () => Promise<void>, id: string) {
    for (let essai = 0; essai < DEFAULT_MAX_ATTEMPTS; essai += 1) {
      await redue(id);
      await tick();
    }
  }
  const reprise = async (id: string) =>
    (await database.select().from(workItems).where(eq(workItems.key, id)))[0];

  test("un groupe : le fournisseur en panne une fois, la ligne dit l'action faite, puis porte la réponse", async () => {
    const g = await groupeADeux("panne-une-fois", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("C'est parti.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const avant = await g.vueDe(owner.id, message);
    expect(avant).toMatchObject({ status: "waiting" });
    expect(avant.reason).not.toContain("faite");
    expect(avant.answering).toBeUndefined();
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    const tick = g.serveurAvec(enPanne(1));
    await tick();
    expect(envoyes()).toEqual(a("bob"));
    expect(await g.vueDe(owner.id, message)).toMatchObject({
      status: "waiting",
      reason: `${FAITE} ${A_VENIR}`,
      answering: true,
    });
    await redue(id);
    await toutReprendre(tick);
    expect(await g.ligne(message)).toMatchObject({
      status: "completed",
      text: "C'est parti.",
    });
    expect(await g.vueDe(owner.id, message)).not.toHaveProperty("reason");
    expect((await approvalStore.get(owner.id, id)).status).toBe("completed");
    expect(envoyes()).toEqual(a("bob"));
  }, 30_000);

  test.each([true, false])(
    "un groupe : le fournisseur en panne à chaque essai, la ligne dit ce qui est fait et ce qui manque (seul : %s)",
    async (seul) => {
      const g = await groupeADeux(`panne-toujours-${seul}`, undefined, {
        seul,
      });
      const { owner } = g.s;
      bobPuis("Jamais lu.");
      const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
      const { id } = await carteDe(owner.id, "bob");
      await approvalService.decide(owner.id, id, "allow_once");
      await epuiser(g.serveurAvec(enPanne(99)), id);
      expect(await g.ligne(message)).toMatchObject({
        status: "failed",
        text: PERDUE,
        details: {},
      });
      // Finie, pas laissée prise un quart d'heure : rien ne la reprend, et l'aperçu dit la même chose.
      expect((await reprise(id))?.finishedAt).not.toBeNull();
      expect((await reprise(id))?.lastError).toBe(PANNE);
      expect((await approvalStore.get(owner.id, id)).status).toBe("completed");
      for (const personne of seul ? [owner.id] : [owner.id, g.autre])
        expect((await g.apercuDe(personne))?.lastMessage).toBe(PERDUE);
      expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
      await redue(id);
      await toutReprendre(g.tick);
      expect((await g.ligne(message))?.text).toBe(PERDUE);
      expect(envoyes()).toEqual(a("bob"));
      expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
    },
    30_000,
  );

  test("un groupe : la file illisible au dernier essai, la ligne est close et la personne l'apprend plus tard", async () => {
    const g = await groupeADeux("panne-file", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("Jamais lu.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    await epuiser(
      g.serveurAvec({
        ...enPanne(99),
        approvalQueue: {
          ...queue,
          finish: async () => {
            throw new Error("la base ne répond pas");
          },
        },
      }),
      id,
    );
    expect(await g.ligne(message)).toMatchObject({
      status: "failed",
      text: PERDUE,
    });
    expect(reponses).toEqual([]);
    await bailPasse(id);
    await toutReprendre(g.tick);
    expect((await g.ligne(message))?.text).toBe(PERDUE);
    expect((await reprise(id))?.finishedAt).not.toBeNull();
    expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
    expect(envoyes()).toEqual(a("bob"));
  }, 30_000);

  test("un groupe : la base en panne avant l'action, même à l'abandon, l'accord n'est pas perdu", async () => {
    const g = await groupeADeux("panne-avant", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("C'est parti.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    const enPanneAvant = async () => {
      throw new Error("la base ne répond pas");
    };
    await epuiser(
      g.serveurAvec({
        approvalService: {
          ...approvalService,
          resume: enPanneAvant,
          abandon: enPanneAvant,
        },
      }),
      id,
    );
    expect(envoyes()).toEqual([]);
    expect(await g.ligne(message)).toMatchObject({ status: "waiting" });
    // Rien n'était parti : la prise suivante fait l'action, une fois.
    await bailPasse(id);
    await toutReprendre(g.tick);
    expect(envoyes()).toEqual(a("bob"));
    expect(await g.ligne(message)).toMatchObject({
      status: "completed",
      text: "C'est parti.",
    });
  }, 30_000);

  test("un groupe : la base tombe quand la ligne se clôt, elle n'attend pas pour toujours", async () => {
    const g = await groupeADeux("panne-cloture", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("Jamais lu.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    let pannes = 1;
    const tick = g.serveurAvec({
      ...enPanne(99),
      groupConversations: {
        ...g.conversations,
        closeWaiting: async (...args) => {
          if (pannes-- > 0) throw new Error("la base ne répond pas");
          return g.conversations.closeWaiting(...args);
        },
      },
    });
    await epuiser(tick, id);
    expect(await g.vueDe(owner.id, message)).toMatchObject({
      status: "waiting",
      reason: `${FAITE} ${A_VENIR}`,
    });
    await bailPasse(id);
    await toutReprendre(tick);
    expect(await g.ligne(message)).toMatchObject({
      status: "failed",
      text: PERDUE,
    });
    expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
    expect(envoyes()).toEqual(a("bob"));
  }, 30_000);

  test.each([0, DEFAULT_MAX_ATTEMPTS])(
    "un groupe : la conversation occupée au dernier essai, après %s pannes, la ligne se clôt sans attendre",
    async (pannes) => {
      const g = await groupeADeux(`panne-puis-occupee-${pannes}`, undefined, {
        seul: true,
      });
      const { owner } = g.s;
      bobPuis("Jamais lu.");
      const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
      const { id } = await carteDe(owner.id, "bob");
      await approvalService.decide(owner.id, id, "allow_once");
      let appels = 0;
      await epuiser(
        g.serveurAvec({
          approvalContinuationRunner: async ({ threadId }) => {
            appels += 1;
            if (appels > pannes) throw new ThreadBusyError(threadId ?? "");
            throw new Error(PANNE);
          },
          busyRetry: { firstMs: 1, maxMs: 1, tries: 0 },
        }),
        id,
      );
      expect(appels).toBe(DEFAULT_MAX_ATTEMPTS + 1);
      expect(await g.ligne(message)).toMatchObject({
        status: "failed",
        text: PERDUE,
      });
      expect((await reprise(id))?.finishedAt).not.toBeNull();
    },
    30_000,
  );

  test("un groupe : une action refusée puis la panne, la ligne garde sa cause et ne dit rien de fait", async () => {
    const g = await groupeADeux("panne-refus", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("Jamais lu.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "deny");
    const tick = g.serveurAvec(enPanne(99));
    await tick();
    expect(await g.vueDe(owner.id, message)).toMatchObject({
      status: "waiting",
      reason: A_VENIR,
      answering: true,
    });
    await epuiser(tick, id);
    expect(await g.ligne(message)).toMatchObject({
      status: "failed",
      text: PANNE,
    });
    expect(envoyes()).toEqual([]);
  }, 30_000);

  test.each([
    {
      nom: "une erreur rendue",
      rendre: () => vendorAnswer({ text: "550", isError: true }),
    },
    {
      nom: "une erreur levée",
      rendre: () => {
        throw new Error("550");
      },
    },
  ])(
    "un groupe : $nom par le service, la ligne ne dit pas l'action faite",
    async ({ nom, rendre }) => {
      const g = await groupeADeux(`panne-${nom}`, undefined, { seul: true });
      const { owner } = g.s;
      bobPuis("Jamais lu.");
      const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
      const { id } = await carteDe(owner.id, "bob");
      await approvalService.decide(owner.id, id, "allow_once");
      const tick = g.serveurAvec({
        ...enPanne(99),
        ...quiRend(rendre),
      });
      await tick();
      expect((await approvalStore.get(owner.id, id)).consumedAt).not.toBeNull();
      expect((await g.vueDe(owner.id, message)).reason).toBe(A_VENIR);
      await epuiser(tick, id);
      expect(await g.ligne(message)).toMatchObject({
        status: "failed",
        text: RESUME_CUT_OFF_GROUP_LINE,
      });
    },
    30_000,
  );

  test.each([
    { ordre: ["bob", "carole"], seconde: "deny" as const, dit: PERDUE },
    // La ligne attend l'une des deux cartes : l'autre, répondue d'abord, se dit aussi.
    { ordre: ["carole", "bob"], seconde: "deny" as const, dit: PERDUE },
    {
      ordre: ["bob", "carole"],
      seconde: "allow_once" as const,
      dit: "Les 2 actions validées ont été faites : ne les redemandez pas. La réponse n'est pas arrivée, et la suite a pu être faite en partie.",
    },
  ])(
    "un groupe, deux cartes : la première faite se dit pendant que la seconde attend ($ordre, $seconde)",
    async ({ ordre: [premier = "", second = ""], seconde, dit }) => {
      const g = await groupeADeux(
        `panne-deux-${premier}-${seconde}`,
        undefined,
        {
          seul: true,
        },
      );
      const { owner } = g.s;
      script = (request) =>
        request.messages.at(-1)?.role === "tool"
          ? { content: "Jamais lu." }
          : { toolCalls: [courriel("bob"), courriel("carole")] };
      const message = await g.ecrireAuGroupe(owner.id, "Écris aux deux.");
      const faite = await carteDe(owner.id, premier);
      const derniere = await carteDe(owner.id, second);
      const tick = g.serveurAvec(enPanne(99));
      await approvalService.decide(owner.id, faite.id, "allow_once");
      await tick();
      const entre = await g.vueDe(owner.id, message);
      // La seconde carte attend toujours la personne.
      expect(entre.answering).toBeUndefined();
      expect(entre.reason).toStartWith(FAITE);
      expect(entre.reason).not.toContain(A_VENIR);
      await approvalService.decide(owner.id, derniere.id, seconde);
      await tick();
      expect(await g.vueDe(owner.id, message)).toMatchObject({
        status: "waiting",
        answering: true,
      });
      await epuiser(tick, derniere.id);
      expect(await g.ligne(message)).toMatchObject({
        status: "failed",
        text: dit,
      });
      expect(envoyes()).toEqual(
        a(premier, ...(seconde === "deny" ? [] : [second])),
      );
    },
    30_000,
  );

  test("un groupe, deux cartes : une erreur du service puis un refus, la ligne ne dit pas que rien n'est parti", async () => {
    const g = await groupeADeux("panne-doute", undefined, { seul: true });
    const { owner } = g.s;
    script = (request) =>
      request.messages.at(-1)?.role === "tool"
        ? { content: "Jamais lu." }
        : { toolCalls: [courriel("bob"), courriel("carole")] };
    const message = await g.ecrireAuGroupe(owner.id, "Écris aux deux.");
    const bob = await carteDe(owner.id, "bob");
    const carole = await carteDe(owner.id, "carole");
    const tick = g.serveurAvec({
      ...enPanne(99),
      ...quiRend(() => vendorAnswer({ text: "Délai dépassé", isError: true })),
    });
    await approvalService.decide(owner.id, bob.id, "allow_once");
    await tick();
    await approvalService.decide(owner.id, carole.id, "deny");
    await epuiser(tick, carole.id);
    expect(await g.ligne(message)).toMatchObject({
      status: "failed",
      text: RESUME_CUT_OFF_GROUP_LINE,
    });
  }, 30_000);

  test.each(["un autre run", "un autre fil"])(
    "un groupe : une action faite ne se dit que sur sa ligne (%s)",
    async (ailleurs) => {
      const g = await groupeADeux(`panne-${ailleurs}`, undefined, {
        seul: true,
      });
      const { owner } = g.s;
      script = (request) => ({
        toolCalls: [
          courriel(
            JSON.stringify(request.messages.at(-1)).includes("Carole")
              ? "carole"
              : "bob",
          ),
        ],
      });
      const premiere = await g.ecrireAuGroupe(owner.id, "Écris à Carole.");
      const seconde = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
      const { id } = await carteDe(owner.id, "bob");
      if (ailleurs === "un autre fil") {
        const { action } = await approvalStore.get(owner.id, id);
        await database
          .update(approvalRequests)
          .set({
            runId: action.runId,
            action: sql`${approvalRequests.action} || '{"threadId":"ailleurs"}'::jsonb`,
          })
          .where(
            eq(approvalRequests.id, (await carteDe(owner.id, "carole")).id),
          );
      }
      await approvalService.decide(owner.id, id, "allow_once");
      await g.serveurAvec(enPanne(99))();
      expect((await g.vueDe(owner.id, seconde)).reason).toStartWith(FAITE);
      const autre = await g.vueDe(owner.id, premiere);
      expect(autre).toMatchObject({ status: "waiting" });
      expect(autre.reason).not.toContain("faite");
    },
    30_000,
  );

  test("un groupe : la conversation occupée après l'action, la ligne la dit déjà faite", async () => {
    const g = await groupeADeux("panne-occupee", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("C'est parti.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    await g.serveurAvec({ runEnCours: () => true })();
    expect(envoyes()).toEqual(a("bob"));
    expect(await g.vueDe(owner.id, message)).toMatchObject({
      status: "waiting",
      reason: `${FAITE} ${A_VENIR}`,
      answering: true,
    });
    await redue(id);
    await toutReprendre(g.tick);
    expect(await g.ligne(message)).toMatchObject({
      status: "completed",
      text: "C'est parti.",
    });
    expect(envoyes()).toEqual(a("bob"));
  }, 30_000);

  test("un groupe : la suite demande une autre action, la ligne garde ce qui est fait", async () => {
    const g = await groupeADeux("panne-suite", undefined, { seul: true });
    const { owner } = g.s;
    script = (request) => {
      const faits = request.messages.filter(({ role }) => role === "tool");
      return faits.length === 0
        ? { toolCalls: [courriel("bob")] }
        : faits.length === 1
          ? { toolCalls: [courriel("carole")] }
          : { content: "Les deux sont partis." };
    };
    const message = await g.ecrireAuGroupe(owner.id, "Écris aux deux.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    await toutReprendre(g.tick);
    const entre = await g.vueDe(owner.id, message);
    expect(entre).toMatchObject({ status: "waiting" });
    expect(entre.reason).toStartWith(FAITE);
    expect(entre.answering).toBeUndefined();
    const carole = await carteDe(owner.id, "carole");
    await approvalService.decide(owner.id, carole.id, "allow_once");
    const tick = g.serveurAvec(enPanne(1));
    await tick();
    expect((await g.vueDe(owner.id, message)).reason).toBe(
      `Les 2 actions validées ont été faites. ${A_VENIR}`,
    );
    await redue(carole.id);
    await toutReprendre(tick);
    expect(await g.ligne(message)).toMatchObject({
      status: "completed",
      text: "Les deux sont partis.",
    });
    expect(envoyes()).toEqual(a("bob", "carole"));
  }, 30_000);

  test("un groupe : la suite arrêtée par une personne, la ligne dit l'action faite et l'arrêt", async () => {
    const g = await groupeADeux("panne-arret", undefined, { seul: true });
    const { owner } = g.s;
    bobPuis("Jamais lu.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    await toutReprendre(
      g.serveurAvec({
        approvalContinuationRunner: async () => {
          throw new TurnStoppedError("The turn was stopped.", "person");
        },
      }),
    );
    expect(await g.ligne(message)).toMatchObject({
      status: "failed",
      text: `${FAITE} La suite a été arrêtée.`,
    });
    expect((await reprise(id))?.finishedAt).not.toBeNull();
  }, 30_000);

  test("un groupe : une panne après la réponse montrée ne la remplace pas, et le collègue nommé la reçoit", async () => {
    const g = await groupeADeux("panne-apres", undefined, {
      seul: true,
      caps: { maxDepth: 2, maxPerRun: 2 },
      mayAddress: async () => true,
      activity: async (_tour, collegue) => {
        if (collegue) throw new Error("l'aperçu ne répond pas");
      },
    });
    const { owner } = g.s;
    bobPuis("C'est parti, @Relecteur.");
    const message = await g.ecrireAuGroupe(owner.id, "Écris à Bob.");
    const { id } = await carteDe(owner.id, "bob");
    await approvalService.decide(owner.id, id, "allow_once");
    await g.tick();
    expect((await reprise(id))?.finishedAt).not.toBeNull();
    const avant = requetes.length;
    await toutReprendre(g.tick);
    expect(requetes.length).toBe(avant);
    expect(await g.ligne(message)).toMatchObject({
      status: "completed",
      text: "C'est parti, @Relecteur.",
    });
    const relais = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(sql`${workItems.key} like ${`${message}:%>%`}`);
    expect(relais).toHaveLength(1);
    expect(envoyes()).toEqual(a("bob"));
  }, 30_000);

  test("un objectif : il reprend une fois, sur l'appel de la dernière carte, avec le résultat de l'autre", async () => {
    const s = await deuxCartes();
    const objectifs = createResponsibilityStore(database, {
      resolveTarget: async () => ({ threadId: s.own.threadId }),
      ecart: async () => null,
    });
    const objectif = await objectifs.create(s.owner.id, {
      agentId: s.botId,
      channelId: s.own.id,
      title: "Prévenir l'équipe",
      instruction: "Écris à Bob et à Carole.",
      successCriteria: "Les deux sont prévenus.",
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
      waiting: {
        kind: "approval",
        approvalId: s.bob.id,
        requestId: s.bob.id,
        continuation: s.bob.action.continuation,
      },
      error: "Waiting for your approval.",
    });
    const lire = async () =>
      (
        await database
          .select()
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId))
      )[0];
    const tick = serveur("objectif", { responsibilityStore: objectifs });
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre(tick);
    expect(await lire()).toMatchObject({
      status: "waiting",
      waiting: { approvalId: s.carole.id },
    });
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre(tick);
    const run = await lire();
    expect(run?.status).toBe("queued");
    const suivante = run?.continuation as unknown as {
      waiting: { continuation: { toolCallId: string; messages: Message[] } };
      response: { content: string };
    };
    const { continuation } = suivante.waiting;
    // Le résultat rendu est celui de Carole : l'appel qu'il complète doit être le sien.
    expect(continuation.toolCallId).toBe(s.carole.toolCallId);
    expect(suivante.response.content).toEqual(PARTI);
    expect(continuation.messages.filter(({ role }) => role === "tool")).toEqual(
      [
        expect.objectContaining({
          toolCallId: s.bob.toolCallId,
          content: PARTI,
        }),
      ],
    );
    expect(requetes).toHaveLength(1);
  }, 30_000);

  /** Prise par un serveur qui s'arrête aussitôt : la prise suivante la lit coupée. */
  async function couper(id: string) {
    await database
      .update(approvalRequests)
      .set({ status: "consumed", consumedAt: sql`now()` })
      .where(eq(approvalRequests.id, id));
    await queue.claim({
      kind: "approval.resume",
      owner: `deux-cartes-${suite}-arrete`,
      leaseMs: 60_000,
      only: sql`"work_items"."key" = ${id}`,
    });
    await database
      .update(workItems)
      .set({
        leaseUntil: sql`now() - interval '1 second'`,
        updatedAt: sql`now() - interval '1 second'`,
      })
      .where(and(eq(workItems.kind, "approval.resume"), eq(workItems.key, id)));
  }

  /** Un serveur qui sait où dire qu'une reprise a été coupée, et l'aperçu qu'il laisse. */
  function quiPrevient(s: Awaited<ReturnType<typeof deuxCartes>>) {
    const apercus: string[] = [];
    const tick = serveur("prévient", {
      sourceForCoordinationRun: async () =>
        ({ channelId: s.own.id }) as Awaited<
          ReturnType<Boucle["sourceForCoordinationRun"]>
        >,
      channelStore: {
        ...channelStore,
        recordActivity: async (_actor, _channel, { text }) => {
          apercus.push(text);
        },
      },
    });
    return { apercus, tick };
  }

  test("un serveur coupé pendant la première action : la seconde carte tient, et relance le tour avec ce que l'on sait", async () => {
    const s = await deuxCartes();
    const passage = await routineQuiAttend(s, s.bob);
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await couper(s.bob.id);
    const { apercus, tick } = quiPrevient(s);
    await toutReprendre(tick);
    // La personne l'apprend. L'aperçu, que lit tout un groupe, ne parle pas de « votre » décision.
    expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
    expect(apercus).toEqual([RESUME_CUT_OFF_GROUP_LINE]);
    expect(await passage()).toMatchObject({
      status: "waiting",
      waiting: { approvalId: s.carole.id },
    });
    // Ni refaite, ni suivie d'un tour : la carte de Carole attend toujours.
    expect(envoyes()).toEqual([]);
    expect(requetes).toHaveLength(1);
    expect((await approvalStore.get(s.owner.id, s.carole.id)).status).toBe(
      "pending",
    );
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await toutReprendre();
    expect(requetes).toHaveLength(2);
    const { bob, carole } = lu(requetes[1]);
    expect(carole).toEqual(PARTI);
    expect(bob).not.toStartWith("Maybe run");
    expect(bob).toContain("cut off");
    expect(envoyes()).toEqual(a("carole"));
    expect(await passage()).toMatchObject({
      status: "succeeded",
      waiting: null,
    });
  }, 30_000);

  test("la seconde coupée à chaque essai, sans avoir agi : l'action de la première n'est pas tue", async () => {
    const s = await deuxCartes();
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await toutReprendre();
    await approvalService.decide(s.owner.id, s.carole.id, "allow_once");
    await database
      .update(workItems)
      .set({
        attempts: 7,
        claimedBy: "serveur-coupé",
        leaseUntil: sql`now() - interval '1 second'`,
      })
      .where(eq(workItems.key, s.carole.id));
    const { apercus, tick } = quiPrevient(s);
    await toutReprendre(tick);
    expect(envoyes()).toEqual(a("bob"));
    expect(requetes).toHaveLength(1);
    expect(reponses).toEqual([RESUME_CUT_OFF_LINE]);
    expect(apercus).toEqual([RESUME_CUT_OFF_LINE]);
  }, 30_000);

  test("un serveur coupé après la première action, avant d'avoir clos sa demande : rien n'est refait", async () => {
    const s = await deuxCartes();
    await approvalService.decide(s.owner.id, s.bob.id, "allow_once");
    await couper(s.bob.id);
    await approvalStore.saveResult(s.owner.id, s.bob.id, {
      content: "Fait avant la coupure.",
    });
    const { apercus, tick } = quiPrevient(s);
    await toutReprendre(tick);
    expect(apercus).toEqual([]);
    // Aucun tour n'était parti : la personne ne lit pas d'avis de coupure.
    expect(reponses).toEqual([]);
    expect((await approvalStore.get(s.owner.id, s.bob.id)).status).toBe(
      "completed",
    );
    await approvalService.decide(s.owner.id, s.carole.id, "deny");
    await toutReprendre();
    expect(lu(requetes[1])).toEqual({
      bob: "Fait avant la coupure.",
      carole: DECLINED_BY_PERSON,
    });
    expect(envoyes()).toEqual([]);
    expect(reponses).toEqual(["Réponse 2"]);
  }, 30_000);
});

describe("l'état des appels, à l'entrée d'un tour", () => {
  const appel = (id: string): Message => ({
    id: `m-${id}`,
    role: "assistant",
    toolCalls: [
      { id, type: "function", function: { name: ENVOI, arguments: "{}" } },
    ],
  });
  const reponse = (toolCallId: string, content: string): Message => ({
    id: `r-${toolCallId}`,
    role: "tool",
    toolCallId,
    content,
  });
  async function deuxOuvertes() {
    const s = await seed();
    ecrireA("bob", "carole");
    await demander(s, "Écris à Bob et à Carole.");
    const qui = { ownerUserId: s.owner.id, threadId: s.own.threadId };
    return { s, qui, bob: await carteDe(s.owner.id, "bob") };
  }
  const texte = (messages: Message[]) =>
    messages.flatMap((message) =>
      message.role === "tool" ? [message.content] : [],
    );

  test("une réponse provisoire est remplacée à sa place, sous le même message ; un vrai résultat jamais", async () => {
    const { s, qui, bob } = await deuxOuvertes();
    const id = bob.toolCallId;
    const doute = [appel(id), reponse(id, MAYBE_RUN)];
    expect(await etat(qui, doute)).toEqual([
      doute[0],
      { ...doute[1], content: WAITING_FOR_DECISION },
    ] as Message[]);
    const vrai = [appel(id), reponse(id, "Envoyé.")];
    expect(await etat(qui, vrai)).toEqual(vrai);

    await approvalService.decide(s.owner.id, bob.id, "allow_once");
    expect(texte(await etat(qui, [appel(id)]))).toEqual([APPROVED_IN_PROGRESS]);
    // Plus aucune reprise pour elle, et rien d'enregistré : personne ne sait.
    await approvalStore.consume(s.owner.id, bob.id, bob.actionDigest);
    await database
      .update(workItems)
      .set({ finishedAt: sql`now()` })
      .where(
        and(eq(workItems.kind, "approval.resume"), eq(workItems.key, bob.id)),
      );
    expect(texte(await etat(qui, [appel(id)]))).toEqual([OUTCOME_UNKNOWN]);
  }, 30_000);

  test("une écriture Grist : son reçu reste sur la carte", async () => {
    const { qui, bob } = await deuxOuvertes();
    const id = randomUUID();
    await database.insert(approvalRequests).values({
      ...bob,
      id: randomUUID(),
      runId: randomUUID(),
      toolCallId: id,
      status: "completed",
      result: { content: "Cellules privées." },
      action: {
        ...bob.action,
        toolCallId: id,
        continuation: {
          ...(bob.action.continuation as NonNullable<
            typeof bob.action.continuation
          >),
          toolCallId: id,
          toolName: GRIST_UPDATE_TOOL,
        },
      },
    });
    expect(texte(await etat(qui, [appel(id)]))).toEqual([RECU_GRIST_MASQUE]);
  }, 30_000);

  test("la demande d'une autre personne, d'un autre fil ou d'un identifiant réemployé ne dit rien", async () => {
    const { s, qui, bob } = await deuxOuvertes();
    const doute = [appel(bob.toolCallId), reponse(bob.toolCallId, MAYBE_RUN)];
    const autre = await seed();
    expect(await etat({ ...qui, ownerUserId: autre.owner.id }, doute)).toEqual(
      doute,
    );
    expect(await etat({ ...qui, threadId: randomUUID() }, doute)).toEqual(
      doute,
    );
    await database.insert(approvalRequests).values({
      ...bob,
      id: randomUUID(),
      runId: randomUUID(),
    });
    expect(await etat(qui, doute)).toEqual(doute);
    expect(await demandes(s.owner.id)).toHaveLength(3);
  }, 30_000);
});
