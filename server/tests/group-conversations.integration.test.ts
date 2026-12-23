import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TexteLu } from "@openbot/shared/textes-lus";
import type { TurnReply, TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AuditEventInput } from "../src/audit";
import {
  createGroupConversations,
  createGroupRoutes,
  createGroupStore,
  GROUP_REPLY_DECLINED,
  GROUP_REPLY_NOT_ALLOWED,
  GROUP_REPLY_NOT_SHOWN,
  GROUP_TURN_KIND,
  GroupNotFoundError,
  GroupRefusedError,
  groupRelayNotSent,
  groupSourceForRun,
} from "../src/channels/group";
import { initializeGroupServices } from "../src/channels/group-service";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { refusPlafond } from "../src/consommation/budget";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_SEND_AGAIN,
} from "../src/proactive/private-share";
import { createTeamBots } from "../src/team-bots/team-bots";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const prefix = `group-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];

afterEach(async () => {
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  if (createdAgents.length) {
    const ids = createdAgents.splice(0);
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});
afterAll(async () => {
  await database.$client.close();
});

async function person(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Group Test" });
  createdUsers.push(id);
  return { id, role: "user" };
}
async function bot(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Tester",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

function service(options: {
  replies: Record<
    string,
    (
      input: Parameters<TurnRunner>[0],
    ) => string | TurnReply | Promise<string | TurnReply>
  >;
  declaredServices?: string[];
  maxDepth?: number;
  granted?: boolean;
  auditFails?: boolean;
  privateShare?: Parameters<typeof createGroupConversations>[0]["privateShare"];
  listenForConsent?: Parameters<
    typeof createGroupConversations
  >[0]["listenForConsent"];
  activity?: Parameters<typeof createGroupConversations>[0]["activity"];
}) {
  const calls: Parameters<TurnRunner>[0][] = [];
  const audit: AuditEventInput[] = [];
  const scopedChannelStore = createChannelStore(
    database,
    profileStore,
    threadIdentity,
    options.declaredServices,
  );
  const conversations = createGroupConversations({
    store: createGroupStore(
      database,
      () => threadIdentity.mint(),
      options.declaredServices,
    ),
    queue: createWorkQueue(database),
    owner: `${prefix}-replica`,
    // The production wiring's roster, against the real channel and profile stores.
    roster: async (ownerUserId, channelId) => {
      const actor: AgentActor = { id: ownerUserId, role: "user" };
      const channel = await channelStore.get(actor, channelId);
      if (!channel || channel.agentIds.length < 2) return null;
      const bots = [];
      for (const agentId of channel.agentIds) {
        const profile = await profileStore.get(actor, agentId);
        if (profile)
          bots.push({
            id: agentId,
            name: profile.name,
            ownerUserId: profile.ownerUserId,
            visibility: profile.visibility,
          });
      }
      return bots;
    },
    runTurn: async (input) => {
      calls.push(input);
      const reply = options.replies[input.agentId];
      if (!reply) throw new Error(`unexpected Bot ${input.agentId}`);
      const said = await reply(input);
      return typeof said === "string" ? { replyText: said } : said;
    },
    caps: { maxDepth: options.maxDepth ?? 1, maxPerRun: 2 },
    mayAddress: async () => options.granted ?? true,
    auditStore: {
      insert: async (event) => {
        if (options.auditFails) throw new Error("audit store unavailable");
        audit.push(event);
      },
    },
    createChannel: async (ownerUserId, agentIds, selectedService) => {
      const channel = await scopedChannelStore.create(
        { id: ownerUserId, role: "user" },
        agentIds,
        undefined,
        selectedService,
      );
      createdChannels.push(channel.id);
      return channel;
    },
    progressEveryMs: 0,
    ...(options.privateShare ? { privateShare: options.privateShare } : {}),
    ...(options.listenForConsent
      ? { listenForConsent: options.listenForConsent }
      : {}),
    ...(options.activity ? { activity: options.activity } : {}),
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
  });
  return { conversations, calls, audit };
}

async function drain(conversations: { sweep(): Promise<boolean> }) {
  for (let i = 0; i < 10 && (await conversations.sweep()); i++) {}
}

/**
 * A Bot's partial text is written in the background while its turn runs, so it reaches the
 * transcript one commit after the Bot says it, and on a busy CI database that commit has taken longer
 * than any fixed sleep. Read again until it shows, as the app's own poll does, and hand back what was
 * last read, so an assertion on it still fails when the text never arrives. The deadline is well
 * inside the test's own five seconds, so that failure names the text rather than a timeout.
 */
async function readUntil(
  read: () => Promise<string>,
  done: (seen: string) => boolean,
  timeoutMs = 2_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let seen = await read();
  while (!done(seen) && Date.now() < deadline) {
    await Bun.sleep(10);
    seen = await read();
  }
  return seen;
}

describe("group conversations in PostgreSQL", () => {
  test("le groupe ancien garde le premier service commun dans l'ordre déclaré et reste en lecture seule sans service commun", async () => {
    const a = await person();
    const b = await person();
    const agentIds = [await bot(a, "Ada"), await bot(a, "Grace")];
    const ancien = service({ replies: {} }).conversations;
    const actuel = service({
      replies: {},
      declaredServices: ["Finances", "Archives"],
    }).conversations;
    const groupe = await ancien.create(a.id, { agentIds });
    const autre = await ancien.create(a.id, { agentIds });
    for (const { id } of [groupe, autre])
      await ancien.addMember(a.id, id, { email: `${b.id}@example.test` });
    await database
      .update(users)
      .set({ groups: ["Archives", "Finances"] })
      .where(inArray(users.id, [a.id, b.id]));
    // Exercer le démarrage sans conserver d'affectation sur les groupes d'autres suites de la base.
    const annuler = new Error("essai de démarrage terminé");
    await expect(
      database.transaction(async (tx) => {
        await initializeGroupServices(tx, ["Finances", "Archives"]);
        expect(
          await tx
            .select({ service: channels.service })
            .from(channels)
            .where(eq(channels.id, groupe.id)),
        ).toEqual([{ service: "Finances" }]);
        throw annuler;
      }),
    ).rejects.toBe(annuler);
    expect(await actuel.list(a.id, groupe.id)).toMatchObject({
      service: "Finances",
      readOnly: false,
    });
    await database.update(users).set({ groups: [] }).where(eq(users.id, b.id));
    expect(await actuel.list(b.id, groupe.id)).toMatchObject({
      service: "Finances",
      readOnly: true,
      readOnlyReason: "left_service",
    });
    // Escouade (#944) : classé à cette lecture même, le groupe sans service commun le dit déjà.
    expect(await actuel.list(a.id, autre.id)).toMatchObject({
      service: null,
      readOnly: true,
      readOnlyReason: "no_common_service",
    });
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, b.id));
    expect(await actuel.list(b.id, autre.id)).toMatchObject({
      service: null,
      readOnly: true,
    });
    expect(await actuel.list(b.id, groupe.id)).toMatchObject({
      service: "Finances",
      readOnly: false,
    });
  });

  test("le changement de service pendant la réponse arrête sa publication et le tour du collègue suivant", async () => {
    const a = await person();
    const premier = await bot(a, "Ada");
    const second = await bot(a, "Grace");
    const services = ["Finances", "Archives"];
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, a.id));
    const { conversations, calls } = service({
      declaredServices: services,
      replies: {
        [premier]: async () => {
          await database
            .update(users)
            .set({ groups: ["Archives"] })
            .where(eq(users.id, a.id));
          return "Réponse préparée avant le changement.";
        },
        [second]: () => "Suite.",
      },
    });
    const agentIds = [premier, second];
    await expect(
      conversations.create(a.id, { agentIds, service: "Archives" }),
    ).rejects.toBeInstanceOf(GroupRefusedError);
    const groupe = await conversations.create(a.id, {
      agentIds,
      service: "Finances",
    });
    const membre = await person();
    const email = `${membre.id}@example.test`;
    await expect(
      conversations.addMember(a.id, groupe.id, { email }),
    ).rejects.toMatchObject({
      body: {
        code: "group.outside_service",
        error: `${email} ne fait pas partie du service Finances : elle ne peut pas rejoindre ce groupe.`,
      },
    });
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, membre.id));
    expect(await conversations.addMember(a.id, groupe.id, { email })).toEqual({
      userId: membre.id,
    });
    await conversations.send(a.id, groupe.id, {
      id: `${prefix}-changement`,
      text: "Relire la note.",
    });
    await drain(conversations);
    expect(calls.map((c) => c.agentId)).toEqual([premier]);
    const lu = await conversations.list(a.id, groupe.id);
    expect(lu).toMatchObject({ service: "Finances", readOnly: true });
    expect(lu.messages.map((m) => m.text)).toEqual([
      "Relire la note.",
      "Ce groupe est en lecture seule.",
    ]);
    await expect(
      conversations.send(a.id, groupe.id, {
        id: `${prefix}-apres`,
        text: "Suite.",
      }),
    ).rejects.toBeInstanceOf(GroupRefusedError);
  });

  test("une validation en attente ne reprend pas le tour d'une personne qui a quitté le service", async () => {
    const a = await person();
    const premier = await bot(a, "Ada");
    const agentIds = [premier, await bot(a, "Grace")];
    const { conversations } = service({
      declaredServices: ["Finances"],
      replies: {},
    });
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, a.id));
    const groupe = await conversations.create(a.id, {
      agentIds,
      service: "Finances",
    });
    const approvalId = `${prefix}-validation-service`;
    const tour = {
      ownerUserId: a.id,
      channelId: groupe.id,
      agentIds: [premier],
      messageId: `${prefix}-attente`,
      text: "Valider.",
    };
    await conversations.store.start(tour, premier, null);
    await conversations.store.finish(
      `${tour.messageId}:${premier}`,
      "",
      "waiting",
      { approvalId },
    );
    await database.update(users).set({ groups: [] }).where(eq(users.id, a.id));
    let reprises = 0;
    await conversations.continueWaiting(approvalId, async () => {
      reprises++;
      return { replyText: "Suite." };
    });
    expect(reprises).toBe(0);
    expect((await conversations.list(a.id, groupe.id)).messages).toMatchObject([
      { status: "failed", text: "Ce groupe est en lecture seule." },
    ]);
  });

  test("two Bots answer one person, see each other, and answer each other within the depth cap", async () => {
    const owner = await person();
    const named = new Map([
      [await bot(owner, "Ada"), "Ada"],
      [await bot(owner, "Grace"), "Grace"],
    ]);
    // The group answers in its roster order, which is the channel's Bot order.
    const [ada = "", grace = ""] = [...named.keys()].sort();
    const A = named.get(ada) ?? "";
    const G = named.get(grace) ?? "";
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls, audit } = service({
      replies: {
        [ada]: () => `Draft ready. @${G} can you check the numbers?`,
        [grace]: (input) =>
          input.initiator?.kind === "handoff"
            ? `Numbers checked. @${A} looks right.`
            : "I will review the draft.",
      },
    });

    const messageId = `${prefix}-m1`;
    await conversations.send(owner.id, channel.id, {
      id: messageId,
      text: "Plan the launch",
    });
    await drain(conversations);

    // Person turn: the first Bot then the second, then the second again because the first addressed
    // it (depth 1). Its mention back is at the depth cap, so it is refused and audited, not run.
    expect(calls.map((call) => call.agentId)).toEqual([ada, grace, grace]);
    expect(calls[0]?.threadId).not.toBe(calls[1]?.threadId);
    expect(calls[1]?.threadId).toBe(calls[2]?.threadId);
    expect(String(calls[1]?.userMessage?.content)).toContain(
      `"speaker":"${A}"`,
    );
    expect(calls[2]?.initiator).toEqual({
      kind: "handoff",
      id: ada,
      origin: { kind: "person" },
    });
    expect(String(calls[2]?.userMessage?.content)).toContain(
      `${A} addressed you`,
    );

    const { messages, bots } = await conversations.list(owner.id, channel.id);
    expect(bots.map((row) => row.name).sort()).toEqual(["Ada", "Grace"]);
    // Escouade (#560) : à qui est chaque collègue IA reste au serveur, la réponse ne change pas.
    expect(bots.map((row) => Object.keys(row).sort())).toEqual([
      ["id", "name"],
      ["id", "name"],
    ]);
    expect(messages.map((row) => [row.agentId, row.status, row.text])).toEqual([
      [null, "completed", "Plan the launch"],
      [ada, "completed", `Draft ready. @${G} can you check the numbers?`],
      [grace, "completed", "I will review the draft."],
      [grace, "completed", `Numbers checked. @${A} looks right.`],
    ]);
    expect(audit.map((event) => event.eventType)).toEqual([
      "agent.handoff_offered",
      "agent.handoff_refused",
    ]);
    // Escouade (#560) : le propriétaire seul dans le groupe, et ses deux collègues IA privés : le
    // relais reste à une seule personne, et sa ligne garde la réponse relayée, comme avant.
    expect(audit[0]?.payload).toEqual({
      bot: ada,
      from: ada,
      to: grace,
      run: expect.any(String),
      depth: 1,
      task: `Draft ready. @${G} can you check the numbers?`,
      group: channel.id,
      // Escouade (#587) : la marque qui garde la réponse relayée à la lecture du registre.
      ownerOnly: true,
    });
    expect(audit[1]?.payload.reason).toBe("depth_cap");

    // A group Bot's thread authorises its own coordination callbacks, and no one else's.
    const threadId = calls[0]?.threadId ?? "";
    expect(
      await groupSourceForRun(database, {
        threadId,
        actorId: owner.id,
        botId: ada,
      }),
    ).toEqual({ channelId: channel.id, botId: ada });
    expect(
      await groupSourceForRun(database, {
        threadId,
        actorId: owner.id,
        botId: grace,
      }),
    ).toBeNull();

    // Resending the same message is one message, not a second turn.
    await conversations.send(owner.id, channel.id, {
      id: messageId,
      text: "Plan the launch",
    });
    await drain(conversations);
    expect(calls).toHaveLength(3);
  });

  /*
   * Escouade (#562, spec 16) : le tour de B lancé par `@B` est un tour nouveau, comme un relais vers
   * l'avant. Il ne dit pas à la porte d'admission qu'il poursuit un tour admis (`continuing`), donc
   * le budget de jetons le contrôle (`consommation.integration.test.ts`), et son refus finit sa ligne
   * comme celui d'un tour de profondeur 0 : échouée, avec la phrase du refus.
   */
  test("Escouade (#562) : le tour de B lancé par @B passe le budget, et son refus se montre comme celui d'un tour de la personne", async () => {
    const owner = await person();
    const named = new Map([
      [await bot(owner, "Ada"), "Ada"],
      [await bot(owner, "Grace"), "Grace"],
    ]);
    const [ada = "", grace = ""] = [...named.keys()].sort();
    const G = named.get(grace) ?? "";
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const refus = refusPlafond(1000, 1000);
    const { conversations, calls } = service({
      replies: {
        [ada]: () => `Draft ready. @${G} can you check the numbers?`,
        [grace]: (input) => {
          if (input.initiator?.kind === "handoff") throw new Error(refus);
          return "I will review the draft.";
        },
      },
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-budget-1`,
      text: "Plan the launch",
    });
    await drain(conversations);

    expect(calls.map((call) => call.agentId)).toEqual([ada, grace, grace]);
    expect(calls[2]?.initiator?.kind).toBe("handoff");
    expect(calls[2]?.depth).toBe(1);
    // Aucun tour du groupe ne se dit la suite d'un tour admis : le budget les contrôle tous.
    expect(calls.map((call) => call.continuing)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const { messages } = await conversations.list(owner.id, channel.id);
    expect(messages.at(-1)).toMatchObject({
      agentId: grace,
      status: "failed",
      text: refus,
    });

    // Le même refus sur le tour de la personne finit sa ligne de la même façon.
    const seconde = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(seconde.id);
    const personne = service({
      replies: {
        [ada]: () => {
          throw new Error(refus);
        },
        [grace]: () => "I will review the draft.",
      },
    });
    await personne.conversations.send(owner.id, seconde.id, {
      id: `${prefix}-budget-2`,
      text: "Plan the launch",
    });
    await drain(personne.conversations);
    const lignes = (await personne.conversations.list(owner.id, seconde.id))
      .messages;
    expect(lignes.find((row) => row.agentId === ada)).toMatchObject({
      status: "failed",
      text: refus,
    });
  });

  /*
   * Escouade (#560) : une autre personne lit le groupe. La réponse relayée lui a été montrée, et le
   * registre, lu par les administrateurs, n'en garde que la longueur : ni la réponse, ni rien d'elle.
   */
  test("with another person in the group, a relay's audit row keeps the length of the reply, never the reply", async () => {
    const owner = await person();
    const teammate = await person();
    const named = new Map([
      [await bot(owner, "Ada"), "Ada"],
      [await bot(owner, "Grace"), "Grace"],
    ]);
    const [ada = "", grace = ""] = [...named.keys()].sort();
    const G = named.get(grace) ?? "";
    const confided = `The note on case ${randomUUID()} says no.`;
    const reply = `${confided} @${G} can you check?`;
    const { conversations, audit } = service({
      replies: { [ada]: () => reply, [grace]: () => "Checked." },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });

    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-relay-shared`,
      text: "Where are we?",
    });
    await drain(conversations);

    const offered = audit.filter(
      (event) => event.eventType === "agent.handoff_offered",
    );
    expect(offered.map((event) => event.payload)).toEqual([
      {
        bot: ada,
        from: ada,
        to: grace,
        run: expect.any(String),
        depth: 1,
        characters: reply.length,
        group: channel.id,
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain(confided);
  });

  test("a person's message that starts with a skill's command states it for each Bot's turn, and a peer's never does", async () => {
    const owner = await person();
    const named = new Map([
      [await bot(owner, "Ada"), "Ada"],
      [await bot(owner, "Grace"), "Grace"],
    ]);
    const [ada = "", grace = ""] = [...named.keys()].sort();
    const G = named.get(grace) ?? "";
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls } = service({
      replies: {
        // A peer reply that starts with a command and hands on: the hop it starts picks nothing.
        [ada]: () => `/pirate-haiku @${G} your turn`,
        [grace]: () => "Arrr.",
      },
    });

    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-skill`,
      text: "/pirate-haiku write about my morning coffee",
    });
    await drain(conversations);

    // The Bot's message starts with the group's framing, so the command is stated beside it. Which
    // skill it is, and whether the Bot holds it, the server's runtime decides (picked-skill.ts).
    expect(String(calls[0]?.userMessage?.content)).toStartWith("You are ");
    expect(calls.map((call) => [call.agentId, call.skill])).toEqual([
      [ada, "pirate-haiku"],
      [grace, "pirate-haiku"],
      [grace, undefined],
    ]);

    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-no-skill`,
      text: "please /pirate-haiku about tea",
    });
    await drain(conversations);
    expect(calls.slice(3).map((call) => call.skill)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("another person cannot read, post into, or borrow the group's threads", async () => {
    const owner = await person();
    const stranger = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls } = service({
      replies: { [ada]: () => "hi", [grace]: () => "hello" },
    });
    await expect(conversations.list(stranger.id, channel.id)).rejects.toThrow(
      GroupNotFoundError,
    );
    await expect(
      conversations.send(stranger.id, channel.id, {
        id: `${prefix}-intruder`,
        text: "let me in",
      }),
    ).rejects.toThrow(GroupNotFoundError);
    await expect(
      conversations.send(owner.id, channel.id, {
        id: `${prefix}-wrong-bot`,
        text: "only you",
        agentId: "not-in-this-group",
      }),
    ).rejects.toThrow(GroupRefusedError);

    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-only-ada`,
      text: "only Ada please",
      agentId: ada,
    });
    await drain(conversations);
    expect(calls.map((call) => call.agentId)).toEqual([ada]);
    expect(
      await groupSourceForRun(database, {
        threadId: calls[0]?.threadId,
        actorId: stranger.id,
        botId: ada,
      }),
    ).toBeNull();

    // Over HTTP the refusal is the same not-found as a channel that does not exist.
    const routes = createGroupRoutes(conversations, async (context, next) => {
      context.set("actor", {
        id: context.req.header("x-test-user") ?? "",
      } as never);
      await next();
    });
    const asStranger = await routes.request(`/${channel.id}`, {
      headers: { "x-test-user": stranger.id },
    });
    expect(asStranger.status).toBe(404);
    const asOwner = await routes.request(`/${channel.id}`, {
      headers: { "x-test-user": owner.id },
    });
    expect(asOwner.status).toBe(200);
    expect(
      ((await asOwner.json()) as { messages: unknown[] }).messages,
    ).toHaveLength(2);
  });

  test("without a Bot-to-Bot grant a mention is audited and refused", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls, audit } = service({
      granted: false,
      replies: { [ada]: () => "@Grace over to you", [grace]: () => "ok" },
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-ungranted`,
      text: "go",
      agentId: ada,
    });
    await drain(conversations);
    expect(calls.map((call) => call.agentId)).toEqual([ada]);
    expect(audit.map((event) => event.payload.reason)).toEqual(["not_granted"]);
    expect(
      (
        await database
          .select()
          .from(workItems)
          .where(eq(workItems.kind, GROUP_TURN_KIND))
      ).filter((row) => row.key.startsWith(prefix) && row.key.includes(">")),
    ).toEqual([]);
  });
  test("Escouade (#409) : un collègue IA nommé au-delà du plafond par tour est refusé sous le même code que le bureau des relais, `fanout_cap`", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const hopper = await bot(owner, "Hopper");
    const lovelace = await bot(owner, "Lovelace");
    const channel = await channelStore.create(owner, [
      ada,
      grace,
      hopper,
      lovelace,
    ]);
    createdChannels.push(channel.id);
    // Le harnais permet deux collègues IA par tour (`maxPerRun: 2`) : le troisième nommé est refusé.
    const { conversations, audit } = service({
      replies: {
        [ada]: () => "@Grace @Hopper @Lovelace à vous",
        [grace]: () => "ok",
        [hopper]: () => "ok",
        [lovelace]: () => "ok",
      },
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-plafond`,
      text: "go",
      agentId: ada,
    });
    await drain(conversations);
    const refus = audit.filter(
      (event) => event.eventType === "agent.handoff_refused",
    );
    expect(refus.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        target: lovelace,
        reason: "fanout_cap",
        group: channel.id,
      }),
    ]);
  });
  test("a fault after a reply is saved still posts its consent cards and hands it on", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls } = service({
      replies: { [ada]: () => "@Grace over to you", [grace]: () => "ok" },
      // Only Ada's saved reply fails to reach the activity feed; the person's message still does.
      activity: async (_turn, agentId) => {
        if (agentId === ada) throw new Error("activity feed unavailable");
      },
      listenForConsent: (_ownerUserId, agentId) => () =>
        agentId === ada
          ? [{ botId: ada, serverId: "gmail", message: "Ada needs your mail." }]
          : [],
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-activity-fault`,
      text: "go",
      agentId: ada,
    });
    await drain(conversations);
    const { messages } = await conversations.list(owner.id, channel.id);
    expect(
      messages.find((row) => row.agentId === ada && !row.consent),
    ).toMatchObject({
      status: "completed",
      text: "@Grace over to you",
    });
    expect(messages.some((row) => row.consent?.serverId === "gmail")).toBe(
      true,
    );
    expect(calls.some((call) => call.agentId === grace)).toBe(true);
  });

  test("a fault handing a saved reply on does not write over the reply", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations } = service({
      auditFails: true,
      replies: { [ada]: () => "@Grace over to you", [grace]: () => "ok" },
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-relay-fault`,
      text: "go",
      agentId: ada,
    });
    await drain(conversations);
    const reply = (
      await conversations.list(owner.id, channel.id)
    ).messages.find((row) => row.agentId === ada);
    expect(reply).toMatchObject({
      status: "completed",
      text: "@Grace over to you",
    });
  });
  test("un relais que le registre refuse n'est pas mis en file, et l'autre collègue IA ne répond pas (#549)", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);
    const { conversations, calls } = service({
      auditFails: true,
      replies: { [ada]: () => "@Grace over to you", [grace]: () => "ok" },
    });
    const lignes: string[] = [];
    const avant = console.error;
    console.error = (...args: unknown[]) =>
      void lignes.push(args.map(String).join(" "));
    try {
      await conversations.send(owner.id, channel.id, {
        id: `${prefix}-relay-refused`,
        text: "go",
        agentId: ada,
      });
      await drain(conversations);
    } finally {
      console.error = avant;
    }
    expect(calls.map((call) => call.agentId)).toEqual([ada]);
    const relais = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, GROUP_TURN_KIND),
          sql`${workItems.payload}->>'channelId' = ${channel.id}`,
          sql`${workItems.payload}->>'fromAgentId' = ${ada}`,
        ),
      );
    expect(relais).toEqual([]);
    expect(lignes.join("\n")).toContain("changement-refuse-sans-trace");
    // Une ligne de la conversation le dit : les membres la lisent, et Ada la relit à son tour suivant.
    const { messages } = await conversations.list(owner.id, channel.id);
    expect(
      messages
        .filter((row) => row.agentId === ada)
        .map((row) => [row.status, row.text]),
    ).toEqual([
      ["completed", "@Grace over to you"],
      ["failed", groupRelayNotSent("Grace")],
    ]);
  });
  test("Bots answer in the order chosen, or in the order a message names them", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const linus = await bot(owner, "Linus");
    const { conversations, calls } = service({
      replies: { [ada]: () => "a", [grace]: () => "g", [linus]: () => "l" },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [linus, ada, grace],
    });
    expect(
      (await conversations.list(owner.id, channel.id)).bots.map((b) => b.id),
    ).toEqual([linus, ada, grace]);
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-all`,
      text: "everyone",
    });
    await drain(conversations);
    expect(calls.map((call) => call.agentId)).toEqual([linus, ada, grace]);
    calls.length = 0;
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-named`,
      text: "@Grace first, then @Ada",
    });
    await drain(conversations);
    expect(calls.map((call) => call.agentId)).toEqual([grace, ada]);
  });

  /*
   * Escouade (#739) : ce que le guide des agents dit de `@Nom`, de plusieurs `@Nom` et d'une puce,
   * dans une conversation de groupe (`docs/guide/agents.md`, « Qui répond »).
   */
  test("Escouade (#739) : un @Nom compte n'importe où, plusieurs @Nom répondent dans l'ordre écrit, une puce l'emporte", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const linus = await bot(owner, "Linus");
    const { conversations, calls } = service({
      replies: { [ada]: () => "a", [grace]: () => "g", [linus]: () => "l" },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [linus, ada, grace],
    });
    const answering = async (
      id: string,
      text: string,
      agentId?: string,
    ): Promise<string[]> => {
      calls.length = 0;
      await conversations.send(owner.id, channel.id, {
        id: `${prefix}-739-${id}`,
        text,
        ...(agentId ? { agentId } : {}),
      });
      await drain(conversations);
      return calls.map((call) => call.agentId);
    };

    // `@Nom` au milieu du message, en minuscules : ce seul collègue IA répond.
    expect(await answering("milieu", "Merci. @grace, tu relis ?")).toEqual([
      grace,
    ]);
    // Plusieurs `@Nom` : dans l'ordre écrit, et un nom écrit deux fois ne répond qu'une fois.
    expect(
      await answering("plusieurs", "@Ada d'abord, puis @Linus, et @Ada encore"),
    ).toEqual([ada, linus]);
    // `@` collé à un mot, ou un nom qu'aucun collègue IA du groupe ne porte : tous répondent.
    expect(
      await answering("adresse", "Écrivez à jo@grace.fr ou à @Personne"),
    ).toEqual([linus, ada, grace]);
    // Une puce : son seul collègue IA répond, même si le texte en nomme d'autres.
    expect(
      await answering("puce", "@Linus regarde, pas @Ada ni @Grace", linus),
    ).toEqual([linus]);
  });

  test("partial text is visible while a Bot runs, an approval resumes into the row, and a relayed answer is attributed", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    let seenMidRun = "";
    let channelId = "";
    const { conversations, calls } = service({
      replies: {
        [ada]: async (input) => {
          input.onText?.("Hal");
          seenMidRun = await readUntil(
            async () =>
              (await conversations.list(owner.id, channelId)).messages.at(-1)
                ?.text ?? "",
            (text) => text === "Hal",
          );
          return "Hallo";
        },
        [grace]: () => {
          throw new HeadlessToolSuspension("Waiting for your approval.", {
            kind: "approval",
            approvalId: `${prefix}-approval`,
          });
        },
      },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    channelId = channel.id;
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-stream`,
      text: "hello",
    });
    await drain(conversations);
    expect(seenMidRun).toBe("Hal");
    let { messages } = await conversations.list(owner.id, channel.id);
    expect(messages.map((row) => row.status)).toEqual([
      "completed",
      "completed",
      "waiting",
    ]);

    await conversations.continueWaiting(`${prefix}-approval`, async () => ({
      replyText: "Approved and done.",
    }));
    ({ messages } = await conversations.list(owner.id, channel.id));
    expect(messages.at(-1)).toMatchObject({
      agentId: grace,
      status: "completed",
      text: "Approved and done.",
    });

    const adaThread = calls[0]?.threadId ?? "";
    const relayed = {
      threadId: adaThread,
      actorId: owner.id,
      agentId: grace,
      text: "Grace's answer, relayed.",
    };
    expect(await conversations.announceHandoff(relayed)).toBe(true);
    expect(await conversations.announceHandoff(relayed)).toBe(true);
    ({ messages } = await conversations.list(owner.id, channel.id));
    const lines = messages.filter((row) => row.text === relayed.text);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ agentId: ada, answeredBy: grace });
    expect(
      await conversations.announceHandoff({
        ...relayed,
        threadId: "not-a-group",
      }),
    ).toBe(false);
  });

  test("a member can add another signed-in person, who then reads the shared transcript", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const { conversations } = service({
      replies: { [ada]: () => "a", [grace]: () => "g" },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    await expect(conversations.list(teammate.id, channel.id)).rejects.toThrow(
      GroupNotFoundError,
    );
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, {
      email: row?.email.toUpperCase(),
    });
    const seen = await conversations.list(teammate.id, channel.id);
    // The owner's private Bots stay private: the teammate reads, but cannot run them.
    expect(seen.bots).toEqual([]);
    await expect(
      conversations.addMember(teammate.id, channel.id, {
        email: "nobody@example.test",
      }),
    ).rejects.toThrow(GroupRefusedError);
  });
  test("with another person in the group, a reply waits for the owner's permission before anyone sees it", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    let decision: "pending" | "approved" | "denied" = "pending";
    const opened: unknown[] = [];
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async (action) => {
          opened.push(action);
          // Escouade (#432) : décidée comme le magasin la décide, avec sa réponse : seule une
          // demande accordée vaut accord.
          return {
            id: `${prefix}-share`,
            status: decision,
            decision:
              decision === "approved"
                ? "allow_once"
                : decision === "denied"
                  ? "deny"
                  : null,
            // Escouade (#458) : repris, il a rendu la consigne de renvoyer, utilisable une fois.
            result:
              decision === "approved"
                ? { content: PRIVATE_SHARE_SEND_AGAIN }
                : null,
            action: {},
          } as never;
        },
        list: async () => [],
        // Escouade (#458) : l'accord à usage unique, utilisé par l'appel de la réponse retenue.
        useOnce: async () => "claimed",
        rules: async () => [],
      },
    });
    const { conversations } = service({
      replies: {
        [ada]: (input) =>
          String(input.userMessage?.content).includes("everyone")
            ? "From your notes: the launch slipped."
            : "All quiet.",
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });

    // Alone in the group, nothing is asked.
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-alone`,
      text: "status?",
      agentId: ada,
    });
    await drain(conversations);
    expect(opened).toHaveLength(0);

    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-shared`,
      text: "status for everyone?",
      agentId: ada,
    });
    await drain(conversations);
    const seen = await conversations.list(teammate.id, channel.id);
    const held = seen.messages.at(-1);
    expect(held).toMatchObject({ agentId: ada, status: "waiting", text: "" });
    expect(JSON.stringify(seen)).not.toContain("launch slipped");

    decision = "approved";
    await conversations.continueWaiting(`${prefix}-share`, async () => {
      throw new Error("a held reply is shown, not re-run");
    });
    const after = await conversations.list(teammate.id, channel.id);
    expect(after.messages.at(-1)).toMatchObject({
      status: "completed",
      text: "From your notes: the launch slipped.",
    });
  });
  /*
   * Escouade (#1787, spec 25 §3) : l'écran d'un groupe n'a aucun résultat d'outil. Le serveur joint à
   * une réponse les versions de Légifrance qu'elle cite, et seulement quand elle est montrée : elles
   * disent ce qu'elle contient, et une réponse retenue ne se dit à personne avant l'accord.
   */
  test("Escouade (#1787) : les versions de Légifrance d'une réponse arrivent avec elle, jamais avant ni sans elle", async () => {
    const LU: TexteLu = {
      lecture: "lu",
      lien: "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006390091",
      reference:
        "article L2121-7 du code général des collectivités territoriales",
      base: "LEGI",
      cid: "LEGIARTI000006390088",
      version: "LEGIARTI000006390091",
      debut: "2020-01-01",
      resultat: "en-vigueur",
      dateDemandee: "2026-12-21",
      luLe: "2026-12-21",
    };
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    let decision: "pending" | "approved" | "denied" = "pending";
    let demande = 0;
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async () =>
          ({
            id: `${prefix}-textes-${demande}`,
            status: decision,
            decision:
              decision === "approved"
                ? "allow_once"
                : decision === "denied"
                  ? "deny"
                  : null,
            result:
              decision === "approved"
                ? { content: PRIVATE_SHARE_SEND_AGAIN }
                : null,
            action: {},
          }) as never,
        list: async () => [],
        useOnce: async () => "claimed",
        rules: async () => [],
      },
    });
    const reponse = `Selon [l'article](${LU.lien}).`;
    let joue = "";
    let vueEnCours: unknown;
    let channelId = "";
    const { conversations } = service({
      replies: {
        [ada]: async (input) => {
          if (joue === "rien") return "Rien à citer.";
          if (joue === "validation")
            throw new HeadlessToolSuspension("Waiting for your approval.", {
              kind: "approval",
              approvalId: `${prefix}-textes-validation`,
            });
          input.onText?.(reponse);
          await readUntil(
            async () =>
              (await conversations.list(owner.id, channelId)).messages.at(-1)
                ?.text ?? "",
            (vu) => vu === reponse,
          );
          vueEnCours = (
            await conversations.list(owner.id, channelId)
          ).messages.at(-1);
          return { replyText: reponse, textes: [LU] };
        },
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    channelId = channel.id;
    const envoyer = async (id: string, text: string) => {
      joue = id;
      await conversations.send(owner.id, channel.id, {
        id: `${prefix}-${id}`,
        text,
        agentId: ada,
      });
      await drain(conversations);
    };
    const derniere = async (lecteur = owner) =>
      (await conversations.list(lecteur.id, channel.id)).messages.at(-1);

    // Seule dans son groupe : pendant la réponse, son texte sans versions ; à la fin, les deux.
    await envoyer("cite", "Cite l'article.");
    expect(vueEnCours).toMatchObject({ status: "running", text: reponse });
    expect(vueEnCours).not.toHaveProperty("textes");
    expect(await derniere()).toMatchObject({
      status: "completed",
      text: reponse,
      textes: [LU],
    });
    await envoyer("rien", "Réponds sans source.");
    expect(await derniere()).toMatchObject({ text: "Rien à citer." });
    expect(await derniere()).not.toHaveProperty("textes");

    // Une validation arrête le tour : ses lectures arrivent avec la réponse de la reprise.
    await envoyer("validation", "Fais-le après validation.");
    expect(await derniere()).toMatchObject({ status: "waiting" });
    await conversations.continueWaiting(
      `${prefix}-textes-validation`,
      async () => ({ replyText: reponse, textes: [LU] }),
    );
    expect(await derniere()).toMatchObject({
      status: "completed",
      textes: [LU],
    });

    // À plusieurs, la réponse attend l'accord de son propriétaire : ni son texte ni ce qu'elle cite.
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    for (const accord of ["denied", "approved"] as const) {
      demande += 1;
      decision = "pending";
      await envoyer(`partage-${accord}`, "Cite l'article pour tous.");
      const retenue = await derniere(teammate);
      expect(retenue).toMatchObject({ status: "waiting", text: "" });
      expect(JSON.stringify(retenue)).not.toContain("legifrance");
      decision = accord;
      await conversations.continueWaiting(
        `${prefix}-textes-${demande}`,
        async () => {
          throw new Error("a held reply is shown, not re-run");
        },
      );
      const apres = await derniere(teammate);
      if (accord === "approved")
        expect(apres).toMatchObject({
          status: "completed",
          text: reponse,
          textes: [LU],
        });
      else {
        expect(apres).toMatchObject({ status: "failed" });
        expect(JSON.stringify(apres)).not.toContain("legifrance");
      }
    }
  });
  /*
   * Escouade (#458) : l'« Autoriser une fois » de cette réponse a déjà servi (`useOnce` rend « same »,
   * ce même appel l'a déjà utilisé) : elle n'est pas montrée une seconde fois.
   */
  /*
   * Escouade (#511, point 2) : la ligne attend encore, donc la reprise qui a pris l'accord est tombée
   * avant de la montrer. Les membres lisaient le « peut-être partagé » écrit pour le collègue IA, en
   * anglais, avec sa consigne. Ils lisent en français qu'elle n'a pas été montrée, et qu'ils peuvent
   * la redemander. Témoin : refusée par le propriétaire, la ligne dit toujours ce refus. Escouade
   * (#524, point 5) : en français, pour les membres, et non plus dans la phrase du contrôle, écrite
   * pour le propriétaire et le collègue IA (« You declined sharing this with them »). Close sans
   * réponse (retirée), personne n'a refusé : les membres lisent que l'accord manque.
   */
  for (const cas of ["accord déjà servi", "refusée", "retirée"] as const)
    test(`Escouade : a held reply whose allow-once was already used is not shown again (#511 : ${cas})`, async () => {
      const owner = await person();
      const teammate = await person();
      const ada = await bot(owner, "Ada");
      const grace = await bot(owner, "Grace");
      let decision: "pending" | "approved" = "pending";
      const privateShare = createPrivateShareCheck({
        approvals: {
          open: async () =>
            ({
              id: `${prefix}-share-used`,
              status: decision,
              decision:
                decision === "approved"
                  ? cas === "refusée"
                    ? "deny"
                    : cas === "retirée"
                      ? null
                      : "allow_once"
                  : null,
              result:
                decision === "approved"
                  ? { content: PRIVATE_SHARE_SEND_AGAIN }
                  : null,
              action: {},
            }) as never,
          list: async () => [],
          useOnce: async () => "same",
          rules: async () => [],
        },
      });
      const { conversations } = service({
        replies: { [ada]: () => "From your notes: the budget is cut." },
        privateShare,
      });
      const channel = await conversations.create(owner.id, {
        agentIds: [ada, grace],
      });
      const [row] = await database
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, teammate.id));
      await conversations.addMember(owner.id, channel.id, {
        email: row?.email,
      });
      await conversations.send(owner.id, channel.id, {
        id: `${prefix}-used`,
        text: "status for everyone?",
        agentId: ada,
      });
      await drain(conversations);

      decision = "approved";
      await conversations.continueWaiting(`${prefix}-share-used`, async () => {
        throw new Error("a held reply is shown, not re-run");
      });
      const after = await conversations.list(teammate.id, channel.id);
      expect(after.messages.at(-1)).toMatchObject({ agentId: ada });
      expect(after.messages.at(-1)?.status).not.toBe("completed");
      expect(JSON.stringify(after)).not.toContain("budget is cut");
      expect(after.messages.at(-1)?.text).toBe(
        cas === "refusée"
          ? GROUP_REPLY_DECLINED
          : cas === "retirée"
            ? GROUP_REPLY_NOT_ALLOWED
            : GROUP_REPLY_NOT_SHOWN,
      );
      expect(after.messages.at(-1)?.text).not.toContain("You declined");
    });

  /*
   * Escouade (#524, point 5) : la réponse d'un collègue IA relayée dans le groupe (`announceHandoff`),
   * dont l'accord de la fenêtre a déjà servi : une livraison rejouée après avoir pris cet accord, avec
   * une panne avant l'écriture de sa ligne. Sur `main`, les membres lisaient la phrase anglaise écrite
   * pour le collègue IA (« This may already have been shared… Tell the person… »). Ils lisent, comme
   * pour une réponse retenue, qu'elle n'a pas été montrée.
   */
  test("Escouade : a relayed answer whose allow-once was already used is not shown, and the members read why in French (#524, point 5)", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async () =>
          ({
            id: `${prefix}-relay-used`,
            status: "completed",
            decision: "allow_once",
            result: { content: PRIVATE_SHARE_SEND_AGAIN },
            action: {},
          }) as never,
        list: async () => [],
        useOnce: async () => "same",
        rules: async () => [],
      },
    });
    let shared = false;
    const { conversations, calls } = service({
      replies: { [ada]: () => "Bonjour.", [grace]: () => "Bonjour." },
      privateShare: async (input) =>
        shared
          ? privateShare(input)
          : { status: "allowed", reason: "Not yet shared." },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, {
      email: row?.email,
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-relay`,
      text: "@Ada status?",
      agentId: ada,
    });
    await drain(conversations);
    const adaThread = calls.find((call) => call.agentId === ada)?.threadId;
    if (!adaThread) throw new Error("Ada did not run");

    shared = true;
    const relayed = {
      threadId: adaThread,
      actorId: owner.id,
      agentId: grace,
      text: "From your notes: the budget is cut.",
    };
    expect(await conversations.announceHandoff(relayed)).toBe(true);
    const seen = await conversations.list(teammate.id, channel.id);
    expect(JSON.stringify(seen)).not.toContain("budget is cut");
    expect(seen.messages.at(-1)).toMatchObject({
      agentId: ada,
      status: "failed",
      text: GROUP_REPLY_NOT_SHOWN,
    });
  });

  test("Escouade : a relayed answer held for the owner's permission still says whose it is once shown (#1873)", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    let etat: "libre" | "attend" | "accorde" = "libre";
    const partage = createPrivateShareCheck({
      approvals: {
        open: async () =>
          ({
            id: `${prefix}-relay-held`,
            status: etat === "accorde" ? "approved" : "pending",
            decision: etat === "accorde" ? "allow_once" : null,
            result:
              etat === "accorde" ? { content: PRIVATE_SHARE_SEND_AGAIN } : null,
            action: {},
          }) as never,
        list: async () => [],
        useOnce: async () => "claimed",
        rules: async () => [],
      },
    });
    const { conversations, calls } = service({
      replies: { [ada]: () => "Bonjour.", [grace]: () => "Bonjour." },
      privateShare: async (input) =>
        etat === "libre"
          ? { status: "allowed", reason: "Not yet shared." }
          : partage(input),
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-relay-held-send`,
      text: "@Ada status?",
      agentId: ada,
    });
    await drain(conversations);
    const threadId = calls.find((call) => call.agentId === ada)?.threadId;
    if (!threadId) throw new Error("Ada did not run");
    etat = "attend";
    await conversations.announceHandoff({
      threadId,
      actorId: owner.id,
      agentId: grace,
      text: "The budget is ready.",
    });
    const held = await conversations.list(teammate.id, channel.id);
    expect(JSON.stringify(held)).not.toContain("budget is ready");
    etat = "accorde";
    await conversations.continueWaiting(`${prefix}-relay-held`, async () => {
      throw new Error("a held reply is shown, not re-run");
    });
    expect(
      (await conversations.list(teammate.id, channel.id)).messages.at(-1),
    ).toMatchObject({
      agentId: ada,
      status: "completed",
      text: "The budget is ready.",
      answeredBy: grace,
    });
  });
  /*
   * Escouade (#232) : le chemin `shareGate` avec une réponse plus longue que la carte. Avec une autre
   * personne dans le groupe, la réponse est refusée avant toute carte (#217) : personne ne la lit,
   * la ligne dit pourquoi, et le collègue IA lit au tour suivant l'invitation à l'envoyer en plusieurs
   * messages plus courts, chacun montré en entier sur sa carte.
   */
  test("Escouade : with another person in the group, a reply longer than the card is refused before any card and the Bot is asked to send it in shorter messages", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const opened: unknown[] = [];
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async (action) => {
          opened.push(action);
          return { id: `${prefix}-share-long`, status: "pending" } as never;
        },
        list: async () => [],
        rules: async () => [],
      },
    });
    const long = `${"Les effectifs passent de 40 à 32. ".repeat(70)}Fin du compte rendu 232.`;
    expect(long.length).toBeGreaterThan(2000);
    const seenByAda: string[] = [];
    const { conversations } = service({
      replies: {
        [ada]: (input) => {
          seenByAda.push(String(input.userMessage?.content));
          return seenByAda.length === 1 ? long : "Première partie.";
        },
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });

    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-long`,
      text: "the full minutes, please",
      agentId: ada,
    });
    await drain(conversations);
    expect(opened).toHaveLength(0);
    const seen = await conversations.list(teammate.id, channel.id);
    const refused = seen.messages.at(-1);
    expect(refused).toMatchObject({ agentId: ada, status: "failed" });
    expect(refused?.text).toContain("several shorter messages");
    expect(refused?.text).toContain("so nothing is lost");
    expect(JSON.stringify(seen)).not.toContain("Fin du compte rendu 232.");

    // Au tour suivant, le collègue IA lit le refus dans la transcription, avec l'invitation.
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-long-again`,
      text: "go on",
      agentId: ada,
    });
    await drain(conversations);
    expect(seenByAda).toHaveLength(2);
    expect(seenByAda[1]).toContain("several shorter messages");
    // A short part opens its own card, with all of it.
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      args: { preview: "Première partie." },
      policy: { closed: true },
    });
  });
  test("a reply held for the owner's permission still hands off to the Bot it names", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    let decision: "pending" | "approved" = "pending";
    const privateShare = createPrivateShareCheck({
      approvals: {
        // Escouade (#432) : approuvée avec sa réponse, comme le magasin la décide.
        open: async () =>
          ({
            id: `${prefix}-held-relay`,
            status: decision,
            decision: decision === "approved" ? "allow_once" : null,
            // Escouade (#458) : repris, il a rendu la consigne de renvoyer, utilisable une fois.
            result:
              decision === "approved"
                ? { content: PRIVATE_SHARE_SEND_AGAIN }
                : null,
            action: {},
          }) as never,
        list: async () => [],
        // Escouade (#458) : l'accord à usage unique, utilisé par l'appel de la réponse retenue.
        useOnce: async () => "claimed",
        rules: async () => [],
      },
    });
    const { conversations, audit } = service({
      replies: {
        [ada]: () => "Over to you, @Grace.",
        [grace]: () => "On it.",
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-held-relay-send`,
      text: "ask grace",
      agentId: ada,
    });
    await drain(conversations);
    expect(
      audit.filter((event) => event.eventType === "agent.handoff_offered"),
    ).toHaveLength(0);

    decision = "approved";
    await conversations.continueWaiting(`${prefix}-held-relay`, async () => {
      throw new Error("a held reply is shown, not re-run");
    });
    await drain(conversations);
    expect(
      audit.filter((event) => event.eventType === "agent.handoff_offered"),
    ).toHaveLength(1);
    const after = await conversations.list(owner.id, channel.id);
    expect(after.messages.some((message) => message.text === "On it.")).toBe(
      true,
    );
  });
  test("while a reply waits on the owner's permission, other members do not see it stream in", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async () =>
          ({ id: `${prefix}-stream-share`, status: "pending" }) as never,
        list: async () => [],
        rules: async () => [],
      },
    });
    let channelId = "";
    let teammateMidRun = "";
    let ownerMidRun = "";
    const { conversations } = service({
      replies: {
        [ada]: async (input) => {
          input.onText?.("From your notes: the launch slipped.");
          // The owner's read first, until the row holds the partial text, so the teammate's read
          // after it is of a row that does.
          ownerMidRun = await readUntil(
            async () =>
              JSON.stringify(await conversations.list(owner.id, channelId)),
            (seen) => seen.includes("launch slipped"),
          );
          teammateMidRun = JSON.stringify(
            await conversations.list(teammate.id, channelId),
          );
          return "From your notes: the launch slipped.";
        },
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    channelId = channel.id;
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-stream-private`,
      text: "status?",
      agentId: ada,
    });
    await drain(conversations);
    expect(teammateMidRun).not.toContain("launch slipped");
    // The owner, whose Bot it is, still watches the reply arrive.
    expect(ownerMidRun).toContain("launch slipped");
  });

  test("a reply still waiting on its owner's permission is not handed to another person's Bot", async () => {
    const owner = await person();
    const teammate = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    // Bots the teammate may use too, so the teammate can address them in the group.
    await database
      .update(agentProfiles)
      .set({ visibility: "public" })
      .where(inArray(agentProfiles.agentId, [ada, grace]));
    const privateShare = createPrivateShareCheck({
      approvals: {
        open: async () =>
          ({ id: `${prefix}-handed-share`, status: "pending" }) as never,
        list: async () => [],
        rules: async () => [],
      },
    });
    let channelId = "";
    let graceSaw = "";
    let ownerMidRun = "";
    const { conversations } = service({
      replies: {
        [ada]: async (input) => {
          input.onText?.("From your notes: the launch slipped.");
          // Until the row holds the partial text, so what Grace is handed is read from a row that does.
          ownerMidRun = await readUntil(
            async () =>
              JSON.stringify(await conversations.list(owner.id, channelId)),
            (seen) => seen.includes("launch slipped"),
          );
          // Meanwhile the teammate asks Grace, and another replica runs that turn.
          await conversations.send(teammate.id, channelId, {
            id: `${prefix}-handed-teammate`,
            text: "what is the status?",
            agentId: grace,
          });
          await conversations.sweep();
          return "From your notes: the launch slipped.";
        },
        [grace]: (input) => {
          graceSaw = JSON.stringify(input.userMessage?.content ?? "");
          return "I do not know yet.";
        },
      },
      privateShare,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    channelId = channel.id;
    const [row] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, teammate.id));
    await conversations.addMember(owner.id, channel.id, { email: row?.email });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-handed-private`,
      text: "status?",
      agentId: ada,
    });
    await drain(conversations);
    expect(ownerMidRun).toContain("launch slipped");
    expect(graceSaw).toContain("what is the status?");
    expect(graceSaw).not.toContain("launch slipped");
  });

  test("a peer turn resumed after an approval keeps its depth in the Bot-to-Bot chain", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const { conversations, audit } = service({
      replies: {
        [ada]: () => "Over to you, @Grace.",
        [grace]: () => {
          throw new HeadlessToolSuspension("Waiting for your approval.", {
            kind: "approval",
            approvalId: `${prefix}-peer-approval`,
          });
        },
      },
      maxDepth: 1,
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    await conversations.send(owner.id, channel.id, {
      id: `${prefix}-chain`,
      text: "start",
      agentId: ada,
    });
    await drain(conversations);
    // Grace's turn is one hop deep, and paused.
    expect(
      audit.filter((event) => event.eventType === "agent.handoff_offered"),
    ).toHaveLength(1);

    await conversations.continueWaiting(
      `${prefix}-peer-approval`,
      async () => ({
        replyText: "Done. Back to you, @Ada.",
      }),
    );
    // Answering Ada would be a second hop, past the cap of one: refused, not offered.
    const toAda = audit.filter(
      (event) =>
        (event.payload as { to?: string; target?: string }).to === ada ||
        (event.payload as { target?: string }).target === ada,
    );
    expect(toAda.map((event) => event.eventType)).toEqual([
      "agent.handoff_refused",
    ]);
    expect(toAda[0]?.payload).toMatchObject({ reason: "depth_cap", depth: 1 });
  });

  test("a Team Bot's consent card in a group turn is a line in the shared transcript", async () => {
    const owner = await person();
    const teammate = await person();
    const teamBot = await bot(owner, "Mailer");
    const own = await bot(teammate, "Helper");
    const teamBots = createTeamBots({
      database,
      connectedServers: async (userId) =>
        new Set(userId === teammate.id ? ["gmail"] : []),
    });
    await database
      .update(agentProfiles)
      .set({ roleDescription: "Sends mail." })
      .where(eq(agentProfiles.agentId, teamBot));
    await teamBots.publish(owner, teamBot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    const { conversations } = service({
      replies: {
        // Standing in for the granted tool the Bot would call during its turn.
        [teamBot]: async (input) => {
          const said = await teamBots
            .credentialActorFor(
              input.ownerUserId,
              teamBot,
            )("gmail/send")
            .then(
              () => "sent",
              () => "I need your permission to use your mail.",
            );
          return said;
        },
        [own]: () => "ok",
      },
      listenForConsent: (ownerUserId, agentId) =>
        teamBots.listenForConsent(ownerUserId, agentId),
    });
    const channel = await conversations.create(teammate.id, {
      agentIds: [teamBot, own],
    });
    await conversations.send(teammate.id, channel.id, {
      id: `${prefix}-consent`,
      text: "mail the team",
      agentId: teamBot,
    });
    await drain(conversations);
    const { messages, people } = await conversations.list(
      teammate.id,
      channel.id,
    );
    expect(messages.at(-1)).toMatchObject({
      agentId: teamBot,
      consent: { botId: teamBot, serverId: "gmail" },
    });
    expect(people.map((row) => row.userId)).toEqual([teammate.id]);
  });

  test("the person who made a group can take someone out; others can only leave", async () => {
    const owner = await person();
    const second = await person();
    const third = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const { conversations } = service({
      replies: { [ada]: () => "a", [grace]: () => "g" },
    });
    const channel = await conversations.create(owner.id, {
      agentIds: [ada, grace],
    });
    for (const member of [second, third]) {
      const [row] = await database
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, member.id));
      await conversations.addMember(owner.id, channel.id, {
        email: row?.email,
      });
    }
    expect(
      (await conversations.list(owner.id, channel.id)).people.map((p) => [
        p.userId,
        p.creator,
      ]),
    ).toEqual([
      [owner.id, true],
      [second.id, false],
      [third.id, false],
    ]);
    await expect(
      conversations.removeMember(second.id, channel.id, third.id),
    ).rejects.toThrow(GroupRefusedError);
    await expect(
      conversations.removeMember(owner.id, channel.id, owner.id),
    ).rejects.toThrow(GroupRefusedError);
    await conversations.removeMember(second.id, channel.id, second.id);
    await conversations.removeMember(owner.id, channel.id, third.id);
    for (const gone of [second, third])
      await expect(conversations.list(gone.id, channel.id)).rejects.toThrow(
        GroupNotFoundError,
      );
  });

  /*
   * Escouade (#701) : ce que dit le guide des agents (« Groupe en lecture seule »). Une personne
   * sortie du service ne quitte plus le groupe ; la personne qui l'a créé, encore dans le service,
   * peut l'en retirer. Sortie du service à son tour, elle ne retire plus personne, et les membres
   * encore dans le service peuvent toujours le quitter.
   */
  test("#701 : sortie du service, une personne ne quitte plus le groupe, et la personne qui l'a créé l'en retire", async () => {
    const a = await person();
    const b = await person();
    const c = await person();
    const agentIds = [await bot(a, "Ada"), await bot(a, "Grace")];
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(inArray(users.id, [a.id, b.id, c.id]));
    const { conversations } = service({
      replies: {},
      declaredServices: ["Finances"],
    });
    const groupe = await conversations.create(a.id, {
      agentIds,
      service: "Finances",
    });
    for (const membre of [b, c])
      await conversations.addMember(a.id, groupe.id, {
        email: `${membre.id}@example.test`,
      });
    const lectureSeule = { body: { code: "group.read_only" } };

    await database.update(users).set({ groups: [] }).where(eq(users.id, b.id));
    expect(await conversations.list(b.id, groupe.id)).toMatchObject({
      readOnly: true,
    });
    await expect(
      conversations.removeMember(b.id, groupe.id, b.id),
    ).rejects.toMatchObject(lectureSeule);
    await conversations.removeMember(a.id, groupe.id, b.id);
    await expect(conversations.list(b.id, groupe.id)).rejects.toThrow(
      GroupNotFoundError,
    );

    await database.update(users).set({ groups: [] }).where(eq(users.id, a.id));
    await expect(
      conversations.removeMember(a.id, groupe.id, c.id),
    ).rejects.toMatchObject(lectureSeule);
    expect(await conversations.list(c.id, groupe.id)).toMatchObject({
      readOnly: false,
    });
    await conversations.removeMember(c.id, groupe.id, c.id);
    await expect(conversations.list(c.id, groupe.id)).rejects.toThrow(
      GroupNotFoundError,
    );
  });

  test("#701 : sans service commun, personne ne quitte le groupe, n'en retire quelqu'un ni ne le supprime, même avec un service partagé plus tard", async () => {
    const a = await person();
    const b = await person();
    const agentIds = [await bot(a, "Ada"), await bot(a, "Grace")];
    const ancien = service({ replies: {} }).conversations;
    const groupe = await ancien.create(a.id, { agentIds });
    await ancien.addMember(a.id, groupe.id, {
      email: `${b.id}@example.test`,
    });
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, a.id));
    await database
      .update(users)
      .set({ groups: ["Archives"] })
      .where(eq(users.id, b.id));
    const declared = ["Finances", "Archives"];
    const { conversations } = service({
      replies: {},
      declaredServices: declared,
    });
    const canaux = createChannelStore(
      database,
      profileStore,
      threadIdentity,
      declared,
    );
    const lectureSeule = { body: { code: "group.read_only" } };
    for (const partage of [false, true]) {
      if (partage)
        await database
          .update(users)
          .set({ groups: ["Finances"] })
          .where(eq(users.id, b.id));
      for (const qui of [a, b])
        expect(await conversations.list(qui.id, groupe.id)).toMatchObject({
          service: null,
          readOnly: true,
          readOnlyReason: "no_common_service",
        });
      await expect(
        conversations.removeMember(a.id, groupe.id, b.id),
      ).rejects.toMatchObject(lectureSeule);
      await expect(
        conversations.removeMember(b.id, groupe.id, b.id),
      ).rejects.toMatchObject(lectureSeule);
      for (const qui of [a, b])
        await expect(
          canaux.softDelete({ id: qui.id, role: "user" }, groupe.id),
        ).rejects.toMatchObject(lectureSeule);
    }
    expect(
      (await conversations.list(b.id, groupe.id)).people.map((p) => p.userId),
    ).toEqual([a.id, b.id]);
  });

  /*
   * Escouade (#944) : un service retiré de `OPENBOT_SERVICES` met ses groupes en lecture seule pour
   * tous, même pour qui en fait encore partie dans l'annuaire. Le serveur dit pourquoi, pour que
   * l'écran ne parle ni d'une sortie du service, ni d'un retrait que personne ne peut plus faire.
   */
  test("#944 : un groupe dont le service a été retiré est en lecture seule pour tous, et le serveur le dit", async () => {
    const a = await person();
    const b = await person();
    const agentIds = [await bot(a, "Ada"), await bot(a, "Grace")];
    // L'annuaire range toujours les deux personnes dans Finances : seule la déclaration change.
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(inArray(users.id, [a.id, b.id]));
    const avant = service({
      replies: {},
      declaredServices: ["Finances", "Archives"],
    }).conversations;
    const groupe = await avant.create(a.id, { agentIds, service: "Finances" });
    await avant.addMember(a.id, groupe.id, { email: `${b.id}@example.test` });
    const ouvert = await avant.list(b.id, groupe.id);
    expect(ouvert).toMatchObject({ service: "Finances", readOnly: false });
    expect(ouvert.readOnlyReason).toBeUndefined();

    const declared = ["Archives"];
    const { conversations } = service({
      replies: {},
      declaredServices: declared,
    });
    const canaux = createChannelStore(
      database,
      profileStore,
      threadIdentity,
      declared,
    );
    const lectureSeule = { body: { code: "group.read_only" } };
    for (const qui of [a, b])
      expect(await conversations.list(qui.id, groupe.id)).toMatchObject({
        service: "Finances",
        readOnly: true,
        readOnlyReason: "service_retired",
      });
    // La personne qui l'a créé fait encore partie de Finances, et ne retire pourtant personne.
    await expect(
      conversations.removeMember(a.id, groupe.id, b.id),
    ).rejects.toMatchObject(lectureSeule);
    await expect(
      conversations.removeMember(b.id, groupe.id, b.id),
    ).rejects.toMatchObject(lectureSeule);
    await expect(
      conversations.send(a.id, groupe.id, {
        id: `${prefix}-service-retire`,
        text: "Bonjour.",
      }),
    ).rejects.toMatchObject(lectureSeule);
    for (const qui of [a, b])
      await expect(
        canaux.softDelete({ id: qui.id, role: "user" }, groupe.id),
      ).rejects.toMatchObject(lectureSeule);

    // Sortie du service par-dessus : le service retiré l'emporte, car il vaut pour tous.
    await database.update(users).set({ groups: [] }).where(eq(users.id, b.id));
    expect(await conversations.list(b.id, groupe.id)).toMatchObject({
      readOnly: true,
      readOnlyReason: "service_retired",
    });

    // Déclaré de nouveau, le service rouvre le groupe à ses membres qui en font partie.
    const rouvert = await avant.list(a.id, groupe.id);
    expect(rouvert).toMatchObject({ service: "Finances", readOnly: false });
    expect(rouvert.readOnlyReason).toBeUndefined();
    expect(await avant.list(b.id, groupe.id)).toMatchObject({
      service: "Finances",
      readOnly: true,
      readOnlyReason: "left_service",
    });
    expect(
      (await conversations.list(b.id, groupe.id)).people.map((p) => p.userId),
    ).toEqual([a.id, b.id]);
  });
});
