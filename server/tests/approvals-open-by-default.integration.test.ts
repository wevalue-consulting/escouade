import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  withApprovalContext,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import {
  approvalConversationGrants,
  approvalRequests,
  approvalTeamRules,
  approvalTeamSettings,
} from "../src/db/schema/approvals";
import {
  auditEvents,
  channels,
  channelThreads,
  users,
} from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { setEdition } from "../src/edition";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Les catégories d'actions sensibles, par la vraie porte, la vraie politique et le vrai store.
 *
 * Escouade (#177, spec 08 §3) : FERMÉES PAR DÉFAUT. Sans réglage de l'administrateur, supprimer,
 * envoyer, partager, publier, payer, changer un identifiant ou un paramètre de sécurité demandent à
 * chaque fois : la carte n'offre que « Autoriser une fois » et « Refuser », et le serveur refuse
 * « Pour cette conversation » et « Toujours ici ». Une règle « L'agent le fait lui-même » garde son
 * effet. L'administrateur rouvre une catégorie (« Les membres choisissent ») : la personne peut alors
 * répondre Allow once, Allow for this conversation ou Always allow here, comme l'amont l'offrait par
 * défaut (il revenait sur son #998 pour éviter la fatigue des validations dans Slack).
 *
 * Le réglage de l'équipe est une ligne partagée par toute la base de test : chaque test le pose
 * lui-même (`openKinds`, `defaultKinds`) au lieu de dépendre de l'ordre des fichiers.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `open-${randomUUID()}`;
const people: string[] = [];
const channelIds: string[] = [];
const teamRuleIds: string[] = [];
const admin = `${prefix}-admin`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
let priorTeam: typeof approvalTeamSettings.$inferSelect | undefined;

async function person() {
  const id = `${prefix}-${people.length}`;
  await database.insert(users).values({ id, email: `${id}@example.test` });
  people.push(id);
  return id;
}

/** A connector call, as `plugins/plugin-store/calls.ts` puts it to the gate. */
const tool = (
  server: string,
  name: string,
  args: Record<string, unknown>,
  botId = `${prefix}-bot`,
): Omit<ApprovalCandidate, "actorId"> => ({
  botId,
  toolRef: `${server}/${name}`,
  effect: "write",
  scope: server,
  args,
  target: {
    serverId: server,
    toolName: name,
    url: `composio://${server}`,
    effect: "write",
  },
});

const slackSend = (text: string, botId?: string) =>
  tool(
    "composio-slack",
    "SLACK_SEND_MESSAGE",
    { channel: "C0PROJECT", text },
    botId,
  );

/** Runs the gate in `threadId`: undefined if it ran, the waiting request if it asked. */
async function gate(
  actorId: string,
  threadId: string,
  action: Omit<ApprovalCandidate, "actorId">,
) {
  const toolCallId = randomUUID();
  const outcome = await withApprovalContext(
    {
      runId: randomUUID(),
      threadId,
      toolCallId,
      toolName: action.toolRef,
      args: action.args as Record<string, unknown>,
      messages: [{ id: "u1", role: "user", content: "Keep the team posted." }],
      state: {},
      context: [],
      forwardedProps: {},
    },
    () => service.gate({ ...action, actorId }),
  ).then(
    () => undefined,
    (error: unknown) => {
      if (!(error instanceof HeadlessToolSuspension)) throw error;
      return error;
    },
  );
  if (!outcome) return undefined;
  const [request] = (await store.list(actorId)).filter(
    (row) => row.action.toolCallId === toolCallId,
  );
  if (!request) throw new Error("The gate suspended without a request.");
  return request;
}

/** The gate's verdicts on this person's actions, newest last. */
async function verdicts(owner: string) {
  const rows = await database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, owner),
        eq(auditEvents.eventType, "approval.evaluated"),
      ),
    )
    .orderBy(auditEvents.createdAt);
  return rows.map(
    (row) =>
      (row.payload as { outcome: Record<string, unknown> }).outcome as {
        behaviour: string;
        source: string;
        kind?: string;
        reason: string;
      },
  );
}

