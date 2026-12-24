// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1907) : l'action d'un collègue IA appelé en relais, autorisée par la personne, se fait une
 * fois, et ce qu'il en dit revient dans la conversation.
 *
 * Le collègue appelé travaille dans un fil à lui, qu'aucune conversation ne porte, et son relais finit
 * quand il s'arrête sur la carte. La reprise cherchait la conversation avec ce fil : elle ne la trouvait
 * pas, l'action autorisée n'était jamais faite, et la personne n'en savait rien.
 *
 * Réels, sur Postgres : la file des relais, leur livraison et leur retour, la coordination branchée par
 * `wireCoordination`, la porte des validations, leur magasin et la boucle des reprises, l'exécuteur du
 * serveur, la recherche des conversations. Joués : le modèle, l'application, le poste et le bureau des
 * relais.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { HeadlessToolsMiddleware } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { Observable } from "rxjs";
import { z } from "zod";
import {
  mintRunAssertion,
  readApprovedRunAssertion,
} from "../src/agents/callback-token";
import { wireCoordination } from "../src/agents/coordination-wiring";
import { HANDOFF_KIND, type HandoffDesk } from "../src/agents/handoff";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import { createHandoffRunner } from "../src/agents/handoff-runner";
import { signHandoffDeliveryRun } from "../src/agents/handoff-signing";
import { botNamesFrom } from "../src/agents/handoff-wiring";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createRendreAuDemandeur,
  createRenouvelerLeRelais,
} from "../src/agents/reponse-apres-relais";
import { createSignRunForActor } from "../src/agents/signature-du-tour";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import {
  createAuditStore,
  handoffInitiator,
  PERSON_INITIATOR,
} from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { loadConfig, loadServerConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createPeopleStore } from "../src/people/store";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import { PRIVATE_SHARE_TOOL_REF } from "../src/proactive/private-share";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const KEY = loadConfig(testEnvironment()).keyEncryptionKey;
const prefix = `action-relais-${randomUUID().slice(0, 8)}`;
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profiles,
  createThreadIdentity("test-deployment"),
);
const store = createApprovalStore(database);
const service = createApprovalService(store);
const queue = createWorkQueue(database);
const auditStore = createAuditStore(database);
const { channelSourceForRun, sourceForCoordinationRun } =
  createRunSources(database);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

const people: string[] = [];
const bots: string[] = [];
const canaux: string[] = [];
/** Ce que l'application, le poste et le bureau des relais ont reçu. */
const faits: string[] = [];
/** Ce qui arrive dans la conversation, au nom de qui. */
const arrives: { threadId: string; de?: string; text: string }[] = [];
/** Les suites données au collègue IA appelé. */
const suites: string[] = [];
/** Ce que le collègue appelé fait en plus dans son tour repris : une seconde action. */
const secondes: ((
  owner: string,
  botId: string,
  suite: ApprovalContinuation,
) => Promise<unknown>)[] = [];
beforeEach(() => {
  faits.length = 0;
  arrives.length = 0;
  suites.length = 0;
});

const { coordination, coordinationForActor } = wireCoordination({
  handoffDesk: {
    send: async ({ target, envelope }: Parameters<HandoffDesk["send"]>[0]) => {
      faits.push(`relais : ${target} : ${envelope.task}`);
      return { ok: true, to: target, toName: target };
    },
  } as never,
  config: loadServerConfig({
    ...testEnvironment(),
    OPENBOT_SERVICES: "instance",
    // Le plafond par défaut n'offre pas de second relais.
    BOT_HANDOFF_MAX_DEPTH: "2",
  }),
  approvalService: service,
  agentProfileStore: profiles,
  actorFor,
  channelSourceForRun,
  database,
  pluginStore: { botsReachableFrom: async () => ["un-autre"] } as never,
  bootAuditStore: auditStore,
  peopleStore: createPeopleStore(database, []),
  sourceForCoordinationRun,
  channelStore,
  notify: async () => {},
});

