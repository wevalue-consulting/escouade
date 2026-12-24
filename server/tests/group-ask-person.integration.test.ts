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
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  readApprovedRunAssertion,
  readRunAssertion,
} from "../src/agents/callback-token";
import { wireCoordination } from "../src/agents/coordination-wiring";
import { PUT_TO } from "../src/agents/escalation";
import { HANDOFF_KIND } from "../src/agents/handoff";
import { signHandoffDeliveryRun } from "../src/agents/handoff-signing";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { sourceThreadId, withSourceThread } from "../src/agents/source-thread";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createQuestionAuthority } from "../src/approvals/question-authority";
import { resumePersonQuestion } from "../src/approvals/question-resume";
import {
  createApprovalQuestions,
  personQuestionSchema,
} from "../src/approvals/questions";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  ApprovalRefusedError,
  withApprovalContext,
} from "../src/approvals/types";
import { type AuditEventInput, PERSON_INITIATOR } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import {
  createGroupConversations,
  createGroupStore,
  groupSourceForRun,
} from "../src/channels/group";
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
import { deliveryOutbox, pushDevices } from "../src/db/schema/delivery";
import { groupMessages } from "../src/db/schema/group";
import { createDeliveryRouter } from "../src/delivery/router";
import { createDeliveryScopes } from "../src/delivery/scope";
import { createDeliveryStore } from "../src/delivery/store";
import { createServiceDirectory } from "../src/identity/services";
import { createPeopleStore } from "../src/people/store";
import {
  groupScopeForThread,
  sourceMemberships,
} from "../src/plugins/group-source";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import { PRIVATE_SHARE_TOOL_REF } from "../src/proactive/private-share";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * A Bot's question in a conversation with two Bots.
 *
 * The person asked one Bot in a group which area to do first. It asked them back with `ask_person`,
 * and the question was saved, but the Bot told them "I couldn't send a question just now", Activity
 * said "Conversation access has been revoked", and the question waited behind a badge that nothing
 * in the conversation could answer. A Bot in a group works in a thread of its own, and delivery's
 * access check only knew the channel's. Answered from the inbox, the Bot's reply went to that thread
 * and never reached the group.
 *
 * Through the real stores on PostgreSQL: the coordination tools a run is handed, delivery's own
 * access check and outbox, the approval routes, and the group's transcript and turn queue. Only the
 * model is played, as the group's turn runner.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const prefix = `group-ask-${randomUUID()}`;
const owner = `${prefix}-owner`;
const stranger = `${prefix}-stranger`;
const actor: AgentActor = { id: owner, role: "user" };
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});
const createdAgents: string[] = [];
const createdChannels: string[] = [];
/** Questions answered here, whose rows `questions.list` no longer returns. */
const answeredIds: string[] = [];
/** Escouade (#698) : les relais mis en file ici, retirés à la fin. */
const handoffKeys: string[] = [];

const QUESTION =
  "Where are you starting, and which errands are downtown versus in Riverside?";
const ANSWER =
  "From home. Dry cleaning is downtown, groceries are in Riverside.";

const scopes = createDeliveryScopes({
  database,
  people: createPeopleStore(database, []),
  actorFor,
  channels: channelStore,
  bots: profileStore,
});
const router = createDeliveryRouter({
  store: createDeliveryStore(database),
  queue: createWorkQueue(database),
  owner: `${prefix}-delivery`,
  authoriseScope: scopes.authorise,
  scopeFor: scopes.scopeFor,
  runTurn: async () => {
    throw new Error("No inbound delivery runs here.");
  },
  threadBusy: async () => false,
  providers: {},
});

/** The group's turns, with the model played: what each Bot was asked, and what it says. */
const turns: Parameters<TurnRunner>[0][] = [];
/**
 * Escouade (#698) : ce qu'un test lit pendant un tour du groupe, sous le fil d'origine que le tour
 * reçoit, comme un outil appelé à ce moment-là.
 */
let duringTurn: ((input: Parameters<TurnRunner>[0]) => Promise<void>) | null =
  null;
const conversations = createGroupConversations({
  store: createGroupStore(database, () => threadIdentity.mint()),
  queue: createWorkQueue(database),
  owner: `${prefix}-group`,
  roster: async (ownerUserId, channelId) => {
    const channel = await channelStore.get(
      await actorFor(ownerUserId),
      channelId,
    );
    if (!channel || channel.agentIds.length < 2) return null;
    const bots = [];
    for (const agentId of channel.agentIds) {
      const profile = await profileStore.get(
        await actorFor(ownerUserId),
        agentId,
      );
      if (profile) bots.push({ id: agentId, name: profile.name });
    }
    return bots;
  },
  runTurn: async (input) => {
    turns.push(input);
    await duringTurn?.(input);
    return { replyText: "Do downtown first, then Riverside on the way home." };
  },
  caps: { maxDepth: 1, maxPerRun: 2 },
  mayAddress: async () => true,
  auditStore: { insert: async () => undefined },
  createChannel: async (ownerUserId, agentIds) => {
    const channel = await channelStore.create(
      await actorFor(ownerUserId),
      agentIds,
    );
    createdChannels.push(channel.id);
    return channel;
  },
  // Escouade (#663) : personne n'est écartée ici.
  ecart: async () => null,
});