const thread = () => `${prefix}-thread-${randomUUID()}`;

const KINDS = [
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
  "credentials",
  "security_settings",
] as const;

/** L'administrateur rouvre les sept catégories : « Les membres choisissent ». */
async function openKinds() {
  await service.setTeamSettings(admin, {
    actionKinds: Object.fromEntries(KINDS.map((kind) => [kind, "open"])),
  });
}

/** Aucun réglage de l'équipe : le défaut lu par `closedKind` s'applique. */
async function defaultKinds() {
  await database
    .delete(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
}

/** Une action de chaque catégorie, telle qu'un connecteur la soumet à la porte. */
const ONE_OF_EACH: Record<
  (typeof KINDS)[number],
  Omit<ApprovalCandidate, "actorId">
> = {
  deleting: tool("composio-slack", "SLACK_DELETE_A_MESSAGE", {
    channel: "C0PROJECT",
    ts: "1.2",
  }),
  sending: slackSend("Draft is up."),
  sharing: tool("composio-googledrive", "GOOGLEDRIVE_SHARE_FILE", {
    file_id: "f1",
  }),
  publishing: tool("composio-linkedin", "LINKEDIN_CREATE_POST", {
    text: "Hello.",
  }),
  payments: tool("composio-stripe", "STRIPE_PAY_INVOICE", { invoice: "in_1" }),
  credentials: tool("composio-github", "GITHUB_CREATE_API_KEY", {
    name: "ci",
  }),
  security_settings: tool(
    "composio-github",
    "GITHUB_UPDATE_SECURITY_SETTINGS",
    { repo: "escouade" },
  ),
};

beforeAll(async () => {
  setEdition("team");
  await database.insert(users).values({ id: admin, email: `${admin}@x.test` });
  [priorTeam] = await database
    .select()
    .from(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
});

afterAll(async () => {
  if (teamRuleIds.length)
    await database
      .delete(approvalTeamRules)
      .where(inArray(approvalTeamRules.id, teamRuleIds));
  await database
    .delete(approvalTeamSettings)
    .where(eq(approvalTeamSettings.id, "team"));
  if (priorTeam) await database.insert(approvalTeamSettings).values(priorTeam);
  if (people.length) {
    const decided = await database
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(inArray(approvalRequests.ownerUserId, people));
    if (decided.length)
      await database.delete(workItems).where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(
            workItems.key,
            decided.map((request) => request.id),
          ),
        ),
      );
    await database
      .delete(approvalRequests)
      .where(inArray(approvalRequests.ownerUserId, people));
  }
  if (channelIds.length)
    await database.delete(channels).where(inArray(channels.id, channelIds));
  await database.delete(users).where(inArray(users.id, [...people, admin]));
  await database.$client.close();
});