/** L'application connectée : la porte d'abord, comme `pluginStore.callTool`. */
const application = async (
  actorId: string,
  botId: string,
  args: Record<string, unknown>,
) => {
  await service.gate({
    actorId,
    botId,
    toolRef: "notes/create_page",
    effect: "write",
    scope: "notes:write",
    args,
    target: { kind: "page", id: "p1" },
  });
  faits.push(`page : ${args.titre}`);
  return { text: "Page créée.", isError: false };
};
/** Une commande de l'ordinateur, par la même porte. */
const poste = (actorId: string, botId: string) => ({
  definition: {
    name: "computer_run",
    description: "Lance une commande.",
    parameters: z.object({}).passthrough(),
  },
  execute: async (args: unknown) => {
    await service.gate({
      actorId,
      botId,
      toolRef: "computer_run",
      effect: "execute",
      scope: "workspace",
      args: args as Record<string, unknown>,
      target: { kind: "command", id: "c1" },
    });
    faits.push("commande");
    return "Commande faite.";
  },
});
const execute = createApprovedActionExecutor({
  sourceFor: sourceForCoordinationRun,
  gate: service.gate,
  computerTools: async (actorId, botId) => [poste(actorId, botId) as never],
  hostTools: () => [],
  callTool: ({ actorId, botId, args }) => application(actorId, botId, args),
  credentialActorFor: async (id) => id,
  spendOneTimeConsent: async () => {},
  coordinationCall: (input) => coordination.call(input),
  apresAccord: (input) => coordination.apresAccord(input),
  relaisPermis: (run) => coordination.relaisPermis(run),
  readRun: (value) => readApprovedRunAssertion(value, KEY),
  answer: (result) => result.text,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});

/** Le modèle du collègue appelé : un seul appel d'outil. */
class Modele extends AbstractAgent {
  constructor(
    private readonly outil: string,
    private readonly args: Record<string, unknown>,
  ) {
    super();
  }
  run({ threadId, runId }: RunAgentInput) {
    const toolCallId = randomUUID();
    return new Observable<BaseEvent>((abonne) => {
      for (const event of [
        { type: EventType.RUN_STARTED, threadId, runId },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: this.outil,
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          delta: JSON.stringify(this.args),
        },
        { type: EventType.TOOL_CALL_END, toolCallId },
        { type: EventType.RUN_FINISHED, threadId, runId },
      ])
        abonne.next(event as BaseEvent);
      abonne.complete();
    });
  }
}

const REPLICA = `${prefix}-relais`;
/** La file des relais d'un serveur, dont le collègue appelé demande `outil`. */
const relais = (outil: string, args: Record<string, unknown>) =>
  createHandoffRunner({
    ecart: async () => null,
    queue,
    owner: REPLICA,
    auditStore,
    sign: (work, claim) => signHandoffDeliveryRun(work, KEY, undefined, claim),
    delivery: createHandoffDelivery({
      ecart: async () => null,
      admission: serverTurnAdmission,
      agentFor: async ({ actorId, botId, fromBotId, initiator }) => {
        const agent = new Modele(outil, args);
        const page = {
          definition: {
            name: "create_page",
            description: "Crée une page.",
            parameters: z.object({}).passthrough(),
          },
          execute: async (recus: unknown) =>
            (
              await application(
                actorId,
                botId,
                recus as Record<string, unknown>,
              )
            ).text,
        };
        agent.use(
          (input, next) =>
            new Observable<BaseEvent>((abonne) => {
              void coordinationForActor(actorId)(botId, input)
                .then((coordonnes) =>
                  new HeadlessToolsMiddleware(
                    [
                      page,
                      poste(actorId, botId),
                      ...coordonnes.map(({ name, execute: lancer }) => ({
                        definition: {
                          name,
                          description: name,
                          parameters: z.object({}).passthrough(),
                        },
                        execute: lancer,
                      })),
                    ] as never,
                    handoffInitiator(fromBotId, initiator),
                  )
                    .run(input, next)
                    .subscribe(abonne),
                )
                .catch((error: unknown) => abonne.error(error));
            }),
        );
        return agent;
      },
      history: async () => [],
      newRunId: () => randomUUID(),
      mintThreadId: () => randomUUID(),
      lock: {
        acquire: async ({ runId }) => ({ runId }),
        renew: async () => {},
        release: async () => {},
      },
      announce: async ({ threadId, answeredBy, text }) => {
        arrives.push({ threadId, de: answeredBy, text });
      },
      runner: {
        run: ({ agent, input }) =>
          new Observable<BaseEvent>((abonne) => {
            (agent as AbstractAgent)
              .runAgent(input as never, {
                onEvent: ({ event }: { event: BaseEvent }) => {
                  abonne.next(event);
                },
              })
              .then(
                () => abonne.complete(),
                (error: unknown) => abonne.error(error),
              );
          }),
      },
    } as Parameters<typeof createHandoffDelivery>[0]),
  });