/** The production rule for a saved question's conversation, for a group Bot's thread. */
const authoriseQuestion = async (question: {
  actorId: string;
  botId: string;
  sourceBotId?: string;
  threadId: string;
  channelId?: string;
}) => {
  const source = await groupSourceForRun(database, {
    actorId: question.actorId,
    botId: question.sourceBotId ?? question.botId,
    threadId: question.threadId,
  });
  if (!source || source.channelId !== question.channelId)
    throw new ApprovalRefusedError(
      "That conversation is no longer available to this Bot and person.",
    );
};
const questions = createApprovalQuestions(database, authoriseQuestion);
const approvals = new Hono<{ Variables: AppVariables }>();
approvals.route(
  "/api/approvals",
  createApprovalRoutes(
    createApprovalService(createApprovalStore(database), questions),
    async (context, next) => {
      context.set("actor", {
        id: owner,
        email: `${owner}@example.test`,
        role: "user",
      });
      await next();
    },
  ),
);

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test`, name: "Dana" },
    { id: stranger, email: `${stranger}@example.test`, name: "Sam" },
  ]);
  // The person's phone, so a question that reaches them is told to them there too.
  await createDeliveryStore(database).registerDevice({
    id: `${prefix}-phone`,
    ownerUserId: owner,
    token: `ExponentPushToken[${prefix}]`,
    projectId: "test-project",
    platform: "ios",
  });
});
afterEach(() => {
  turns.length = 0;
});
afterAll(async () => {
  const outbox = await database
    .select({ id: deliveryOutbox.id })
    .from(deliveryOutbox)
    .where(eq(deliveryOutbox.ownerUserId, owner));
  const asked = (await questions.list(owner)).map((question) => question.id);
  const keys = [
    ...outbox.map((row) => row.id),
    ...asked,
    ...answeredIds,
    ...answeredIds.map((id) => `person-response:${id}`),
    ...handoffKeys,
  ];
  if (keys.length)
    await database.delete(workItems).where(inArray(workItems.key, keys));
  await database
    .delete(deliveryOutbox)
    .where(eq(deliveryOutbox.ownerUserId, owner));
  await database.delete(pushDevices).where(eq(pushDevices.ownerUserId, owner));
  for (const id of createdChannels) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  if (createdAgents.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, createdAgents));
    await database.delete(agents).where(inArray(agents.id, createdAgents));
  }
  await database.delete(users).where(inArray(users.id, [owner, stranger]));
  await database.$client.close();
});

async function bot(name: string) {
  const profile = await profileStore.create(actor, {
    name,
    title: "Helper",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

/** Errand Helper and Budget Buddy in one conversation, as the person made it. */
async function group() {
  const errands = await bot("Errand Helper");
  const budget = await bot("Budget Buddy");
  const channel = await conversations.create(owner, {
    agentIds: [errands, budget],
  });
  const store = conversations.store;
  return {
    channelId: channel.id,
    channelThread: (await channelStore.get(actor, channel.id))?.threadId ?? "",
    errands,
    budget,
    errandsThread: await store.thread(owner, channel.id, errands),
    budgetThread: await store.thread(owner, channel.id, budget),
  };
}

/** The coordination tools wired as the server wires them, and the audit rows they write. */
function wired(approvalService: unknown = { store: {} }) {
  const audit: AuditEventInput[] = [];
  const sources = createRunSources(database);
  const { coordination, coordinationForActor } = wireCoordination({
    handoffDesk: {
      send: async () => ({ ok: false, refusal: "No Bot to hand to." }),
    } as never,
    config: loadServerConfig({
      ...testEnvironment(),
      OPENBOT_SERVICES: "Finances,Archives",
    }),
    approvalService: approvalService as never,
    agentProfileStore: profileStore,
    actorFor,
    channelSourceForRun: sources.channelSourceForRun,
    database,
    pluginStore: { botsReachableFrom: async () => [] } as never,
    bootAuditStore: {
      insert: async (event: AuditEventInput) => {
        audit.push(event);
      },
    } as never,
    peopleStore: createPeopleStore(database, []),
    sourceForCoordinationRun: sources.sourceForCoordinationRun,
    channelStore,
    notify: (scope, input) => router.notify(scope, input),
  });
  return { coordination, coordinationForActor, audit };
}

/** The `ask_person` tool a Bot's group turn is handed, wired as the server wires it. */
async function askPerson(botId: string, threadId: string, assertion?: string) {
  const { coordinationForActor, audit } = wired();
  const tools = await coordinationForActor(owner)(botId, {
    threadId,
    runId: randomUUID(),
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: assertion ? { openbotRun: assertion } : {},
  });
  const tool = tools.find((candidate) => candidate.name === "ask_person");
  if (!tool) throw new Error("the group turn was not offered ask_person");
  return { tool, audit };
}

async function waiting(channelId: string) {
  return (await questions.list(owner)).filter(
    (question) => question.channelId === channelId,
  );
}

test("a Bot's question in a group is put to the person, not refused, and their phone is told", async () => {
  const conversation = await group();
  const { tool, audit } = await askPerson(
    conversation.errands,
    conversation.errandsThread,
  );

  const said = await tool.execute({
    question: QUESTION,
    why: "The best order depends on your starting point and where the errands are.",
  });

  // Asked, so the Bot asks it rather than telling the person it could not.
  expect(String(said)).toStartWith(PUT_TO);
  // And Activity records it truly: asked, not "Did not happen".
  expect(audit.map((event) => event.eventType)).toEqual(["agent.escalated"]);

  const [question] = await waiting(conversation.channelId);
  expect(question).toMatchObject({
    question: QUESTION,
    conversationBotId: conversation.errands,
    threadId: conversation.errandsThread,
    channelId: conversation.channelId,
  });
  const told = await database
    .select()
    .from(deliveryOutbox)
    .where(eq(deliveryOutbox.requestId, question?.id ?? ""));
  expect(told).toMatchObject([
    {
      transport: "push",
      kind: "question",
      channelId: conversation.channelId,
      agentId: conversation.errands,
      text: `Errand Helper asks: ${QUESTION}`,
    },
  ]);
});

test("delivery reaches a Bot in its own group thread, and in nothing that is not its own", async () => {
  const conversation = await group();
  const solo = await channelStore.create(actor, [conversation.errands]);
  createdChannels.push(solo.id);
  const scope = {
    ownerUserId: owner,
    channelId: conversation.channelId,
    agentId: conversation.errands,
  };

  // The Bot's own thread in the group, and the group channel's own thread.
  expect(
    await scopes.authorise({ ...scope, threadId: conversation.errandsThread }),
  ).toBe(true);
  expect(
    await scopes.authorise({ ...scope, threadId: conversation.channelThread }),
  ).toBe(true);
  // Not another Bot's thread in the same group, and not for somebody who is not in it.
  expect(
    await scopes.authorise({ ...scope, threadId: conversation.budgetThread }),
  ).toBe(false);
  expect(
    await scopes.authorise({
      ...scope,
      ownerUserId: stranger,
      threadId: conversation.errandsThread,
    }),
  ).toBe(false);
  // A conversation with one Bot, unchanged: its own thread, and not a group thread passed off as it.
  expect(
    await scopes.authorise({
      ...scope,
      channelId: solo.id,
      threadId: solo.threadId,
    }),
  ).toBe(true);
  expect(
    await scopes.authorise({
      ...scope,
      channelId: solo.id,
      threadId: conversation.errandsThread,
    }),
  ).toBe(false);
});

test("la reprise d'une question de relais retrouve le service d'origine après relecture de la file", async () => {
  const origine = await group();
  const destination = await channelStore.create(actor, [origine.errands]);
  createdChannels.push(destination.id);
  const declared = ["Finances", "Archives"];
  await database
    .update(channels)
    .set({ service: "Finances" })
    .where(eq(channels.id, origine.channelId));
  await database
    .update(users)
    .set({ groups: declared })
    .where(eq(users.id, owner));
  const cle = `${prefix}-relais-question`;
  const rep = "replica-question";
  const travail = {
    fromBotId: origine.budget,
    toBotId: origine.errands,
    actorId: owner,
    threadId: destination.threadId,
    sourceThreadId: origine.budgetThread,
    depth: 1,
    runId: randomUUID(),
    task: "Préciser le mois de la note.",
  };
  const file = createWorkQueue(database);
  const lecteurs = groupScopeForThread(database, declared);
  const autoriser = createQuestionAuthority({
    ...createRunSources(database),
    groupScopeOfThread: lecteurs,
    botAvailable: async (id, botId) =>
      !!(await profileStore.get(await actorFor(id), botId)),
  });
  const directory = createServiceDirectory(database, declared, false);
  try {
    await file.offer({ kind: HANDOFF_KIND, key: cle, payload: travail });
    const [prise] = await file.claim({
      kind: HANDOFF_KIND,
      owner: rep,
      leaseMs: 60_000,
      limit: 1,
      only: eq(workItems.key, cle),
      maxAttempts: 1,
    });
    expect(prise?.key).toBe(cle);
    const assertion = signHandoffDeliveryRun(
      travail,
      loadConfig(testEnvironment()).keyEncryptionKey,
      randomUUID(),
      { key: cle, owner: rep },
    );
    const { tool } = await askPerson(origine.errands, randomUUID(), assertion);
    await tool.execute({ question: "Quel mois retenir ?" });
    const apresRedemarrage = createApprovalQuestions(
      database,
      autoriser,
      declared,
    );
    const question = (await apresRedemarrage.list(owner)).find(
      (q) => q.channelId === destination.id,
    );
    if (!question) throw new Error("La question devait être enregistrée.");
    answeredIds.push(question.id);
    expect(
      await apresRedemarrage.respond(owner, question.id, "Mars.", {
        inConversation: true,
      }),
    ).toEqual({ id: question.id, queued: true });
    const [ligne] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "person.response"),
          eq(workItems.key, question.id),
        ),
      );
    if (!ligne) throw new Error("La réponse devait être en file.");
    const sauvee = personQuestionSchema.parse(ligne.payload.question);
    expect(sourceThreadId()).toBeUndefined();
    const servicesLus: string[][] = [];
    await resumePersonQuestion({
      ownerUserId: owner,
      question: sauvee,
      response: "Mars.",
      messageId: `person-response:${question.id}`,
      runTurn: async (input) => {
        expect(input.threadId).toBe(destination.threadId);
        servicesLus.push([
          ...(await sourceMemberships(
            {
              declaredSourceServices: declared,
              sourceServicesOf: directory.servicesOf,
              sourceGroupOfThread: lecteurs,
            },
            owner,
            input.threadId,
          )),
        ]);
        return { replyText: "Mars." };
      },
    });
    expect(servicesLus).toEqual([["Finances"]]);
    await database
      .update(users)
      .set({ groups: ["Archives"] })
      .where(eq(users.id, owner));
    await expect(autoriser(sauvee)).rejects.toMatchObject({
      body: { code: "group.read_only" },
    });
  } finally {
    await database.update(users).set({ groups: [] }).where(eq(users.id, owner));
    await database
      .delete(workItems)
      .where(and(eq(workItems.kind, HANDOFF_KIND), eq(workItems.key, cle)));
  }
});

test("une question de groupe reste ouverte si la personne a quitté le service avant de répondre", async () => {
  const conversation = await group();
  const { tool } = await askPerson(
    conversation.errands,
    conversation.errandsThread,
  );
  await tool.execute({ question: QUESTION });
  const [question] = await waiting(conversation.channelId);
  if (!question) throw new Error("La question devait être ouverte.");
  await database
    .update(channels)
    .set({ service: "Finances" })
    .where(eq(channels.id, conversation.channelId));
  const serviceQuestions = createApprovalQuestions(
    database,
    authoriseQuestion,
    ["Finances"],
  );
  await expect(
    serviceQuestions.respond(owner, question.id, ANSWER),
  ).rejects.toMatchObject({ body: { code: "group.read_only" } });
  expect(
    (await waiting(conversation.channelId)).map((item) => item.id),
  ).toEqual([question.id]);
  expect(
    (await conversations.list(owner, conversation.channelId)).messages,
  ).toEqual([]);
  expect(
    await database
      .select({ id: workItems.key })
      .from(workItems)
      .where(eq(workItems.key, `person-response:${question.id}`)),
  ).toEqual([]);
});

test("an answer goes into the group, and the Bot that asked answers it there", async () => {
  const conversation = await group();
  const { tool } = await askPerson(
    conversation.errands,
    conversation.errandsThread,
  );
  await tool.execute({ question: QUESTION });
  const [question] = await waiting(conversation.channelId);
  if (!question) throw new Error("the question was not saved");
  answeredIds.push(question.id);

  const answered = await approvals.request(
    `/api/approvals/questions/${question.id}/respond`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response: ANSWER }),
    },
  );
  expect(answered.status).toBe(200);

  // Answered: nothing waits on the person any more, so the badge has nothing to count.
  expect(await waiting(conversation.channelId)).toEqual([]);
  // Their words are in the shared transcript, as their own message.
  const before = await conversations.list(owner, conversation.channelId);
  expect(before.messages.at(-1)).toMatchObject({
    agentId: null,
    ownerUserId: owner,
    text: ANSWER,
  });
  // Not resumed out of sight in the Bot's own thread.
  const resumed = await database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, "person.response"),
        eq(workItems.key, question.id),
      ),
    );
  expect(resumed).toEqual([]);

  // The group's next turn is that Bot's alone, told what the answer is to.
  while (await conversations.sweep()) {}
  const here = turns.filter(
    (turn) => turn.routineId === `group:${conversation.channelId}`,
  );
  expect(here.map((turn) => turn.agentId)).toEqual([conversation.errands]);
  expect(here[0]?.threadId).toBe(conversation.errandsThread);
  expect(here[0]?.instruction).toContain(
    `In response to your question: ${QUESTION}\n\n${ANSWER}`,
  );
  const after = await conversations.list(owner, conversation.channelId);
  expect(after.messages.at(-1)).toMatchObject({
    agentId: conversation.errands,
    status: "completed",
    text: "Do downtown first, then Riverside on the way home.",
  });
});

/**
 * Escouade (#698) : la question d'un collègue IA appelé en relais.
 *
 * Errand Helper, dans le groupe, passe le relais à l'Archiviste, qui n'est pas du groupe. L'Archiviste
 * pose une question à la personne qui a écrit. L'autorisation du run reconnaissait le relais signé,
 * mais la route de la question ne cherchait sa conversation qu'avec l'identifiant de l'Archiviste :
 * le fil de groupe est celui d'Errand Helper, et la question était refusée (« That question could
 * not reach its source conversation. »). La personne ne la recevait pas.
 *
 * Réels : les outils de coordination branchés par `wireCoordination`, la file des relais et son bail,
 * la file des questions, la règle d'une question enregistrée (`createQuestionAuthority`), la réponse
 * (`createApprovalQuestions`), le groupe et ses tours, la remise au téléphone. Seul le modèle est
 * joué. L'instance déclare deux services, « Finances » et « Archives » ; la personne est des deux, et
 * le groupe est des finances.
 */
describe("#698 : la question d'un collègue IA appelé en relais", () => {
  const declared = ["Finances", "Archives"];
  const KEY = loadConfig(testEnvironment()).keyEncryptionKey;
  const REPLICA = `${prefix}-relais`;
  const relays = createWorkQueue(database);
  const groupScopes = groupScopeForThread(database, declared);
  const directory = createServiceDirectory(database, declared, false);
  /** La règle d'une question enregistrée, branchée comme dans `index.ts`. */
  const authority = createQuestionAuthority({
    ...createRunSources(database),
    groupScopeOfThread: groupScopes,
    botAvailable: async (id, botId) =>
      !!(await profileStore.get(await actorFor(id), botId)),
  });
  const answers = createApprovalQuestions(database, authority, declared);
  /** Les services qu'un outil appelé pendant le tour lit, comme la porte des sources partagées. */
  const servicesOfTheTurn = async () => [
    ...(await sourceMemberships(
      {
        declaredSourceServices: declared,
        sourceServicesOf: directory.servicesOf,
        sourceGroupOfThread: groupScopes,
      },
      owner,
    )),
  ];

  beforeEach(async () => {
    await database
      .update(users)
      .set({ groups: declared })
      .where(eq(users.id, owner));
  });
  afterEach(async () => {
    duringTurn = null;
    await database.update(users).set({ groups: [] }).where(eq(users.id, owner));
  });

  /** Le groupe des finances, et l'Archiviste, qui n'en est pas. */
  async function financeGroup() {
    const conversation = await group();
    await database
      .update(channels)
      .set({ service: "Finances" })
      .where(eq(channels.id, conversation.channelId));
    return { ...conversation, archivist: await bot("Archiviste") };
  }

  /**
   * Un relais de `from` à `to`, mis en file et pris comme le fait le bureau des relais, et l'assertion
   * signée que reçoit le tour du collègue appelé. `sign` signe un autre run que celui de la file.
   */
  async function relay(input: {
    from: string;
    to: string;
    threadId: string;
    sourceThreadId?: string;
  }) {
    const key = `${prefix}-relais-${randomUUID()}`;
    const work = {
      fromBotId: input.from,
      toBotId: input.to,
      actorId: owner,
      threadId: input.threadId,
      ...(input.sourceThreadId ? { sourceThreadId: input.sourceThreadId } : {}),
      depth: 1,
      runId: randomUUID(),
      initiator: { kind: "person" as const },
      task: "Retrouver la note du mois.",
    };
    handoffKeys.push(key);
    await relays.offer({ kind: HANDOFF_KIND, key, payload: work });
    const [claimed] = await relays.claim({
      kind: HANDOFF_KIND,
      owner: REPLICA,
      leaseMs: 60_000,
      limit: 1,
      only: eq(workItems.key, key),
      maxAttempts: 1,
    });
    if (claimed?.key !== key) throw new Error("Le relais devait être pris.");
    const sign = (over: Partial<typeof work> = {}) =>
      signHandoffDeliveryRun({ ...work, ...over }, KEY, randomUUID(), {
        key,
        owner: REPLICA,
      });
    return { key, work, assertion: sign(), sign };
  }

  /** Le tour du collègue appelé pose sa question, sous le fil d'origine que le relais lui donne. */
  async function askInRelay(
    hop: Awaited<ReturnType<typeof relay>>,
    question: string,
  ) {
    const { tool, audit } = await askPerson(
      hop.work.toBotId,
      randomUUID(),
      hop.assertion,
    );
    const said = await withSourceThread(
      hop.work.sourceThreadId ?? hop.work.threadId,
      () => tool.execute({ question }),
    );
    return { said: String(said), audit };
  }

  async function savedPayload(id: string) {
    const [row] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(and(eq(workItems.kind, "person.question"), eq(workItems.key, id)));
    return row?.payload;
  }

  async function queuedResponses(id: string) {
    return database
      .select({ key: workItems.key })
      .from(workItems)
      .where(and(eq(workItems.kind, "person.response"), eq(workItems.key, id)));
  }

  test("dans un groupe, la question du collègue appelé en relais rejoint le groupe, pour la personne qui a écrit, et sa réponse revient au collègue du groupe, sous le service du groupe", async () => {
    const conversation = await financeGroup();
    const hop = await relay({
      from: conversation.errands,
      to: conversation.archivist,
      threadId: conversation.errandsThread,
      sourceThreadId: conversation.errandsThread,
    });

    const { said, audit } = await askInRelay(hop, QUESTION);

    // Posée, et non refusée : l'Archiviste le dit, et le registre l'inscrit comme posée.
    expect(said).toStartWith(PUT_TO);
    expect(audit.map((event) => event.eventType)).toEqual(["agent.escalated"]);
    // Dans le groupe, pour la personne qui a écrit, au nom du collègue du groupe qui a passé le relais.
    const [question] = await waiting(conversation.channelId);
    if (!question) throw new Error("La question devait attendre la personne.");
    answeredIds.push(question.id);
    expect(question).toMatchObject({
      question: QUESTION,
      botId: conversation.archivist,
      conversationBotId: conversation.errands,
      threadId: conversation.errandsThread,
      channelId: conversation.channelId,
    });
    expect(await questions.list(stranger)).toEqual([]);
    // Le bail du relais a servi à la trouver ; il ne reste pas avec elle.
    const payload = await savedPayload(question.id);
    expect(payload).toMatchObject({
      actorId: owner,
      sourceBotId: conversation.errands,
    });
    expect(payload).not.toHaveProperty("handoff");
    // La ligne du groupe et le téléphone de la personne la disent au nom du collègue du groupe.
    const [line] = await database
      .select({ agentId: channels.lastMessageAgentId })
      .from(channels)
      .where(eq(channels.id, conversation.channelId));
    expect(line?.agentId).toBe(conversation.errands);
    expect(
      await database
        .select({
          agentId: deliveryOutbox.agentId,
          channelId: deliveryOutbox.channelId,
          text: deliveryOutbox.text,
        })
        .from(deliveryOutbox)
        .where(eq(deliveryOutbox.requestId, question.id)),
    ).toEqual([
      {
        agentId: conversation.errands,
        channelId: conversation.channelId,
        text: `Archiviste asks: ${QUESTION}`,
      },
    ]);

    // La réponse, donnée dans la conversation, entre dans le groupe : rien ne part en file à part.
    expect(
      await answers.respond(owner, question.id, ANSWER, {
        inConversation: true,
      }),
    ).toEqual({ id: question.id, queued: true });
    expect(await waiting(conversation.channelId)).toEqual([]);
    expect(
      (await conversations.list(owner, conversation.channelId)).messages.at(-1),
    ).toMatchObject({ agentId: null, ownerUserId: owner, text: ANSWER });
    expect(await queuedResponses(question.id)).toEqual([]);

    // Le tour suivant du groupe est celui d'Errand Helper, dans son fil, sous le service du groupe.
    const read: string[][] = [];
    duringTurn = async (input) => {
      if (input.routineId === `group:${conversation.channelId}`)
        read.push(await servicesOfTheTurn());
    };
    while (await conversations.sweep()) {}
    const here = turns.filter(
      (turn) => turn.routineId === `group:${conversation.channelId}`,
    );
    expect(here.map((turn) => turn.agentId)).toEqual([conversation.errands]);
    expect(here[0]?.threadId).toBe(conversation.errandsThread);
    expect(here[0]?.instruction).toContain(
      `In response to your question: ${QUESTION}\n\n${ANSWER}`,
    );
    expect(read).toEqual([["Finances"]]);
  });

  test("la réponse à la question d'un relais suit les droits du moment : refusée hors du service du groupe, puis hors du groupe, et rien ne part", async () => {
    const conversation = await financeGroup();
    const hop = await relay({
      from: conversation.errands,
      to: conversation.archivist,
      threadId: conversation.errandsThread,
      sourceThreadId: conversation.errandsThread,
    });
    await askInRelay(hop, QUESTION);
    const [question] = await waiting(conversation.channelId);
    if (!question) throw new Error("La question devait attendre la personne.");

    // Sortie du service des finances : le groupe est en lecture seule pour elle.
    await database
      .update(users)
      .set({ groups: ["Archives"] })
      .where(eq(users.id, owner));
    await expect(
      answers.respond(owner, question.id, ANSWER, { inConversation: true }),
    ).rejects.toMatchObject({ body: { code: "group.read_only" } });

    // De retour dans le service, mais retirée du groupe : la conversation n'est plus la sienne.
    await database
      .update(users)
      .set({ groups: declared })
      .where(eq(users.id, owner));
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, conversation.channelId),
          eq(channelMemberships.userId, owner),
        ),
      );
    await expect(
      answers.respond(owner, question.id, ANSWER, { inConversation: true }),
    ).rejects.toMatchObject({
      body: { code: "approval.question_source_changed" },
    });

    // La question attend toujours, à écarter ; ni le groupe ni la file n'ont reçu la réponse.
    expect(
      (await waiting(conversation.channelId)).map((item) => item.id),
    ).toEqual([question.id]);
    expect(
      await database
        .select({ id: groupMessages.id })
        .from(groupMessages)
        .where(eq(groupMessages.channelId, conversation.channelId)),
    ).toEqual([]);
    expect(await queuedResponses(question.id)).toEqual([]);
  });

  test("sans autorisation, l'Archiviste ne pose rien au groupe : sans relais signé, relais au bail expiré, relais signé pour un autre fil", async () => {
    const conversation = await financeGroup();
    const { coordination, coordinationForActor, audit } = wired();
    const ask = (run: Parameters<typeof coordination.call>[0]["run"]) =>
      coordination.call({
        name: "ask_person",
        args: { question: QUESTION },
        run,
      });

    // Sans relais : l'Archiviste n'a pas de fil dans ce groupe, et l'outil ne lui est pas offert.
    const unsigned = {
      botId: conversation.archivist,
      actorId: owner,
      runId: randomUUID(),
      threadId: conversation.errandsThread,
      depth: 0,
    };
    expect(
      await coordinationForActor(owner)(conversation.archivist, {
        threadId: conversation.errandsThread,
        runId: unsigned.runId,
        messages: [],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      }),
    ).toEqual([]);
    const refusals = [await ask(unsigned)];

    // Un relais dont le bail a expiré : un autre réplica peut l'avoir repris.
    const lapsed = await relay({
      from: conversation.errands,
      to: conversation.archivist,
      threadId: conversation.errandsThread,
      sourceThreadId: conversation.errandsThread,
    });
    await database
      .update(workItems)
      .set({ leaseUntil: sql`now() - interval '1 minute'` })
      .where(
        and(eq(workItems.kind, HANDOFF_KIND), eq(workItems.key, lapsed.key)),
      );
    const lapsedRun = readRunAssertion(lapsed.assertion, KEY);
    if (!lapsedRun) throw new Error("L'assertion devait se lire.");
    refusals.push(await ask(lapsedRun));

    // Un relais en cours, mais signé pour le fil d'un autre collègue du groupe.
    const elsewhere = await relay({
      from: conversation.errands,
      to: conversation.archivist,
      threadId: conversation.errandsThread,
      sourceThreadId: conversation.errandsThread,
    });
    const elsewhereRun = readRunAssertion(
      elsewhere.sign({ threadId: conversation.budgetThread }),
      KEY,
    );
    if (!elsewhereRun) throw new Error("L'assertion devait se lire.");
    refusals.push(await ask(elsewhereRun));

    for (const refusal of refusals) {
      expect(refusal?.isError).toBe(true);
      expect(refusal?.text).toContain(
        "This run no longer has permission to coordinate work in this conversation.",
      );
    }
    expect(
      audit.map((event) => [event.eventType, event.payload?.reason]),
    ).toEqual([
      ["mcp.callback_refused", "coordination_scope_refused"],
      ["mcp.callback_refused", "coordination_scope_refused"],
      ["mcp.callback_refused", "coordination_scope_refused"],
    ]);
    expect(await waiting(conversation.channelId)).toEqual([]);
  });

  test("dans une conversation à un collègue IA, la question d'un relais va où va une question ordinaire : même conversation, réponse continuée ici ou reprise par le collègue de la conversation, services de la personne", async () => {
    const errands = await bot("Errand Helper");
    const archivist = await bot("Archiviste");
    const solo = await channelStore.create(actor, [errands]);
    createdChannels.push(solo.id);
    const hop = await relay({
      from: errands,
      to: archivist,
      threadId: solo.threadId,
    });
    const asks = {
      ordinaire: async (question: string) => {
        const { tool } = await askPerson(errands, solo.threadId);
        return String(await tool.execute({ question }));
      },
      relais: async (question: string) =>
        (await askInRelay(hop, question)).said,
    };

    for (const [kind, ask] of Object.entries(asks)) {
      const here = `${kind} : quel mois retenir ?`;
      const later = `${kind} : quel dossier ouvrir ?`;
      expect(await ask(here)).toStartWith(PUT_TO);
      expect(await ask(later)).toStartWith(PUT_TO);
      const asked = (await waiting(solo.id)).filter((question) =>
        question.question.startsWith(kind),
      );
      // La même conversation, au nom du même collègue, quel que soit celui qui a demandé.
      expect(
        asked.map((question) => ({
          channelId: question.channelId,
          threadId: question.threadId,
          conversationBotId: question.conversationBotId,
        })),
      ).toEqual([
        {
          channelId: solo.id,
          threadId: solo.threadId,
          conversationBotId: errands,
        },
        {
          channelId: solo.id,
          threadId: solo.threadId,
          conversationBotId: errands,
        },
      ]);
      answeredIds.push(...asked.map((question) => question.id));
      const byText = new Map(
        asked.map((question) => [question.question, question.id]),
      );
      const hereId = byText.get(here) ?? "";
      const laterId = byText.get(later) ?? "";

      // Répondue dans la conversation ouverte : elle y continue, comme le tour de la personne.
      expect(
        await answers.respond(owner, hereId, "Mars.", { inConversation: true }),
      ).toEqual({ id: hereId, continueHere: true });
      expect(await queuedResponses(hereId)).toEqual([]);

      // Répondue depuis « Vous attendent » : reprise par le collègue de la conversation, dans son
      // fil, avec les services de la personne, puisque ce n'est pas un groupe.
      expect(await answers.respond(owner, laterId, "Le dossier 12.")).toEqual({
        id: laterId,
        queued: true,
      });
      const [row] = await database
        .select({ payload: workItems.payload })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "person.response"),
            eq(workItems.key, laterId),
          ),
        );
      if (!row) throw new Error("La réponse devait être en file.");
      const saved = personQuestionSchema.parse(row.payload.question);
      const resumed: {
        agentId: string;
        threadId: string;
        services: string[];
      }[] = [];
      await resumePersonQuestion({
        ownerUserId: owner,
        question: saved,
        response: "Le dossier 12.",
        messageId: `person-response:${laterId}`,
        runTurn: async (input) => {
          resumed.push({
            agentId: input.agentId,
            threadId: input.threadId,
            services: await servicesOfTheTurn(),
          });
          return { replyText: "J'ouvre le dossier 12." };
        },
      });
      expect(resumed).toEqual([
        { agentId: errands, threadId: solo.threadId, services: declared },
      ]);
    }
  });

  /**
   * Escouade (#942) : le groupe a deux personnes. La question du collègue appelé passe donc par la carte
   * du partage privé, et le relais finit avant que la personne réponde. L'accord pose alors la question.
   * Réels en plus : le magasin des validations, la carte, sa reprise et l'exécuteur du serveur.
   */
  describe("#942 : dans un groupe à plusieurs personnes, l'accord du partage pose la question", () => {
    const store = createApprovalStore(database);
    const service = createApprovalService(store);
    const { coordination, coordinationForActor, audit } = wired(service);
    const execute = createApprovedActionExecutor({
      sourceFor: createRunSources(database).sourceForCoordinationRun,
      gate: service.gate,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: async () => {
        throw new Error("une question n'est pas un appel d'application");
      },
      credentialActorFor: async (actorId) => actorId,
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

    beforeEach(() => {
      audit.length = 0;
    });
    afterAll(async () => {
      const ids = (await store.list(owner)).map((request) => request.id);
      if (ids.length)
        await database.delete(workItems).where(inArray(workItems.key, ids));
    });

    const ajouter = (channelId: string, userId: string) =>
      database.insert(channelMemberships).values({ channelId, userId });
    const retirer = (channelId: string, userId: string) =>
      database
        .delete(channelMemberships)
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, userId),
          ),
        );

    /** La question posée dans le fil du relais, jusqu'à sa carte ; puis le relais finit. */
    async function jusquALaCarte(over: { forwardedProps?: unknown } = {}) {
      const conversation = await financeGroup();
      await ajouter(conversation.channelId, stranger);
      const hop = await relay({
        from: conversation.errands,
        to: conversation.archivist,
        threadId: conversation.errandsThread,
        sourceThreadId: conversation.errandsThread,
      });
      const args = { question: `${QUESTION} ${randomUUID()}` };
      const toolCallId = randomUUID();
      const snapshot: ApprovalContinuation = {
        runId: randomUUID(),
        // Le fil de travail du collègue appelé, qu'aucune conversation ne porte.
        threadId: randomUUID(),
        toolCallId,
        toolName: "ask_person",
        args,
        messages: [
          {
            id: "a1",
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: toolCallId,
                type: "function",
                function: {
                  name: "ask_person",
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
        ],
        state: {},
        context: [],
        forwardedProps: { openbotRun: hop.assertion },
      };
      const tools = await coordinationForActor(owner)(conversation.archivist, {
        ...snapshot,
        tools: [],
      });
      const tool = tools.find(({ name }) => name === "ask_person");
      if (!tool) throw new Error("La question devait être offerte au relais.");
      const said = await withSourceThread(conversation.errandsThread, () =>
        withApprovalContext(
          "forwardedProps" in over
            ? { ...snapshot, forwardedProps: over.forwardedProps }
            : snapshot,
          () => tool.execute(args),
        ),
      );
      expect(String(said)).toContain("That was not put to anybody yet");
      expect(await waiting(conversation.channelId)).toEqual([]);
      const carte = (await store.list(owner)).find(
        (request) => request.action.toolCallId === toolCallId,
      );
      if (!carte) throw new Error("La carte devait s'ouvrir.");
      // Le relais finit : son bail est rendu avant la réponse de la personne.
      expect(
        await relays.finish({
          kind: HANDOFF_KIND,
          key: hop.key,
          owner: REPLICA,
        }),
      ).toBe(true);
      return { conversation, hop, args, carte, snapshot };
    }

    async function reprendre(id: string) {
      const rendus: { content: string; error?: string }[] = [];
      await service.resume(owner, id, {
        validate: (action) =>
          service.validateReentry(action, () => execute(action)),
        execute,
        continue: async ({ result }) => {
          rendus.push(result);
        },
      });
      return rendus;
    }

    test("autorisée une fois, elle arrive dans le groupe, une seule fois, pour la personne qui a écrit ; le bail reste fermé", async () => {
      const { conversation, hop, args, carte } = await jusquALaCarte();
      await service.decide(owner, carte.id, "allow_once");
      const [rendu, ...autres] = await reprendre(carte.id);
      expect(autres).toEqual([]);
      // Une réponse sans erreur, et rien d'autre.
      expect(Object.keys(rendu ?? {})).toEqual(["content"]);
      expect(rendu?.content).toStartWith(PUT_TO);

      const [question, ...deTrop] = await waiting(conversation.channelId);
      expect(deTrop).toEqual([]);
      if (!question) throw new Error("La question devait arriver.");
      answeredIds.push(question.id);
      expect(question).toMatchObject({
        question: args.question,
        botId: conversation.archivist,
        conversationBotId: conversation.errands,
        threadId: conversation.errandsThread,
        channelId: conversation.channelId,
      });
      expect(await questions.list(stranger)).toEqual([]);
      expect(await savedPayload(question.id)).not.toHaveProperty("handoff");
      // Le registre ne garde pas le texte, que d'autres liraient (#560).
      expect(audit.map((event) => event.eventType)).toEqual([
        "agent.escalated",
      ]);
      expect(JSON.stringify(audit)).not.toContain(args.question);
      // Rejouée, elle ne repart pas, et le relais fini ne coordonne plus rien.
      expect(await reprendre(carte.id)).toEqual([]);
      expect(await waiting(conversation.channelId)).toHaveLength(1);
      const run = readRunAssertion(hop.assertion, KEY);
      if (!run) throw new Error("L'assertion devait se lire.");
      expect(
        await coordination.call({ name: "ask_person", args, run }),
      ).toMatchObject({ isError: true });

      // Sa réponse entre dans le groupe, comme à une seule personne (#698).
      expect(
        await answers.respond(owner, question.id, ANSWER, {
          inConversation: true,
        }),
      ).toEqual({ id: question.id, queued: true });
      expect(
        (await conversations.list(owner, conversation.channelId)).messages.at(
          -1,
        ),
      ).toMatchObject({ ownerUserId: owner, text: ANSWER });
    }, 30_000);

    type Arrivee = Awaited<ReturnType<typeof jusquALaCarte>>;
    test.each<[string, (arrivee: Arrivee) => Promise<unknown>]>([
      [
        "la personne a quitté le groupe",
        ({ conversation }) => retirer(conversation.channelId, owner),
      ],
      [
        "la personne a quitté le service du groupe",
        () =>
          database
            .update(users)
            .set({ groups: ["Archives"] })
            .where(eq(users.id, owner)),
      ],
      [
        "le collègue appelé n'est plus disponible",
        ({ conversation }) =>
          database
            .update(agentProfiles)
            .set({ deletedAt: new Date() })
            .where(eq(agentProfiles.agentId, conversation.archivist)),
      ],
      [
        "une personne de plus lirait la question",
        async ({ conversation }) => {
          const id = `${prefix}-tiers-${randomUUID()}`;
          tiers.push(id);
          await database
            .insert(users)
            .values({ id, email: `${id}@example.test`, name: "Tiers" });
          await ajouter(conversation.channelId, id);
        },
      ],
      [
        "un membre en a remplacé un autre",
        async ({ conversation }) => {
          const id = `${prefix}-tiers-${randomUUID()}`;
          tiers.push(id);
          await database
            .insert(users)
            .values({ id, email: `${id}@example.test`, name: "Tiers" });
          await retirer(conversation.channelId, stranger);
          await ajouter(conversation.channelId, id);
        },
      ],
      [
        "la conversation a été supprimée",
        ({ conversation }) =>
          database
            .update(channels)
            .set({ deletedAt: new Date() })
            .where(eq(channels.id, conversation.channelId)),
      ],
    ])("%s depuis la carte : rien n'est posé", async (_cas, changer) => {
      const arrivee = await jusquALaCarte();
      await changer(arrivee);
      await service.decide(owner, arrivee.carte.id, "allow_once");
      const [rendu] = await reprendre(arrivee.carte.id);
      expect(rendu?.error).toBeDefined();
      expect(await waiting(arrivee.conversation.channelId)).toEqual([]);
    });
    const tiers: string[] = [];
    afterAll(async () => {
      if (tiers.length)
        await database.delete(users).where(inArray(users.id, tiers));
    });

    test("refusée à la carte : rien n'est posé", async () => {
      const { conversation, carte } = await jusquALaCarte();
      await service.decide(owner, carte.id, "deny");
      const [rendu] = await reprendre(carte.id);
      expect(rendu?.error).toBeDefined();
      expect(await waiting(conversation.channelId)).toEqual([]);
    });

    test("sans relais signé pour ce collègue et cette personne : l'accord ne pose rien", async () => {
      const conversation = await financeGroup();
      const autre = await relay({
        from: conversation.errands,
        to: conversation.budget,
        threadId: conversation.errandsThread,
      });
      for (const forwardedProps of [
        {},
        { openbotRun: "faux.relais" },
        // Signé, mais pour un autre collègue IA.
        { openbotRun: autre.assertion },
      ]) {
        const arrivee = await jusquALaCarte({ forwardedProps });
        await service.decide(owner, arrivee.carte.id, "allow_once");
        const [rendu] = await reprendre(arrivee.carte.id);
        expect(rendu?.error).toBeDefined();
        expect(await waiting(arrivee.conversation.channelId)).toEqual([]);
      }
    }, 30_000);

    test("hors d'un accord en cours d'exécution, un relais fini ne pose rien", async () => {
      const { conversation, hop, args } = await jusquALaCarte();
      const run = readRunAssertion(hop.assertion, KEY);
      if (!run) throw new Error("L'assertion devait se lire.");
      expect(
        await coordination.apresAccord({ name: "ask_person", args, run }),
      ).toMatchObject({
        isError: true,
      });
      expect(await waiting(conversation.channelId)).toEqual([]);
    });
  });
});