describe("Allow for this conversation, on a kind the admin opened", () => {
  beforeEach(openKinds);

  test("later sends of the same tool in the same conversation run without a card, each on the audit trail", async () => {
    const owner = await person();
    const here = thread();
    const first = await gate(owner, here, slackSend("Draft is up."));
    expect(first?.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      reason: "Sending something to other people asks you first.",
    });
    expect(offersStandingRule(first?.action ?? {})).toBeTrue();
    await service.decide(owner, first?.id ?? "", "allow_conversation");

    expect(await gate(owner, here, slackSend("Review at 3."))).toBeUndefined();
    expect(await gate(owner, here, slackSend("Merged."))).toBeUndefined();

    const allowed = (await verdicts(owner)).filter(
      (outcome) => outcome.source === "conversation",
    );
    expect(allowed).toHaveLength(2);
    for (const outcome of allowed)
      expect(outcome).toMatchObject({
        behaviour: "allow",
        kind: "sending",
        reason: "You allowed this for this conversation.",
      });
    const [answer] = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, owner),
          eq(auditEvents.eventType, "approval.person_decided"),
        ),
      );
    expect(answer?.payload).toMatchObject({ decision: "allow_conversation" });
    // The conversation shows what it allows, to turn it off.
    const inbox = await service.inbox(owner);
    expect(inbox.conversationGrants).toEqual([
      expect.objectContaining({
        threadId: here,
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        kind: "sending",
      }),
    ]);
  });

  test("it doesn't carry to another conversation, another tool or another Bot", async () => {
    const owner = await person();
    const here = thread();
    const first = await gate(owner, here, slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_conversation");

    expect(
      await gate(owner, thread(), slackSend("Hello there.")),
    ).toMatchObject({ status: "pending" });
    expect(
      await gate(
        owner,
        here,
        tool("composio-slack", "SLACK_DELETE_A_MESSAGE", {
          channel: "C0PROJECT",
          ts: "1.2",
        }),
      ),
    ).toMatchObject({ status: "pending" });
    expect(
      await gate(
        owner,
        here,
        slackSend("From another Bot.", `${prefix}-other`),
      ),
    ).toMatchObject({ status: "pending" });
    // Nobody else's conversation answer is theirs.
    const somebody = await person();
    expect(await gate(somebody, here, slackSend("Mine?"))).toMatchObject({
      status: "pending",
    });
  });

  test("it ends when turned off, and when the conversation is deleted", async () => {
    const owner = await person();
    const here = thread();
    const first = await gate(owner, here, slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_conversation");
    expect(await gate(owner, here, slackSend("Again."))).toBeUndefined();

    const [grant] = (await service.inbox(owner)).conversationGrants;
    await service.revokeConversationGrant(owner, grant?.id ?? "");
    expect(await gate(owner, here, slackSend("And again."))).toMatchObject({
      status: "pending",
    });
    const [revoked] = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, owner),
          eq(auditEvents.eventType, "approval.rule_changed"),
        ),
      );
    expect(revoked?.payload).toMatchObject({
      change: "revoked",
      layer: "conversation",
    });

    // A conversation's answers end with it.
    const channelId = `${prefix}-channel-${channelIds.length}`;
    channelIds.push(channelId);
    const elsewhere = thread();
    await database
      .insert(channels)
      .values({ id: channelId, name: "Launch", description: "" });
    await database
      .insert(channelThreads)
      .values({ userId: owner, channelId, threadId: elsewhere });
    const asked = await gate(owner, elsewhere, slackSend("Hi."));
    await service.decide(owner, asked?.id ?? "", "allow_conversation");
    expect(
      await gate(owner, elsewhere, slackSend("Hi again.")),
    ).toBeUndefined();
    await database
      .update(channels)
      .set({ deletedAt: sql`now()` })
      .where(eq(channels.id, channelId));
    expect(await gate(owner, elsewhere, slackSend("Still?"))).toMatchObject({
      status: "pending",
    });
    expect((await service.inbox(owner)).conversationGrants).toEqual([]);
  });
});