/** La boucle des reprises, avec le retour au demandeur du serveur. */
const reprendre = createApprovalResumeTick({
  recordDeadlineLine: async () => {},
  ecart: async () => null,
  approvalQueue: queue,
  approvalOwner: `${prefix}-reprises`,
  approvalService: service,
  executeApprovedAction: execute,
  database,
  auditStore,
  responsibilityStore: {} as ResponsibilityStore,
  groupConversations: {
    continueWaiting: (_id, run) => run(),
    closeWaiting: async () => false,
  },
  renouvelerLeRelais: createRenouvelerLeRelais(KEY),
  approvalContinuationRunner: async ({
    continuation,
    ownerUserId,
    agentId,
  }) => {
    suites.push(String(continuation?.result.content));
    const encore = secondes.shift();
    if (encore && continuation)
      await encore(ownerUserId, agentId, continuation.snapshot);
    return { replyText: `Voici : ${continuation?.result.content}` };
  },
  channelStore,
  actorFor,
  sourceForCoordinationRun,
  notify: async () => {},
  rendreAuDemandeur: createRendreAuDemandeur({
    queue,
    encryptionKey: KEY,
    sourceForCoordinationRun,
    botNames: botNamesFrom(database),
  }),
});

async function personne(nom: string) {
  const id = `${prefix}-${nom}-${randomUUID().slice(0, 6)}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: nom });
  people.push(id);
  return id;
}
async function collegue(owner: string, name: string, partage = false) {
  const { id } = await profiles.create(await actorFor(owner), {
    name,
    title: "Test",
    roleDescription: "Répond.",
    visibility: partage ? "public" : "private",
  });
  bots.push(id);
  return id;
}
/** Les lignes de file de cet essai passent d'abord : d'autres suites en laissent. */
const dues = (cle: string) =>
  database
    .update(workItems)
    .set({ runAt: new Date("1980-01-01T00:00:00Z") })
    .where(like(workItems.key, `%${cle}%`));

/** Le relais livré : le collègue appelé demande `outil`, et s'arrête sur sa carte. */
async function jusquALaCarte(
  outil: string,
  args: Record<string, unknown>,
  validations = true,
) {
  const owner = await personne("Alice");
  await store.setEnabled(owner, validations);
  const demandeur = await collegue(owner, "Assistant");
  const appele = await collegue(owner, "Archiviste");
  const conversation = await channelStore.create(await actorFor(owner), [
    demandeur,
  ]);
  canaux.push(conversation.id);
  const key = `${prefix}-${randomUUID()}`;
  await queue.offer({
    kind: HANDOFF_KIND,
    key,
    payload: {
      fromBotId: demandeur,
      toBotId: appele,
      actorId: owner,
      threadId: conversation.threadId,
      depth: 1,
      runId: randomUUID(),
      initiator: { kind: "person" },
      task: "Range la note du mois.",
    },
  });
  await dues(key);
  const livreur = relais(outil, args);
  await livreur.sweep();
  const [ligne] = await database
    .select()
    .from(workItems)
    .where(and(eq(workItems.kind, HANDOFF_KIND), eq(workItems.key, key)));
  // Le relais est fini, son bail rendu, avant que la personne réponde.
  expect(ligne?.finishedAt).toBeInstanceOf(Date);
  const [carte, ...autres] = await store.list(owner);
  if (!carte) throw new Error("La carte devait s'ouvrir.");
  expect(autres).toEqual([]);
  expect(carte.action.threadId).not.toBe(conversation.threadId);
  expect(faits).toEqual([]);
  return { owner, demandeur, appele, conversation, carte, livreur };
}
type Arret = Awaited<ReturnType<typeof jusquALaCarte>>;

async function repondre(
  { owner, livreur }: Arret,
  id: string,
  choix: "allow_once" | "deny",
) {
  await service.decide(owner, id, choix);
  await dues(id);
  await reprendre();
  // Rejouée, la reprise ne refait rien.
  await reprendre();
  await dues(id);
  await livreur.sweep();
}

beforeAll(() => {
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
});
afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      or(
        like(workItems.key, `${prefix}%`),
        sql`${workItems.payload}->>'ownerUserId' in ${people}`,
        sql`${workItems.payload}->>'actorId' in ${people}`,
      ),
    );
  await database
    .delete(channelThreads)
    .where(inArray(channelThreads.channelId, canaux));
  await database.delete(channels).where(inArray(channels.id, canaux));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, bots));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

describe("#1907 : l'action autorisée d'un collègue IA appelé en relais", () => {
  test.each([
    {
      quoi: "une page dans une application",
      outil: "create_page",
      args: { titre: "Note" },
      fait: "page : Note",
      dit: "Page créée.",
    },
    {
      quoi: "une commande de l'ordinateur",
      outil: "computer_run",
      args: { command: "ls" },
      fait: "commande",
      dit: "Commande faite.",
    },
    {
      quoi: "un nouveau relais",
      outil: "message_bot",
      args: { bot: "un-autre", task: "Vérifie la note." },
      fait: "relais : un-autre : Vérifie la note.",
      dit: "It has not replied yet",
    },
  ])(
    "$quoi : faite une fois, et sa réponse revient dans la conversation, à son nom",
    async ({ outil, args, fait, dit }) => {
      const arret = await jusquALaCarte(outil, args);
      await repondre(arret, arret.carte.id, "allow_once");
      expect(faits).toEqual([fait]);
      expect(suites).toHaveLength(1);
      expect(arrives).toEqual([
        {
          threadId: arret.conversation.threadId,
          de: arret.appele,
          text: expect.stringContaining(dit),
        },
      ]);
    },
    30_000,
  );

  test.each([1, 11])(
    "une seconde action, demandée après une première réponse venue au bout de %i min, se fait aussi",
    async (minutes) => {
      const arret = await jusquALaCarte("create_page", { titre: "Une" });
      const lire = (suite: ApprovalContinuation | undefined) =>
        (suite?.forwardedProps as { openbotRun?: unknown } | undefined)
          ?.openbotRun;
      const relaisSigne = readApprovedRunAssertion(
        lire(arret.carte.action.continuation),
        KEY,
      );
      if (!relaisSigne) throw new Error("Le relais signé devait se lire.");
      // La signature telle qu'elle est quand la personne répond.
      const vieille = mintRunAssertion(
        relaisSigne,
        KEY,
        Date.now() - minutes * 60_000,
      );
      await database.execute(
        sql`update approval_requests set action = jsonb_set(action, '{continuation,forwardedProps,openbotRun}', to_jsonb(${vieille}::text)) where id = ${arret.carte.id}`,
      );
      secondes.push((owner, botId, suite) => {
        const runId = randomUUID();
        // Le serveur signe le tour repris d'un collègue IA distant, comme tout tour.
        const openbotRun = createSignRunForActor(KEY)(owner)(
          botId,
          runId,
          suite.threadId,
          lire(suite),
        );
        return withApprovalContext(
          {
            ...suite,
            runId,
            toolCallId: randomUUID(),
            toolName: "create_page",
            args: { titre: "Deux" },
            forwardedProps: { openbotRun },
          },
          () => application(owner, botId, { titre: "Deux" }),
        ).catch(() => undefined);
      });
      await repondre(arret, arret.carte.id, "allow_once");
      const seconde = (await store.list(arret.owner)).find(
        ({ status }) => status === "pending",
      );
      await repondre(arret, seconde?.id ?? "", "allow_once");
      expect(faits).toEqual(["page : Une", "page : Deux"]);
      expect(arrives.at(-1)).toMatchObject({
        threadId: arret.conversation.threadId,
        de: arret.appele,
      });
    },
    30_000,
  );

  test("refusée : rien n'est fait, et la conversation l'apprend", async () => {
    const arret = await jusquALaCarte("create_page", { titre: "Note" });
    await repondre(arret, arret.carte.id, "deny");
    expect(faits).toEqual([]);
    expect(arrives).toHaveLength(1);
    expect(arrives[0]?.text).toContain("declined");
  }, 30_000);

  test("un relais vers le collègue IA d'une autre personne, sans validations : l'accord du partage le fait partir, une fois", async () => {
    const autre = await personne("Bob");
    const sien = await collegue(autre, `Archives-${prefix}`, true);
    const arret = await jusquALaCarte(
      "message_bot",
      { bot: sien, task: "Vérifie la note." },
      false,
    );
    expect(arret.carte.action.toolRef).toBe(PRIVATE_SHARE_TOOL_REF);
    await repondre(arret, arret.carte.id, "allow_once");
    expect(faits).toEqual([`relais : ${sien} : Vérifie la note.`]);
  }, 30_000);

  test("validations activées, vers le collègue IA d'une autre personne : les deux accords, puis il part", async () => {
    const autre = await personne("Bob");
    const sien = await collegue(autre, `Archives2-${prefix}`, true);
    const arret = await jusquALaCarte("message_bot", {
      bot: sien,
      task: "Vérifie la note.",
    });
    await repondre(arret, arret.carte.id, "allow_once");
    expect(faits).toEqual([]);
    const partage = (await store.list(arret.owner)).find(
      ({ status, action }) =>
        status === "pending" && action.toolRef === PRIVATE_SHARE_TOOL_REF,
    );
    await repondre(arret, partage?.id ?? "", "allow_once");
    expect(faits).toEqual([`relais : ${sien} : Vérifie la note.`]);
  }, 30_000);

  test.each<[string, (arret: Arret) => Promise<unknown>]>([
    [
      "la personne a quitté la conversation",
      ({ owner, conversation }) =>
        database
          .delete(channelMemberships)
          .where(
            and(
              eq(channelMemberships.channelId, conversation.id),
              eq(channelMemberships.userId, owner),
            ),
          ),
    ],
    [
      "la conversation est supprimée",
      ({ conversation }) =>
        database
          .update(channels)
          .set({ deletedAt: new Date() })
          .where(eq(channels.id, conversation.id)),
    ],
    [
      "le collègue IA appelé est supprimé",
      ({ appele }) =>
        database
          .update(agentProfiles)
          .set({ deletedAt: new Date() })
          .where(eq(agentProfiles.agentId, appele)),
    ],
    [
      "le relais gardé avec la demande n'est pas signé",
      ({ carte }) =>
        database.execute(
          sql`update approval_requests set action = jsonb_set(action, '{continuation,forwardedProps,openbotRun}', '"faux.relais"') where id = ${carte.id}`,
        ),
    ],
  ])(
    "%s : rien n'est fait",
    async (_cas, changer) => {
      const arret = await jusquALaCarte("create_page", { titre: "Note" });
      await changer(arret);
      await repondre(arret, arret.carte.id, "allow_once");
      expect(faits).toEqual([]);
      expect(suites).toHaveLength(1);
      expect(suites[0]).toContain("Not done");
    },
    30_000,
  );

  test("hors d'un accord en cours d'exécution, un relais fini n'envoie rien : ni question, ni relais", async () => {
    const { owner, carte } = await jusquALaCarte("create_page", {
      titre: "Note",
    });
    const props = carte.action.continuation?.forwardedProps as {
      openbotRun?: unknown;
    };
    const run = readApprovedRunAssertion(props.openbotRun, KEY);
    if (!run) throw new Error("Le relais signé devait se lire.");
    for (const [name, args] of [
      ["ask_person", { question: "Quel mois ?" }],
      ["message_bot", { bot: "un-autre", task: "Vérifie la note." }],
    ] as const) {
      expect(await coordination.apresAccord({ name, args, run })).toMatchObject(
        { isError: true },
      );
      expect(await coordination.call({ name, args, run })).toMatchObject({
        isError: true,
      });
    }
    expect(faits).toEqual([]);
    expect(
      await database
        .select({ key: workItems.key })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "person.question"),
            sql`${workItems.payload}->>'actorId' = ${owner}`,
          ),
        ),
    ).toEqual([]);
  }, 30_000);

  test("le serveur s'arrête pendant la suite : rien n'est refait, et la conversation l'apprend une fois", async () => {
    const arret = await jusquALaCarte("create_page", { titre: "Note" });
    const { id } = arret.carte;
    await service.decide(arret.owner, id, "allow_once");
    await store.consume(arret.owner, id, arret.carte.action.actionDigest ?? "");
    await database
      .update(workItems)
      .set({
        attempts: 1,
        claimedBy: "serveur-arrete",
        leaseUntil: new Date(0),
        updatedAt: sql`now() - interval '1 second'`,
        runAt: new Date("1980-01-01T00:00:00Z"),
      })
      .where(and(eq(workItems.kind, "approval.resume"), eq(workItems.key, id)));
    await reprendre();
    await dues(id);
    await arret.livreur.sweep();
    expect(faits).toEqual([]);
    expect(arrives).toEqual([
      {
        threadId: arret.conversation.threadId,
        de: arret.appele,
        text: expect.stringContaining("cut off partway"),
      },
    ]);
  }, 30_000);
});