describe("Always allow here, on a send the admin opened", () => {
  beforeEach(openKinds);

  test("is offered, saved for sends of that tool, and honoured in any conversation, with audit rows", async () => {
    const owner = await person();
    const first = await gate(owner, thread(), slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_always");
    expect(await store.rules(owner)).toEqual([
      expect.objectContaining({
        toolRef: "composio-slack/SLACK_SEND_MESSAGE",
        behaviour: "allow",
        kind: "sending",
      }),
    ]);
    expect(await gate(owner, thread(), slackSend("Merged."))).toBeUndefined();
    expect((await verdicts(owner)).at(-1)).toMatchObject({
      behaviour: "allow",
      source: "personal_rule",
      kind: "sending",
    });
  });

  test("an allow written about something else doesn't reach a send", async () => {
    const owner = await person();
    await service.createRule(owner, {
      botId: "*",
      toolRef: "composio-slack/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    });
    // The rule still allows an ordinary Slack change...
    expect(
      await gate(
        owner,
        thread(),
        tool("composio-slack", "SLACK_ADD_REACTION_TO_AN_ITEM", {
          name: "eyes",
        }),
      ),
    ).toBeUndefined();
    // ...and a send still asks, as it did before it.
    expect(await gate(owner, thread(), slackSend("Hi."))).toMatchObject({
      status: "pending",
    });
  });
});

describe("an admin closes a kind they opened", () => {
  beforeEach(openKinds);

  test("sending set to ask every time asks over the person's answers, and offers Allow once and Deny only", async () => {
    const owner = await person();
    const here = thread();
    const first = await gate(owner, here, slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_conversation");
    const other = await gate(owner, thread(), slackSend("Elsewhere."));
    await service.decide(owner, other?.id ?? "", "allow_always");
    expect(await gate(owner, here, slackSend("Open."))).toBeUndefined();

    await service.setTeamSettings(admin, { actionKinds: { sending: "ask" } });
    const closed = await gate(owner, here, slackSend("Closed."));
    expect(closed?.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
    });
    expect(offersStandingRule(closed?.action ?? {})).toBeFalse();
    await expect(
      service.decide(owner, closed?.id ?? "", "allow_conversation"),
    ).rejects.toThrow("ask every time");
    await expect(
      service.decide(owner, closed?.id ?? "", "allow_always"),
    ).rejects.toThrow("ask every time");
    expect(
      (await service.decide(owner, closed?.id ?? "", "allow_once")).status,
    ).toBe("approved");
    // Other kinds stay open.
    const deleting = await gate(
      owner,
      here,
      tool("composio-slack", "SLACK_DELETE_A_MESSAGE", { ts: "1.2" }),
    );
    expect(offersStandingRule(deleting?.action ?? {})).toBeTrue();

    await service.setTeamSettings(admin, {
      actionKinds: { sending: "hand_off" },
    });
    expect(
      (await gate(owner, here, slackSend("Yours.")))?.action.policy,
    ).toMatchObject({ behaviour: "hand_off", kind: "sending" });

    await service.setTeamSettings(admin, { actionKinds: { sending: "open" } });
    expect(await gate(owner, here, slackSend("Open again."))).toBeUndefined();
  });

  test("a team rule that asks beats the person's conversation answer", async () => {
    const owner = await person();
    const here = thread();
    const first = await gate(owner, here, slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_conversation");
    const rule = await service.createTeamRule(admin, {
      botId: "*",
      toolRef: "composio-slack/SLACK_SEND_MESSAGE",
      effect: "*",
      scope: "*",
      behaviour: "ask",
    });
    teamRuleIds.push(rule.id);
    expect(
      (await gate(owner, here, slackSend("Asked.")))?.action.policy,
    ).toMatchObject({ behaviour: "ask", source: "team_rule" });
    await service.revokeTeamRule(admin, rule.id);
    expect(await gate(owner, here, slackSend("Allowed."))).toBeUndefined();
  });
});

test("payments, opened by the admin, ask with every answer; a password typed on a website stays the person's", async () => {
  await openKinds();
  const owner = await person();
  const paying = await gate(
    owner,
    thread(),
    tool("composio-stripe", "STRIPE_PAY_INVOICE", { invoice: "in_1" }),
  );
  expect(paying?.action.policy).toMatchObject({
    behaviour: "ask",
    kind: "payments",
  });
  expect(offersStandingRule(paying?.action ?? {})).toBeTrue();

  const typed = await gate(owner, thread(), {
    botId: `${prefix}-bot`,
    toolRef: "computer_type",
    effect: "write",
    scope: "accounts.example.com",
    args: { ref: "e3", text: "hunter2" },
    target: {
      pageUrl: "https://accounts.example.com/change",
      element: { ref: "e3", role: "textbox", name: "New password" },
    },
  });
  expect(typed?.action.policy).toMatchObject({
    behaviour: "hand_off",
    kind: "credentials",
  });
  expect(offersStandingRule(typed?.action ?? {})).toBeFalse();
  await expect(
    service.decide(owner, typed?.id ?? "", "allow_conversation"),
  ).rejects.toThrow("handed to you");
  expect(
    await database
      .select()
      .from(approvalConversationGrants)
      .where(eq(approvalConversationGrants.ownerUserId, owner)),
  ).toEqual([]);
});

describe("Escouade (#177) : sans réglage, chaque catégorie demande à chaque fois", () => {
  beforeEach(defaultKinds);

  for (const kind of KINDS)
    test(`${kind} : carte fermée, et le serveur refuse « Pour cette conversation » et « Toujours ici »`, async () => {
      const owner = await person();
      const asked = await gate(owner, thread(), ONE_OF_EACH[kind]);
      expect(asked?.action.policy).toMatchObject({
        behaviour: "ask",
        source: "safety",
        kind,
        closed: true,
      });
      // Pas « Your admin set this » : personne ne l'a réglé.
      expect(asked?.action.policy?.reason).not.toContain("admin");
      expect(offersStandingRule(asked?.action ?? {})).toBeFalse();
      await expect(
        service.decide(owner, asked?.id ?? "", "allow_conversation"),
      ).rejects.toThrow("ask every time");
      await expect(
        service.decide(owner, asked?.id ?? "", "allow_always"),
      ).rejects.toThrow("ask every time");
      // Rien n'a été enregistré par ces refus.
      expect(await store.rules(owner)).toEqual([]);
      expect(
        await database
          .select()
          .from(approvalConversationGrants)
          .where(eq(approvalConversationGrants.ownerUserId, owner)),
      ).toEqual([]);
      expect(
        (await service.decide(owner, asked?.id ?? "", "allow_once")).status,
      ).toBe("approved");
    });

  test("le défaut est lu, jamais écrit : les réglages de l'équipe n'en gardent aucune trace", async () => {
    expect((await store.policy?.teamSettings())?.actionKinds).toEqual({});
    // Un réglage d'une autre catégorie n'écrit pas le défaut des autres.
    await service.setTeamSettings(admin, {
      actionKinds: { payments: "hand_off" },
    });
    expect((await store.policy?.teamSettings())?.actionKinds).toEqual({
      payments: "hand_off",
    });
  });

  test("un « Toujours ici » et un « Pour cette conversation » posés avant cessent de s'appliquer, et reprennent effet quand l'administrateur rouvre la catégorie", async () => {
    const owner = await person();
    const here = thread();
    // Posés quand l'envoi était ouvert, comme le défaut de l'amont l'offrait.
    await openKinds();
    const first = await gate(owner, here, slackSend("Draft is up."));
    await service.decide(owner, first?.id ?? "", "allow_conversation");
    const other = await gate(owner, thread(), slackSend("Elsewhere."));
    await service.decide(owner, other?.id ?? "", "allow_always");
    expect(await gate(owner, here, slackSend("Open."))).toBeUndefined();
    expect(await gate(owner, thread(), slackSend("Open."))).toBeUndefined();

    // Le nouveau défaut : ni l'un ni l'autre ne laisse plus passer l'envoi.
    await defaultKinds();
    for (const where of [here, thread()]) {
      const asked = await gate(owner, where, slackSend("Closed."));
      expect(asked?.action.policy).toMatchObject({
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        closed: true,
      });
    }
    // Ils restent enregistrés, sans effet : rien n'est effacé.
    expect(await store.rules(owner)).toEqual([
      expect.objectContaining({ behaviour: "allow", kind: "sending" }),
    ]);
    expect((await service.inbox(owner)).conversationGrants).toHaveLength(1);

    // L'administrateur rouvre l'envoi : les deux reprennent effet.
    await service.setTeamSettings(admin, { actionKinds: { sending: "open" } });
    expect(await gate(owner, here, slackSend("Open again."))).toBeUndefined();
    expect(
      await gate(owner, thread(), slackSend("Open again.")),
    ).toBeUndefined();
  });

  test("une règle « Autoriser » qui n'est pas venue de la carte reste sans effet, d'équipe ou personnelle", async () => {
    const owner = await person();
    await service.createRule(owner, {
      botId: "*",
      toolRef: "composio-slack/*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    });
    const rule = await service.createTeamRule(admin, {
      botId: "*",
      toolRef: "composio-slack/SLACK_SEND_MESSAGE",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    });
    teamRuleIds.push(rule.id);
    try {
      expect(
        (await gate(owner, thread(), slackSend("Hi.")))?.action.policy,
      ).toMatchObject({ behaviour: "ask", kind: "sending", closed: true });
    } finally {
      await service.revokeTeamRule(admin, rule.id);
    }
  });

  test("un administrateur qui a choisi « Les membres choisissent » garde ce choix", async () => {
    const owner = await person();
    await service.setTeamSettings(admin, { actionKinds: { sending: "open" } });
    // Un autre réglage, plus tard, ne le défait pas.
    await service.setTeamSettings(admin, {
      actionKinds: { deleting: "ask" },
    });
    expect((await store.policy?.teamSettings())?.actionKinds).toMatchObject({
      sending: "open",
      deleting: "ask",
    });
    const asked = await gate(owner, thread(), slackSend("Hi."));
    expect(asked?.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      reason: "Sending something to other people asks you first.",
    });
    expect(offersStandingRule(asked?.action ?? {})).toBeTrue();
    // Les catégories qu'il n'a pas réglées restent au défaut.
    const sharing = await gate(owner, thread(), ONE_OF_EACH.sharing);
    expect(sharing?.action.policy).toMatchObject({
      kind: "sharing",
      closed: true,
    });
  });

  test("une règle personnelle « L'agent le fait lui-même » garde son effet", async () => {
    const owner = await person();
    await service.createRule(owner, {
      botId: "*",
      toolRef: "composio-slack/SLACK_SEND_MESSAGE",
      effect: "*",
      scope: "*",
      behaviour: "hand_off",
    });
    const handed = await gate(owner, thread(), slackSend("Yours."));
    expect(handed?.action.policy).toMatchObject({
      behaviour: "hand_off",
      source: "personal_rule",
      kind: "sending",
    });
    expect(offersStandingRule(handed?.action ?? {})).toBeFalse();
  });

  test("une règle d'équipe « L'agent le fait lui-même » garde son effet", async () => {
    const owner = await person();
    const rule = await service.createTeamRule(admin, {
      botId: "*",
      toolRef: "composio-linkedin/*",
      effect: "*",
      scope: "*",
      behaviour: "hand_off",
    });
    teamRuleIds.push(rule.id);
    try {
      expect(
        (await gate(owner, thread(), ONE_OF_EACH.publishing))?.action.policy,
      ).toMatchObject({
        behaviour: "hand_off",
        source: "team_rule",
        kind: "publishing",
      });
    } finally {
      await service.revokeTeamRule(admin, rule.id);
    }
  });

  /*
   * Tranché par #177 : la même préséance vaut quand l'administrateur a choisi lui-même « Demander à
   * chaque fois ». La règle « L'agent le fait lui-même » est plus stricte que « Demander », et un
   * réglage choisi ne doit pas se lire autrement que le même réglage par défaut. C'est le cas de
   * l'instance WeValue, qui règle ses catégories à l'écran (guide de l'administrateur).
   */
  test("la même règle garde son effet quand l'administrateur a choisi lui-même « Demander à chaque fois »", async () => {
    const owner = await person();
    await service.setTeamSettings(admin, { actionKinds: { sending: "ask" } });
    await service.createRule(owner, {
      botId: "*",
      toolRef: "composio-slack/SLACK_SEND_MESSAGE",
      effect: "*",
      scope: "*",
      behaviour: "hand_off",
    });
    expect(
      (await gate(owner, thread(), slackSend("Yours.")))?.action.policy,
    ).toMatchObject({
      behaviour: "hand_off",
      source: "personal_rule",
      kind: "sending",
    });
    // Sans la règle, le réglage de l'administrateur demande, et le dit.
    const somebody = await person();
    expect(
      (await gate(somebody, thread(), slackSend("Asked.")))?.action.policy,
    ).toMatchObject({
      behaviour: "ask",
      closed: true,
      reason:
        "Sending something to other people asks you every time. Your admin set this.",
    });
  });
});
