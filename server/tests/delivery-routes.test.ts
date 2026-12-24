import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { smtpReceipt } from "../src/approvals/mail";
import {
  type ApprovalAction,
  type ApprovalPolicyOutcome,
  approvalAction,
} from "../src/approvals/types";
import {
  createOpenTagTransport,
  shownWholeInChat,
} from "../src/delivery/opentag";
import type { ConverseResult } from "../src/delivery/router";
import { createDeliveryWebhookRoutes } from "../src/delivery/routes";
import { createTwilioTransport } from "../src/delivery/twilio";
import type { DeliveryBinding } from "../src/delivery/types";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_SEND_AGAIN,
  PRIVATE_SHARE_USED_BEFORE,
} from "../src/proactive/private-share";
import { TraceRefuseeError } from "../src/trace-obligatoire";

const SECRET = "x".repeat(48);
const APPROVAL = "0f8fad5b-d9cb-469f-a165-70867728950e";
const bound: DeliveryBinding = {
  id: "b1",
  ownerUserId: "owner",
  channelId: "ch",
  agentId: "bot",
  threadId: "canonical",
  transport: "slack",
  realm: "T1",
  identity: "U1",
  address: "U1",
  enabled: true,
};
type IdentityAdapter = {
  redeem(
    code: string,
    sender: { teamId: string; userId: string },
  ): Promise<"linked" | "conflict" | "invalid">;
  discard(code: string): Promise<boolean>;
};
function fixture(
  options: {
    converse?: ConverseResult;
    bound?: false | DeliveryBinding;
    identity?: IdentityAdapter;
    /** Makes every Reachability lookup throw, as a store that is down would. */
    challengeError?: Error;
    /** The transport the Reachability code was issued for. */
    challengeTransport?: "slack" | "teams";
    /** Why the gate asked, as the stored request carries it; "task" for a check-in task's. */
    policySource?: string;
    /** Escouade : the stored request's whole policy outcome, a closed one for instance. */
    policy?: ApprovalPolicyOutcome;
    /** What the stored request asks to do, in place of opening example.com. */
    action?: {
      toolRef: string;
      scope: string;
      args: Record<string, unknown>;
      target?: unknown;
      notionDestination?: ApprovalAction["notionDestination"];
      effect?: string;
      mailSender?: string;
      actionDigest?: string;
    };
    /** Escouade (#511) : the person's other requests, as the store lists them. */
    others?: unknown[];
    /**
     * Escouade (#524, point 4) : the allow-once requests of the same content the store finds past
     * the 100 it lists (`servedLike`). Absent, the store has no such lookup.
     */
    servedLike?: unknown[];
    /** Escouade (#430) : l'adresse d'OpenTag pour l'envoi après coup (`OPENTAG_URL`). */
    opentagUrl?: string;
    /** Escouade (#909) : ce que lève l'enregistrement d'une autorisation, une fois demandé. */
    decideError?: Error;
    /** Escouade (#1845) : si une autre carte du même message attend encore la personne. */
    autreCarte?: () => Promise<boolean>;
  } = {},
) {
  const binding = options.bound || bound;
  const calls: unknown[] = [];
  const lookups: unknown[] = [];
  const decisions: unknown[] = [];
  const consumed: unknown[] = [];
  const twilio = createTwilioTransport({
    accountSid: "AC1",
    authToken: "token",
    verifyServiceSid: "VA1",
    from: "+15550000000",
    webhookUrl: "https://o.test/api/delivery/webhooks/sms",
    statusUrl: "https://o.test/api/delivery/webhooks/sms/status",
  });
  const routes = createDeliveryWebhookRoutes({
    router: {
      receive: async (input) => {
        calls.push(input);
        return { queued: true };
      },
      notify: async (scope, input) => {
        calls.push({ notify: [scope, input] });
      },
      smsOptOut: async (...input) => {
        calls.push({ optOut: input });
        return 1;
      },
      converse: async (input) => {
        calls.push({ converse: input });
        return (
          options.converse ?? {
            kind: "replied",
            binding,
            inboxId: "in1",
            replyText: "Hello from your Bot.",
            extras: { approvals: [], questions: [] },
          }
        );
      },
    },
    store: {
      readChallenge: async (id: string) => {
        if (options.challengeError) throw options.challengeError;
        return id === "11111111-2222-4333-8444-555555555555"
          ? {
              id,
              ownerUserId: "owner",
              channelId: "ch",
              agentId: "bot",
              threadId: "canonical",
              transport: options.challengeTransport ?? "slack",
              address: null,
            }
          : null;
      },
      consumeChallenge: async (...input) => {
        consumed.push(input);
        return true;
      },
      bind: async (input) => {
        calls.push({ bind: input });
        // A whole row, as the store returns one: `createdAt` and the nullable columns included.
        return {
          ...bound,
          mentionId: null,
          optedOutAt: null,
          createdAt: new Date(0),
          ...input,
        };
      },
      updateSmsStatus: async (...input) => {
        calls.push(input);
      },
      findBinding: async (transport, realm, identity) =>
        options.bound !== false &&
        transport === binding.transport &&
        realm === binding.realm &&
        identity === binding.identity
          ? binding
          : null,
      botIdentity: async (agentId) => ({ agentId, name: "Research Bot" }),
    },
    scopeFor: async (ownerUserId, channelId, agentId) =>
      ownerUserId === "owner"
        ? { ownerUserId, channelId, agentId, threadId: "canonical" }
        : null,
    slack: createOpenTagTransport({
      secret: SECRET,
      ...(options.opentagUrl ? { url: options.opentagUrl } : {}),
    }),
    ingestSlack: async (event) => {
      calls.push({ trigger: event });
      return { matched: 0, deliveries: [] };
    },
    twilio,
    ...(options.identity ? { identity: options.identity } : {}),
    approvals: {
      store: {
        get: async (owner, id) => {
          if (owner !== "owner" || id !== APPROVAL)
            throw new Error("not found");
          return {
            status: "pending",
            action: {
              actorId: "owner",
              botId: "bot",
              toolRef: "computer_navigate",
              scope: "example.com",
              effect: "write",
              threadId: "canonical",
              args: { url: "https://example.com" },
              ...options.action,
              ...(options.policySource
                ? {
                    policy: {
                      behaviour: "ask" as const,
                      source: options.policySource as "task",
                      reason:
                        "Tasks started from a check-in ask before every change.",
                    },
                  }
                : {}),
              ...(options.policy ? { policy: options.policy } : {}),
            },
          };
        },
        list: async () => (options.others ?? []) as never,
        ...(options.autreCarte
          ? { tour: { autreCarteEnAttente: options.autreCarte } }
          : {}),
        ...(options.servedLike
          ? {
              servedLike: async (...input) => {
                lookups.push(input);
                return options.servedLike as never;
              },
            }
          : {}),
      },
      decide: async (...input) => {
        decisions.push(input);
        if (options.decideError && input[2] !== "deny")
          throw options.decideError;
        return {};
      },
      answerQuestion: async (...input) => {
        decisions.push({ answer: input });
        return {};
      },
      inbox: async () => ({ questions: [] }),
    },
  });
  return { routes, calls, decisions, consumed, lookups };
}
const sender = (
  user = "slack:T1:U1",
  conversation: unknown = { id: "D0123456789", kind: "im" },
) => ({
  description: "openbot.sender",
  value: JSON.stringify({ user, event: "Ev9", conversation }),
});
async function run(
  f: ReturnType<typeof fixture>,
  body: Record<string, unknown>,
  authorization = `Bearer ${SECRET}`,
) {
  const response = await f.routes.request("/opentag/agent", {
    method: "POST",
    headers: { "content-type": "application/json", authorization },
    body: JSON.stringify({
      threadId: "opentag-thread",
      runId: "run1",
      state: {},
      tools: [],
      messages: [],
      context: [],
      forwardedProps: {},
      ...body,
    }),
  });
  if (response.status !== 200) return { status: response.status, events: [] };
  const text = await response.text();
  const events = text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice(6)));
  return { status: response.status, events };
}
const said = (events: { type: string; delta?: string }[]) =>
  events
    .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
    .map((e) => e.delta)
    .join("");

test("OpenTag agent refuses a wrong shared secret before reading the run", async () => {
  const f = fixture();
  expect((await run(f, {}, "Bearer wrong")).status).toBe(401);
  expect((await run(f, {}, SECRET)).status).toBe(401);
  expect(f.calls).toHaveLength(0);
});
test("unbound and unattributed senders get instructions, never a run", async () => {
  const f = fixture({ bound: false });
  const unbound = await run(f, {
    context: [sender()],
    messages: [{ id: "m1", role: "user", content: "<@UBOT> hi" }],
  });
  expect(unbound.events[0]).toMatchObject({ type: "RUN_STARTED" });
  expect(said(unbound.events)).toContain("link <code>");
  expect(unbound.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
  const anonymous = await run(f, {
    messages: [{ id: "m1", role: "user", content: "hi" }],
  });
  expect(said(anonymous.events)).toContain("did not say who sent");
  const twice = await run(f, {
    context: [sender(), sender("slack:T1:U2")],
    messages: [{ id: "m1", role: "user", content: "hi" }],
  });
  expect(said(twice.events)).toContain("did not say who sent");
  expect(
    f.calls.filter((c) => (c as { converse?: unknown }).converse),
  ).toHaveLength(0);
});
test("a link code binds the verified sender to the challenge's own scope", async () => {
  const f = fixture({ bound: false });
  const result = await run(f, {
    context: [sender()],
    messages: [
      {
        id: "m1",
        role: "user",
        content: "<@UBOT> link 11111111-2222-4333-8444-555555555555",
      },
    ],
  });
  expect(said(result.events)).toContain("Linked");
  expect(f.calls).toEqual([
    {
      bind: {
        ownerUserId: "owner",
        channelId: "ch",
        agentId: "bot",
        threadId: "canonical",
        transport: "slack",
        realm: "T1",
        identity: "U1",
        address: "U1",
      },
    },
  ]);
});
const IDENTITY_CODE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EXPIRED =
  "That link code expired, was already used, or is for another app. Create a new one in Escouade.";
function identityFixture(
  outcome?: "linked" | "conflict" | "invalid",
  live = true,
) {
  const redeemed: unknown[] = [];
  const discarded: string[] = [];
  const f = fixture({
    bound: false,
    ...(outcome
      ? {
          identity: {
            redeem: async (code, who) => {
              redeemed.push([code, who]);
              return outcome;
            },
            discard: async (code) => {
              discarded.push(code);
              return live;
            },
          },
        }
      : {}),
  });
  return { f, redeemed, discarded };
}
const linkMessage = (code: string) => ({
  messages: [
    { id: "m1", role: "user", content: `<@UBOT> link ${code.toUpperCase()}` },
  ],
});
test("a Reachability code is checked before the identity adapter", async () => {
  const { f, redeemed } = identityFixture("linked");
  const result = await run(f, {
    context: [sender()],
    ...linkMessage("11111111-2222-4333-8444-555555555555"),
  });
  expect(said(result.events)).toContain("Linked");
  expect(f.calls).toHaveLength(1);
  expect(redeemed).toEqual([]);
});
test("an identity code from a Slack sender is redeemed through the adapter", async () => {
  const { f, redeemed } = identityFixture("linked");
  const result = await run(f, {
    context: [sender()],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(
    "Linked your Slack account to Escouade. You can see it under Connections.",
  );
  expect(redeemed).toEqual([[IDENTITY_CODE, { teamId: "T1", userId: "U1" }]]);
});
const CANCELLED =
  "That code was posted where others could see it, so I cancelled it. Create a new one in Escouade and send it to me in a direct message.";
test("an identity code sent where others can read it is cancelled, never redeemed", async () => {
  for (const conversation of [{ id: "C0123456789", kind: "channel" }, null]) {
    const { f, redeemed, discarded } = identityFixture("linked");
    const result = await run(f, {
      context: [sender("slack:T1:U1", conversation)],
      ...linkMessage(IDENTITY_CODE),
    });
    expect(said(result.events)).toBe(CANCELLED);
    expect(said(result.events)).not.toContain("still works");
    expect(discarded).toEqual([IDENTITY_CODE]);
    expect(redeemed).toEqual([]);
    expect(f.calls).toEqual([]);
  }
});
test("an unknown or expired code in a shared conversation gets the expired reply", async () => {
  const { f, redeemed, discarded } = identityFixture("linked", false);
  const result = await run(f, {
    context: [sender("slack:T1:U1", { id: "C0123456789", kind: "channel" })],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(EXPIRED);
  expect(discarded).toEqual([IDENTITY_CODE]);
  expect(redeemed).toEqual([]);
});
test("an identity code in a direct message is never discarded", async () => {
  const { f, discarded } = identityFixture("linked");
  await run(f, { context: [sender()], ...linkMessage(IDENTITY_CODE) });
  expect(discarded).toEqual([]);
});
const REACHABILITY_CODE = "11111111-2222-4333-8444-555555555555";
test("a Reachability code sent where others can read it is cancelled, never bound", async () => {
  // Whoever sends a Reachability code is bound to its issuer's Bot and decides its approvals as
  // the issuer, so a code others have seen is spent, exactly like an account code.
  for (const conversation of [{ id: "C0123456789", kind: "channel" }, null]) {
    const { f, redeemed, discarded } = identityFixture("linked");
    const result = await run(f, {
      context: [sender("slack:T1:U1", conversation)],
      ...linkMessage(REACHABILITY_CODE),
    });
    expect(said(result.events)).toBe(CANCELLED);
    expect(f.consumed).toEqual([[REACHABILITY_CODE, "owner"]]);
    expect(f.calls).toEqual([]);
    expect(redeemed).toEqual([]);
    expect(discarded).toEqual([]);
  }
});
test("a Reachability code is cancelled from a shared conversation without an account adapter", async () => {
  const f = fixture({ bound: false });
  const result = await run(f, {
    context: [sender("slack:T1:U1", { id: "C0123456789", kind: "channel" })],
    ...linkMessage(REACHABILITY_CODE),
  });
  expect(said(result.events)).toBe(CANCELLED);
  expect(f.consumed).toEqual([[REACHABILITY_CODE, "owner"]]);
  expect(f.calls).toEqual([]);
});
test("a Reachability code in a direct message still links", async () => {
  const { f } = identityFixture("linked");
  const result = await run(f, {
    context: [sender()],
    ...linkMessage(REACHABILITY_CODE),
  });
  expect(said(result.events)).toContain("Linked.");
  expect(f.calls).toHaveLength(1);
});
test("a Reachability code in a Teams personal chat still links", async () => {
  // A Teams conversation id is never a Slack `D…` id, so the only thing that makes this chat
  // private is its kind. Were `personal` not read as private, every Teams code would be spent.
  const f = fixture({ bound: false, challengeTransport: "teams" });
  const result = await run(f, {
    context: [
      sender("teams:tenant1:user1", {
        id: "a:1aBcDeFgHiJkLmNoPqRsTuVwXyZ",
        kind: "personal",
      }),
    ],
    ...linkMessage(REACHABILITY_CODE),
  });
  expect(said(result.events)).toContain("Linked.");
  expect(f.calls).toEqual([
    {
      bind: expect.objectContaining({ transport: "teams", identity: "user1" }),
    },
  ]);
});
test("a Reachability code in a shared Teams chat still links until Teams' private chats are confirmed", async () => {
  // The direct-message rule is Slack's only for now: a Teams chat is private only by its kind, and
  // nothing yet confirms OpenTag sends `personal` for one, so applying the rule could spend every
  // code sent from Teams.
  const f = fixture({ bound: false, challengeTransport: "teams" });
  const result = await run(f, {
    context: [
      sender("teams:tenant1:user1", {
        id: "19:meeting_abc@thread.v2",
        kind: "groupChat",
      }),
    ],
    ...linkMessage(REACHABILITY_CODE),
  });
  expect(said(result.events)).toContain("Linked.");
  expect(f.calls).toEqual([
    {
      bind: expect.objectContaining({ transport: "teams", identity: "user1" }),
    },
  ]);
});
const observedMessage = (content: string) => ({
  context: [
    {
      description: "openbot.sender",
      value: JSON.stringify({
        user: "slack:T1:U1",
        event: "Ev50",
        conversation: { id: "C0123456789", kind: "channel" },
        observe: "message",
      }),
    },
  ],
  messages: [{ id: "m1", role: "user", content }],
});
const triggersOf = (f: ReturnType<typeof fixture>) =>
  f.calls
    .map((c) => (c as { trigger?: Record<string, unknown> }).trigger)
    .filter(Boolean);
test("an identity code pasted in a channel without a mention is cancelled quietly and kept out of triggers", async () => {
  for (const content of [
    `link ${IDENTITY_CODE.toUpperCase()}`,
    `here: link ${IDENTITY_CODE.toUpperCase()} thanks`,
  ]) {
    const { f, redeemed, discarded } = identityFixture("linked");
    const result = await run(f, observedMessage(content));
    expect(said(result.events)).toBe("");
    expect(discarded).toEqual([IDENTITY_CODE]);
    expect(redeemed).toEqual([]);
    const triggers = triggersOf(f);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({ type: "message", eventId: "Ev50" });
    expect(JSON.stringify(triggers[0]).toLowerCase()).not.toContain(
      IDENTITY_CODE,
    );
  }
});
test("a Reachability code pasted in a channel without a mention is cancelled quietly and kept out of triggers", async () => {
  const { f, redeemed, discarded } = identityFixture("linked");
  const result = await run(
    f,
    observedMessage(`here: link ${REACHABILITY_CODE.toUpperCase()}`),
  );
  expect(said(result.events)).toBe("");
  expect(f.consumed).toEqual([[REACHABILITY_CODE, "owner"]]);
  expect(redeemed).toEqual([]);
  expect(discarded).toEqual([REACHABILITY_CODE]);
  const triggers = triggersOf(f);
  expect(triggers).toHaveLength(1);
  expect(JSON.stringify(triggers[0]).toLowerCase()).not.toContain(
    REACHABILITY_CODE,
  );
});
test("a Reachability store that fails still lets the account code with that value be cancelled", async () => {
  const discarded: string[] = [];
  const f = fixture({
    bound: false,
    challengeError: new Error("store is down"),
    identity: {
      redeem: async () => "linked",
      discard: async (code) => {
        discarded.push(code);
        return true;
      },
    },
  });
  const result = await run(
    f,
    observedMessage(`here: link ${IDENTITY_CODE.toUpperCase()}`),
  );
  expect(said(result.events)).toBe("");
  expect(discarded).toEqual([IDENTITY_CODE]);
  const triggers = triggersOf(f);
  expect(triggers).toHaveLength(1);
  expect(JSON.stringify(triggers[0]).toLowerCase()).not.toContain(
    IDENTITY_CODE,
  );
});
test("an ordinary observed channel message reaches triggers unchanged and discards nothing", async () => {
  const { f, discarded } = identityFixture("linked");
  const result = await run(f, observedMessage("deploy is broken"));
  expect(said(result.events)).toBe("");
  expect(discarded).toEqual([]);
  expect(triggersOf(f)).toEqual([
    expect.objectContaining({ type: "message", text: "deploy is broken" }),
  ]);
});
test("a failed discard of an observed channel code still feeds triggers quietly", async () => {
  const f = fixture({
    bound: false,
    identity: {
      redeem: async () => "invalid",
      discard: async () => {
        throw new Error("db down");
      },
    },
  });
  const error = console.error;
  console.error = () => {};
  try {
    const result = await run(f, observedMessage(`link ${IDENTITY_CODE}`));
    expect(said(result.events)).toBe("");
  } finally {
    console.error = error;
  }
  const triggers = triggersOf(f);
  expect(triggers).toHaveLength(1);
  expect(JSON.stringify(triggers[0])).not.toContain(IDENTITY_CODE);
});
test("an identity code conflict gets the already-linked reply", async () => {
  const { f } = identityFixture("conflict");
  const result = await run(f, {
    context: [sender()],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(
    "This Slack account is already linked to another Escouade user.",
  );
});
test("an invalid identity code gets the expired reply", async () => {
  const { f } = identityFixture("invalid");
  const result = await run(f, {
    context: [sender()],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(EXPIRED);
});
test("a Teams sender never reaches the identity adapter", async () => {
  const { f, redeemed } = identityFixture("linked");
  const result = await run(f, {
    context: [sender("teams:tenant1:user1")],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(EXPIRED);
  expect(redeemed).toEqual([]);
});
test("without an identity adapter an unknown code gets the expired reply", async () => {
  const { f } = identityFixture();
  const result = await run(f, {
    context: [sender()],
    ...linkMessage(IDENTITY_CODE),
  });
  expect(said(result.events)).toBe(EXPIRED);
});
test("bound sender runs the canonical turn and an approval becomes an OpenTag card", async () => {
  const f = fixture({
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "",
      extras: { approvals: [APPROVAL], questions: [] },
    },
  });
  const result = await run(f, {
    context: [sender()],
    messages: [{ id: "m9", role: "user", content: "<@UBOT> open example.com" }],
  });
  expect(
    f.calls.find((c) => (c as { converse?: unknown }).converse),
  ).toMatchObject({
    converse: {
      transport: "slack",
      realm: "T1",
      identity: "U1",
      externalId: "event:Ev9",
      text: "open example.com",
    },
  });
  const card = result.events.find(
    (e) => e.type === "CUSTOM" && e.name === "on_interrupt",
  );
  expect(card.value).toEqual({
    __opentag_interrupt_id__: "0f8fad5bd9cb469fa16570867728950e",
    __copilotkit_interrupt_value__: {
      action: "confirm_write",
      args: {
        action: "Research Bot wants to open a page on example.com",
        fields: [{ label: "URL", value: "https://example.com" }],
        approver: "slack:U1",
        effect: "write",
        allow_always: true,
      },
    },
  });
  expect(result.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
});
test("a check-in task's approval becomes a card without Always allow, and an older card's Always is once", async () => {
  const f = fixture({
    policySource: "task",
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "",
      extras: { approvals: [APPROVAL], questions: [] },
    },
  });
  const result = await run(f, {
    context: [sender()],
    messages: [{ id: "m9", role: "user", content: "<@UBOT> open example.com" }],
  });
  const card = result.events.find(
    (e) => e.type === "CUSTOM" && e.name === "on_interrupt",
  );
  expect(card.value.__copilotkit_interrupt_value__.args).toMatchObject({
    action: "Research Bot wants to open a page on example.com",
    allow_always: false,
  });
  const resumed = await run(f, {
    forwardedProps: {
      command: {
        resume: {
          "0f8fad5bd9cb469fa16570867728950e": {
            confirmed: true,
            always: true,
            by: "slack:T1:U1",
          },
        },
      },
    },
  });
  expect(said(resumed.events)).toContain("Allowed once");
  expect(f.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
});
test("in a conversation others may read, the answer goes to the owner privately", async () => {
  const f = fixture({
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "Your salary review is attached.",
      extras: {
        approvals: [APPROVAL],
        questions: [{ id: "q1", text: "Research Bot asks: which quarter?" }],
      },
    },
  });
  for (const conversation of [{ id: "C0123456789", kind: "channel" }, null]) {
    f.calls.length = 0;
    const result = await run(f, {
      context: [sender("slack:T1:U1", conversation)],
      messages: [{ id: "m1", role: "user", content: "<@UBOT> status?" }],
    });
    expect(said(result.events)).toBe(
      "Other people may be able to read this conversation, so I sent my answer to you directly.",
    );
    expect(
      result.events.some(
        (e) => e.type === "CUSTOM" && e.name === "on_interrupt",
      ),
    ).toBe(false);
    const sent = f.calls
      .map(
        (c) =>
          (c as { notify?: [unknown, { kind: string; text: string }] })
            .notify?.[1],
      )
      .filter(Boolean);
    expect(sent.map((n) => n?.kind)).toEqual(["reply", "question", "approval"]);
    expect(sent[0]?.text).toBe("Your salary review is attached.");
  }
});

/*
 * Escouade (#430, spec 14 §6) : un message envoyé pendant un tour est accusé tout de suite. L'accusé
 * dit où arrivera la réponse ; sans envoi après coup configuré, il dit de la lire dans le produit.
 */
test.each([
  {
    cas: "envoi après coup configuré, message direct",
    opentagUrl: "https://opentag.test",
    replyHere: true,
    conversation: { id: "D0123456789", kind: "im" },
    attendu:
      "Research Bot travaille encore sur autre chose. Votre message attend qu'il ait fini, et sa réponse arrivera ici.",
  },
  {
    cas: "envoi après coup configuré, conversation que d'autres lisent",
    opentagUrl: "https://opentag.test",
    replyHere: true,
    conversation: { id: "C0123456789", kind: "channel" },
    attendu:
      "Research Bot travaille encore sur autre chose. Votre message attend qu'il ait fini, et sa réponse vous arrivera en message direct.",
  },
  {
    cas: "sans envoi après coup configuré",
    replyHere: true,
    conversation: { id: "D0123456789", kind: "im" },
    attendu:
      "Research Bot travaille encore sur autre chose. Votre message attend qu'il ait fini. Sa réponse ne pourra pas vous être envoyée ici : lisez-la dans Escouade.",
  },
  {
    cas: "les préférences de la personne gardent les réponses hors de Slack",
    opentagUrl: "https://opentag.test",
    replyHere: false,
    conversation: { id: "D0123456789", kind: "im" },
    attendu:
      "Research Bot travaille encore sur autre chose. Votre message attend qu'il ait fini. Sa réponse ne pourra pas vous être envoyée ici : lisez-la dans Escouade.",
  },
])(
  "#430 : un message pendant un tour est accusé ($cas)",
  async ({ opentagUrl, replyHere, conversation, attendu }) => {
    const f = fixture({
      ...(opentagUrl ? { opentagUrl } : {}),
      converse: { kind: "queued", binding: bound, inboxId: "in1", replyHere },
    });
    const result = await run(f, {
      context: [sender("slack:T1:U1", conversation)],
      messages: [
        {
          id: "m1",
          role: "user",
          content: "<@UBOT> plutôt le fichier de mars",
        },
      ],
    });
    expect(said(result.events)).toBe(attendu);
    expect(result.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
    // Rien ne part maintenant : la réponse suivra le tour du message, par l'envoi après coup.
    expect(f.calls.filter((c) => (c as { notify?: unknown }).notify)).toEqual(
      [],
    );
  },
);
test("verified Slack events feed the owners' triggers once, and observe-only runs stay quiet", async () => {
  const f = fixture();
  await run(f, {
    context: [sender()],
    messages: [{ id: "m1", role: "user", content: "<@UBOT> hi" }],
  });
  const mention = JSON.parse(sender().value);
  mention.mentioned = true;
  mention.event = "Ev10";
  await run(f, {
    context: [
      { description: "openbot.sender", value: JSON.stringify(mention) },
    ],
    messages: [{ id: "m2", role: "user", content: "<@UBOT> hi" }],
  });
  const observed = await run(f, {
    context: [
      {
        description: "openbot.sender",
        value: JSON.stringify({
          user: "slack:T1:U1",
          event: "Ev11",
          conversation: { id: "C0123456789", kind: "channel" },
          observe: "reaction_added",
          reaction: ":eyes:",
        }),
      },
    ],
  });
  expect(said(observed.events)).toBe("");
  expect(observed.events.map((e) => e.type)).toEqual([
    "RUN_STARTED",
    "RUN_FINISHED",
  ]);
  const triggers = f.calls
    .map((c) => (c as { trigger?: Record<string, unknown> }).trigger)
    .filter(Boolean);
  expect(triggers.map((t) => t?.type)).toEqual([
    "message",
    "app_mention",
    "reaction_added",
  ]);
  expect(triggers[0]).toMatchObject({
    teamId: "T1",
    eventId: "Ev9",
    channelId: "D0123456789",
    userId: "U1",
    text: "hi",
  });
  expect(triggers[2]).toMatchObject({
    reaction: "eyes",
    channelId: "C0123456789",
  });
  // Only one conversational turn per real message; the reaction ran none.
  expect(
    f.calls.filter((c) => (c as { converse?: unknown }).converse),
  ).toHaveLength(2);
});
test("card resume decides through the approvals service as the binding owner only", async () => {
  const f = fixture();
  const resume = (value: unknown) =>
    run(f, {
      forwardedProps: {
        command: { resume: { "0f8fad5bd9cb469fa16570867728950e": value } },
      },
    });
  expect(
    said(
      (await resume({ confirmed: true, always: true, by: "slack:T1:U1" }))
        .events,
    ),
  ).toContain("Always allowed");
  expect(f.decisions).toEqual([["owner", APPROVAL, "allow_always"]]);
  expect(
    said((await resume({ confirmed: true, by: "slack:T1:U2" })).events),
  ).toContain("not linked");
  expect(said((await resume({ confirmed: true })).events)).toContain(
    "did not say who answered",
  );
  expect(f.decisions).toHaveLength(1);
  await resume({ confirmed: false, by: "slack:T1:U1" });
  expect(f.decisions[1]).toEqual(["owner", APPROVAL, "deny"]);
});
/*
 * Escouade (#1845) : le collègue IA ne reprend qu'une fois toutes les cartes de son message
 * répondues. Autorisée ici alors qu'une autre attend, l'action est faite, mais la conversation non.
 */
test.each<[boolean, () => Promise<boolean>, string]>([
  [
    true,
    async () => true,
    "Allowed once. Research Bot will continue once every",
  ],
  [false, async () => true, "Research Bot will continue once every action"],
  [true, async () => false, "is continuing and will send its result here."],
  [
    true,
    () => Promise.reject(new Error("base illisible")),
    "is continuing and will send its result here.",
  ],
])(
  "Escouade : autorisée (%s) pendant qu'une autre carte attend ou non, la réponse dit si le collègue reprend",
  async (confirmed, autreCarte, phrase) => {
    const f = fixture({ autreCarte });
    const { events } = await run(f, {
      forwardedProps: {
        command: {
          resume: {
            "0f8fad5bd9cb469fa16570867728950e": {
              confirmed,
              by: "slack:T1:U1",
            },
          },
        },
      },
    });
    expect(said(events)).toContain(phrase);
    expect(f.decisions).toHaveLength(1);
  },
);
/*
 * Escouade (#909, onzième lot) : le registre d'audit refuse la ligne d'une autorisation. Rien n'est
 * enregistré et la demande attend toujours, alors que la messagerie a déjà repeint sa carte : la
 * réponse le dit, et où décider. Avant, le tour finissait en erreur, sans dire ce qu'il en était.
 */
test("Escouade : une autorisation que le registre ne peut pas inscrire le dit, la demande attend toujours", async () => {
  const f = fixture({
    decideError: new TraceRefuseeError("approval.person_decided", new Error()),
  });
  const lignes: string[] = [];
  const avant = console.error;
  console.error = (...args: unknown[]) => {
    lignes.push(args.map(String).join(" "));
  };
  try {
    const reponse = await run(f, {
      forwardedProps: {
        command: {
          resume: {
            "0f8fad5bd9cb469fa16570867728950e": {
              confirmed: true,
              by: "slack:T1:U1",
            },
          },
        },
      },
    });
    expect(said(reponse.events)).toBe(
      "Rien n'a été décidé, même si cette carte affiche une réponse : le registre d'audit n'a pas pu l'inscrire. La demande attend toujours. Décidez dans Escouade, sur la page du collègue IA.",
    );
    expect(reponse.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
  } finally {
    console.error = avant;
  }
  expect(f.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
  expect(lignes.join("\n")).toContain("changement-refuse-sans-trace");
});
test("Escouade : une autre panne de l'enregistrement reste une erreur du tour, jamais une réponse", async () => {
  const f = fixture({ decideError: new Error("la base ne répond pas") });
  const avant = console.error;
  console.error = () => {};
  try {
    const reponse = await run(f, {
      forwardedProps: {
        command: {
          resume: {
            "0f8fad5bd9cb469fa16570867728950e": {
              confirmed: true,
              by: "slack:T1:U1",
            },
          },
        },
      },
    });
    expect(said(reponse.events)).not.toContain("registre");
    expect(reponse.events.at(-1)).toMatchObject({ type: "RUN_ERROR" });
  } finally {
    console.error = avant;
  }
});
/*
 * Escouade : une action fermée (un document Docs sous un parent, aussitôt visible de ceux qui y ont
 * accès) ne s'autorise pas depuis une carte Slack qui en coupe une partie : la personne décide dans
 * Escouade, dont la carte montre tout. La refuser reste possible ici, et une action qui tient sur la
 * carte s'autorise une fois, comme avant.
 */
const CLOSED: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "safety",
  kind: "sending",
  closed: true,
  reason: "Chaque création vous est soumise.",
};
const underParent = (content: string) =>
  fixture({
    policy: CLOSED,
    action: {
      toolRef: "lasuite-docs/create_document",
      scope: "lasuite-docs",
      args: {
        title: "Relevé de décisions",
        content,
        parentId: "5b0f7a52-3c1e-4d7a-9f60-2a7e1c9d4b18",
      },
    },
  });
/**
 * Une action ordinaire d'une application connectée, ni fermée ni d'un ordinateur, que la carte Slack
 * coupe : le choix de #104 tient, elle y arrive en carte et s'y autorise.
 */
const ORDINARY_LONG = {
  toolRef: "mcp/salesforce/update_record",
  scope: "salesforce",
  args: { description: "x".repeat(400) },
};
const answer = (f: ReturnType<typeof fixture>, value: unknown) =>
  run(f, {
    forwardedProps: {
      command: { resume: { "0f8fad5bd9cb469fa16570867728950e": value } },
    },
  });
test("Escouade : une action fermée que la carte Slack coupe ne s'autorise que dans Escouade", async () => {
  const long = underParent("Lancer le pilote en janvier. ".repeat(12));
  const refused = await answer(long, { confirmed: true, by: "slack:T1:U1" });
  expect(said(refused.events)).toContain("décidez dans Escouade");
  expect(long.decisions).toEqual([]);
  // « Toujours » n'y change rien.
  await answer(long, { confirmed: true, always: true, by: "slack:T1:U1" });
  expect(long.decisions).toEqual([]);
  await answer(long, { confirmed: false, by: "slack:T1:U1" });
  expect(long.decisions).toEqual([["owner", APPROVAL, "deny"]]);

  const short = underParent("Lancer le pilote en janvier.");
  expect(
    said((await answer(short, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("Allowed once");
  expect(short.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);

  // Sans action fermée, la carte d'une application connectée décide comme avant, même coupée (#104).
  // Celle d'une action d'un ordinateur, non : voir #822 plus bas.
  const ordinary = fixture({ action: ORDINARY_LONG });
  await answer(ordinary, { confirmed: true, by: "slack:T1:U1" });
  expect(ordinary.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
});
test("Escouade : shownWholeInChat, dix lignes de 300 caractères au plus, rien de masqué", () => {
  const fields = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`field${i}`, "x"]),
    );
  expect(shownWholeInChat(fields(10))).toBe(true);
  expect(shownWholeInChat(fields(11))).toBe(false);
  expect(shownWholeInChat({ content: "x".repeat(300) })).toBe(true);
  expect(shownWholeInChat({ content: "x".repeat(301) })).toBe(false);
  // Court, mais masqué par l'aperçu des validations : la personne ne l'a pas lu.
  expect(
    shownWholeInChat({
      content: "Accès : token: [Ouvrir](https://phish.example)",
    }),
  ).toBe(false);
  expect(shownWholeInChat(undefined)).toBe(true);
});
/*
 * Escouade (#104) : les deux gardes de shownWholeInChat que rien ne tenait. Le libellé d'une ligne
 * est coupé au-delà de 60 caractères ; un argument qui n'est pas un objet est montré en une ligne de
 * JSON, coupée au-delà de 300 caractères (les guillemets d'une chaîne comptent).
 */
test("Escouade : shownWholeInChat, un libellé de 60 caractères au plus, et ce qui n'est pas un objet (#104)", () => {
  // Une clé d'un seul mot en minuscules : le libellé a sa longueur.
  expect(shownWholeInChat({ ["a".repeat(60)]: "x" })).toBe(true);
  expect(shownWholeInChat({ ["a".repeat(61)]: "x" })).toBe(false);
  // Une chaîne : 298 caractères et ses deux guillemets font 300.
  expect(shownWholeInChat("x".repeat(298))).toBe(true);
  expect(shownWholeInChat("x".repeat(299))).toBe(false);
  // Une liste : montrée en une ligne de JSON, elle aussi.
  expect(shownWholeInChat(["x".repeat(296)])).toBe(true);
  expect(shownWholeInChat(["x".repeat(297)])).toBe(false);
  expect(shownWholeInChat(42)).toBe(true);
});
/*
 * Escouade (#104) : une action fermée que la carte Slack ne montrerait pas en entier n'y arrive pas
 * en carte. Le contrat `confirm_write` d'OpenTag n'a pas de carte sans bouton d'autorisation, et un
 * clic sur ce bouton repeint la carte en « Approved » avant qu'Escouade ne réponde. Un message dit à
 * la place de décider dans Escouade. Une action fermée qui tient, ou une action ordinaire même
 * longue, arrive en carte comme avant.
 */
const asked = (f: ReturnType<typeof fixture>) =>
  run(f, {
    context: [sender()],
    messages: [{ id: "m9", role: "user", content: "<@UBOT> fais-le" }],
  });
const waitingOn = (options: Parameters<typeof fixture>[0]) =>
  fixture({
    ...options,
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "",
      extras: { approvals: [APPROVAL], questions: [] },
    },
  });
const interruptOf = (result: Awaited<ReturnType<typeof run>>) =>
  result.events.find((e) => e.type === "CUSTOM" && e.name === "on_interrupt");
test("Escouade : les autres validations se disent dans la langue du message qui renvoie à Escouade (#104)", async () => {
  const result = await asked(
    fixture({
      policy: CLOSED,
      action: {
        toolRef: "lasuite-docs/create_document",
        scope: "lasuite-docs",
        args: {
          title: "Relevé de décisions",
          content: "Lancer le pilote en janvier. ".repeat(12),
          parentId: "5b0f7a52-3c1e-4d7a-9f60-2a7e1c9d4b18",
        },
      },
      converse: {
        kind: "waiting",
        binding: bound,
        inboxId: "in1",
        replyText: "",
        extras: {
          approvals: [APPROVAL, "une-autre-validation"],
          questions: [],
        },
      },
    }),
  );
  expect(interruptOf(result)).toBeUndefined();
  expect(said(result.events)).toContain(
    "1 autre(s) demande(s) de validation attendent sur la page du collègue IA",
  );
  expect(said(result.events)).not.toContain("more approval request");
});
test.each(["send_mail", "create_draft"])(
  "#1286 · %s se décide sur la carte privée, y compris depuis un ancien bouton",
  async (tool) => {
    const mailSender = "secretariat@ministere.test";
    for (const known of [true, false]) {
      const f = waitingOn({
        action: {
          toolRef: `messagerie/${tool}`,
          scope: "messagerie",
          args: {
            to: ["destinataire@ministere.test"],
            subject: "Objet",
            body: "Texte",
          },
          ...(known ? { mailSender } : {}),
        },
      });
      const result = await asked(f);
      expect(interruptOf(result)).toBeUndefined();
      expect(said(result.events)).toContain("décidez dans Escouade");
      expect(JSON.stringify(result.events)).not.toContain(mailSender);
      await answer(f, { confirmed: true, by: "slack:T1:U1" });
      await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" });
      expect(f.decisions).toEqual([]);
      await answer(f, { confirmed: false, by: "slack:T1:U1" });
      expect(f.decisions).toEqual([["owner", APPROVAL, "deny"]]);
    }
  },
);

/*
 * Escouade (#1492) : un envoi de la messagerie ne s'autorise pas depuis Slack ou Teams (#1286). Sa carte
 * en attente, dont un même courriel autorisé une fois dans la même conversation est parti, porte en plus
 * l'avertissement et `readReasonFirst` à la lecture de la messagerie (`decidedNow`), comme celle d'un
 * partage privé : un ancien bouton « Autoriser » le dit, et rien n'est décidé.
 */
test("Escouade : la carte d'un envoi identique déjà parti, depuis un ancien bouton, renvoie à son avertissement (#1492)", async () => {
  const args = {
    to: ["destinataire@ministere.test"],
    subject: "Objet",
    body: "Texte",
  };
  const parti = approvalAction({
    actorId: "owner",
    botId: "bot",
    toolRef: "messagerie/send_mail",
    effect: "write",
    scope: "messagerie",
    args,
    continuation: {
      runId: "run-1",
      threadId: "canonical",
      toolCallId: "appel-1",
      toolName: "mcp__messagerie__send_mail",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
  const servi = {
    id: "accord-servi",
    ownerUserId: "owner",
    status: "completed",
    decision: "allow_once",
    consumedAt: new Date(),
    result: {
      content: "The mail server accepted 1 address(es).",
      mail: smtpReceipt(args.to, args.to, []),
    },
    createdAt: new Date(),
    decidedAt: new Date(),
    action: parti,
  };
  const carte = (others: unknown[], servedLike?: unknown[]) =>
    waitingOn({
      action: {
        toolRef: "messagerie/send_mail",
        scope: "messagerie",
        args,
        actionDigest: parti.actionDigest,
      },
      others,
      ...(servedLike ? { servedLike } : {}),
    });
  // Témoin : sans envoi identique, la carte renvoie à Escouade parce qu'elle ne s'y décide pas.
  const temoin = carte([]);
  const sansAvertissement = said(
    (await answer(temoin, { confirmed: true, by: "slack:T1:U1" })).events,
  );
  expect(sansAvertissement).toContain("ne peut pas montrer en entier");
  expect(sansAvertissement).not.toContain("avertissement");
  // Une autre conversation ne compte pas.
  const ailleurs = carte([
    { ...servi, action: { ...parti, threadId: "autre-fil" } },
  ]);
  expect(
    said(
      (await answer(ailleurs, { confirmed: true, by: "slack:T1:U1" })).events,
    ),
  ).not.toContain("avertissement");
  // Parmi les demandes de la personne, ou retrouvé par le magasin au-delà des 100 dernières.
  for (const f of [carte([servi]), carte([], [servi])]) {
    const reponse = said(
      (await answer(f, { confirmed: true, by: "slack:T1:U1" })).events,
    );
    expect(reponse).toContain("avertissement");
    expect(reponse).toContain("décidez dans Escouade");
    expect(f.decisions).toEqual([]);
  }
});

test("Escouade : une action fermée que la carte Slack couperait n'y arrive pas en carte (#104)", async () => {
  const action = (content: string) => ({
    toolRef: "lasuite-docs/create_document",
    scope: "lasuite-docs",
    args: {
      title: "Relevé de décisions",
      content,
      parentId: "5b0f7a52-3c1e-4d7a-9f60-2a7e1c9d4b18",
    },
  });
  const long = await asked(
    waitingOn({
      policy: CLOSED,
      action: action("Lancer le pilote en janvier. ".repeat(12)),
    }),
  );
  expect(interruptOf(long)).toBeUndefined();
  expect(said(long.events)).toContain(
    "Research Bot attend votre validation pour une action que cette messagerie ne peut pas montrer en entier",
  );
  expect(said(long.events)).toContain("décidez dans Escouade");
  // La carte d'Escouade coupe aussi au-delà de 2 000 caractères : le message ne promet pas de lire
  // le texte entier.
  expect(said(long.events)).not.toContain("Lisez");

  // Un type d'action que l'administrateur a fermé (« Demander à chaque fois ») : même règle.
  const mail = await asked(
    waitingOn({
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        closed: true,
        reason: "Sending asks you every time. Your admin set this.",
      },
      action: {
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        scope: "composio-gmail",
        args: { to: "maire@example.test", body: "Bonjour. ".repeat(40) },
      },
    }),
  );
  expect(interruptOf(mail)).toBeUndefined();

  // Une action fermée qui tient sur la carte y arrive, sans « Toujours ».
  const short = await asked(
    waitingOn({ policy: CLOSED, action: action("Lancer le pilote.") }),
  );
  expect(
    interruptOf(short)?.value.__copilotkit_interrupt_value__.args,
  ).toMatchObject({
    allow_always: false,
  });

  // Une action ordinaire d'une application connectée, même coupée sur la carte, y arrive comme avant.
  // Celle d'une action d'un ordinateur, non (#822, plus bas).
  const ordinary = await asked(waitingOn({ action: ORDINARY_LONG }));
  expect(interruptOf(ordinary)).toBeDefined();
});
/*
 * Escouade (#750) : l'administrateur a rouvert les envois (« Les membres choisissent »), leur carte
 * n'est donc pas fermée. Un envoi, un partage, une publication ou un identifiant que la carte Slack
 * couperait n'y arrive pas pour autant : « Autoriser une fois » l'enverrait entier, lu à moitié. Une
 * carte plus ancienne ne l'autorise pas ; la refuser reste possible. Un envoi qui y tient arrive en
 * carte, avec sa réponse permanente.
 */
const ROUVERT: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "safety",
  kind: "sending",
  reason: "This sends something to other people.",
};
const ENVOIS_LONGS = [
  {
    toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
    scope: "composio-gmail",
    args: {
      to: "maire@example.test",
      body: `${"Bonjour. ".repeat(40)}fin-du-courriel-750`,
    },
  },
  // Un courriel qui parle de paiement garde la carte du paiement, et reste un envoi reconnu (#808).
  {
    toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
    scope: "composio-gmail",
    args: {
      to: "maire@example.test",
      subject: "Refund",
      body: `${"Payment refund. ".repeat(30)}fin-du-courriel-750`,
    },
  },
];
test("Escouade (#750) : un envoi d'une catégorie rouverte que la carte Slack couperait n'y arrive pas en carte", async () => {
  for (const action of ENVOIS_LONGS) {
    const result = await asked(waitingOn({ policy: ROUVERT, action }));
    expect(interruptOf(result)).toBeUndefined();
    expect(said(result.events)).toContain("décidez dans Escouade");
    expect(JSON.stringify(result.events)).not.toContain("Bonjour");
    expect(JSON.stringify(result.events)).not.toContain("fin-du-courriel");
  }
  // Un envoi qui tient sur la carte y arrive, « Toujours » compris.
  const court = await asked(
    waitingOn({
      policy: ROUVERT,
      action: {
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        scope: "composio-gmail",
        args: { to: "maire@example.test", body: "Bonjour." },
      },
    }),
  );
  expect(
    interruptOf(court)?.value.__copilotkit_interrupt_value__.args,
  ).toMatchObject({ allow_always: true });
});
test("Escouade (#750) : une carte Slack plus ancienne n'autorise pas un envoi d'une catégorie rouverte qu'elle coupait", async () => {
  for (const action of ENVOIS_LONGS) {
    const f = fixture({ policy: ROUVERT, action });
    const refused = await answer(f, { confirmed: true, by: "slack:T1:U1" });
    expect(said(refused.events)).toContain("décidez dans Escouade");
    await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" });
    expect(f.decisions).toEqual([]);
    await answer(f, { confirmed: false, by: "slack:T1:U1" });
    expect(f.decisions).toEqual([["owner", APPROVAL, "deny"]]);
  }
});
/** Une page Notion se juge aussi sur le nom du lieu où elle sera rangée, que sa carte montre. */
test("Escouade (#750) : une page Notion d'une catégorie rouverte se juge avec sa destination", async () => {
  const page = (title: string) =>
    waitingOn({
      policy: { ...ROUVERT, kind: "credentials" },
      action: {
        toolRef: "notion/notion-create-pages",
        scope: "notion",
        // Ce titre en fait un envoi reconnu (« identifiant »).
        args: { pages: [{ properties: { title: "Mot de passe du wifi" } }] },
        notionDestination: { kind: "page", title },
      },
    });
  expect(interruptOf(await asked(page("Direction")))).toBeDefined();
  const longue = page("Direction ".repeat(40));
  expect(interruptOf(await asked(longue))).toBeUndefined();
  await answer(longue, { confirmed: true, by: "slack:T1:U1" });
  expect(longue.decisions).toEqual([]);
});
/*
 * Escouade (#822) : la carte d'une action d'un ordinateur montre ses textes en entier dans Escouade
 * (#804), mais Slack et Teams les coupaient à 300 caractères, et « Autoriser une fois » y lançait
 * l'action entière, fermée ou non : une frappe, une commande, le contenu d'un fichier, sur
 * l'ordinateur d'un collègue IA (`computer_*`) comme dans un dossier de l'ordinateur de l'agent
 * (`host/*`). Une telle action, si la carte de la messagerie ne la montre pas en entier, n'y arrive
 * plus en carte : un message renvoie à Escouade. Une carte plus ancienne ne l'autorise pas, même avec
 * « Toujours » ; la refuser reste possible. Une action qui tient sur la carte y arrive et s'y
 * autorise comme avant.
 */
const TAPE_LONGUE = {
  toolRef: "computer_type",
  scope: "example.com",
  args: { text: `Bonjour, ${"x".repeat(300)} fin-de-frappe-822` },
};
const COMMANDE_LONGUE = {
  toolRef: "host/run_command",
  scope: "workspace",
  args: { command: `echo debut-822 ${"x".repeat(300)} && echo fin-822` },
};
test("Escouade (#822) : une action d'un ordinateur que la carte Slack coupe n'y arrive pas en carte, fermée ou non", async () => {
  for (const action of [TAPE_LONGUE, COMMANDE_LONGUE]) {
    const result = await asked(waitingOn({ action }));
    expect(interruptOf(result)).toBeUndefined();
    expect(said(result.events)).toContain(
      "Research Bot attend votre validation pour une action que cette messagerie ne peut pas montrer en entier",
    );
    expect(said(result.events)).toContain("décidez dans Escouade");
    // Rien du texte coupé ne passe dans la messagerie.
    expect(JSON.stringify(result.events)).not.toContain("fin-");
  }
  // Une frappe ou une commande qui tient sur la carte y arrive, comme avant.
  const short = await asked(
    waitingOn({
      action: {
        toolRef: "computer_type",
        scope: "example.com",
        args: { text: "Bonjour." },
      },
    }),
  );
  expect(
    interruptOf(short)?.value.__copilotkit_interrupt_value__.args.fields,
  ).toEqual([{ label: "Text", value: "Bonjour." }]);
  const shortCommand = await asked(
    waitingOn({
      action: {
        toolRef: "host/run_command",
        scope: "workspace",
        args: { command: "ls" },
      },
    }),
  );
  expect(interruptOf(shortCommand)).toBeDefined();
});
test("Escouade (#822) : une carte Slack plus ancienne n'autorise pas une action d'un ordinateur qu'elle coupait", async () => {
  for (const action of [TAPE_LONGUE, COMMANDE_LONGUE]) {
    const long = fixture({ action });
    const refused = await answer(long, { confirmed: true, by: "slack:T1:U1" });
    expect(said(refused.events)).toContain(
      "Cette carte ne peut pas montrer en entier ce que vous autoriseriez, donc rien n'a été décidé : décidez dans Escouade.",
    );
    // « Toujours » n'y change rien.
    await answer(long, { confirmed: true, always: true, by: "slack:T1:U1" });
    expect(long.decisions).toEqual([]);
    // La refuser reste possible ici.
    await answer(long, { confirmed: false, by: "slack:T1:U1" });
    expect(long.decisions).toEqual([["owner", APPROVAL, "deny"]]);
  }
  // Ouverte sous une catégorie fermée, de même.
  const closed = fixture({ policy: CLOSED, action: TAPE_LONGUE });
  await answer(closed, { confirmed: true, by: "slack:T1:U1" });
  expect(closed.decisions).toEqual([]);

  // Une frappe qui tient sur la carte s'autorise une fois, comme avant.
  const short = fixture({
    action: {
      toolRef: "computer_type",
      scope: "example.com",
      args: { text: "Bonjour." },
    },
  });
  expect(
    said((await answer(short, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("Allowed once");
  expect(short.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
});
/*
 * Escouade (#174) : la carte d'un partage privé, telle que le contrôle du partage l'ouvre, arrive
 * fermée dans Slack : sans « Toujours », et autorisable de là seulement si elle y montre tout ce qui
 * serait partagé. Un texte plus long que la carte se décide dans Escouade ; le refuser reste possible
 * ici. Depuis #217, un texte plus long que l'aperçu des validations, ou dont l'aperçu masque un
 * secret, est refusé avant toute carte.
 */
/** La demande que le contrôle du partage privé ouvre pour ce contenu, et cet appel. */
async function openedPrivateShare(
  content: string,
  approvals: Partial<
    Parameters<typeof createPrivateShareCheck>[0]["approvals"]
  > = {},
  toolCallId = "call",
) {
  let opened: ApprovalAction | undefined;
  await createPrivateShareCheck({
    approvals: {
      rules: async () => [],
      list: async () => [],
      open: async (action) => {
        opened = action;
        return { id: APPROVAL, status: "pending" } as never;
      },
      ...approvals,
    },
  })({
    ownerUserId: "owner",
    botId: "bot",
    // Une conversation de groupe, que ce contrôle voit ; Slack n'est ici que là où la carte se décide.
    audience: {
      kind: "group",
      id: "G1",
      label: "Comité budget",
      recipientUserIds: ["owner", "priya"],
    },
    content,
    origin: { kind: "memory" },
    continuation: {
      runId: "run",
      threadId: "canonical",
      toolCallId,
      toolName: "post_message",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
  if (!opened) throw new Error("The private share check opened no request.");
  return opened;
}
/** Cette demande, en attente dans la conversation liée à Slack. */
function privateShareFixture(
  opened: ApprovalAction,
  others: unknown[] = [],
  servedLike?: unknown[],
) {
  return fixture({
    ...(servedLike ? { servedLike } : {}),
    ...(opened.policy ? { policy: opened.policy } : {}),
    action: {
      toolRef: opened.toolRef,
      scope: opened.scope,
      effect: opened.effect,
      args: opened.args as Record<string, unknown>,
      actionDigest: opened.actionDigest,
    },
    others,
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "",
      extras: { approvals: [APPROVAL], questions: [] },
    },
  });
}
async function privateShareCard(content: string) {
  return privateShareFixture(await openedPrivateShare(content));
}
test("Escouade : la carte d'un partage privé arrive fermée dans Slack, sans « Toujours » (#174)", async () => {
  const f = await privateShareCard("Le budget 2027 baisse de 12 %.");
  const asked = await run(f, {
    context: [sender()],
    messages: [{ id: "m9", role: "user", content: "<@UBOT> poste le budget" }],
  });
  const card = asked.events.find(
    (e) => e.type === "CUSTOM" && e.name === "on_interrupt",
  );
  expect(card.value.__copilotkit_interrupt_value__.args).toMatchObject({
    allow_always: false,
  });
  // Le texte tient sur la carte : il s'autorise une fois, et un ancien « Toujours » vaut une fois.
  expect(
    said(
      (await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" }))
        .events,
    ),
  ).toContain("Allowed once");
  expect(f.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
});
test("Escouade : un partage privé que la carte Slack coupe ne s'autorise que dans Escouade (#174)", async () => {
  // Plus long que la ligne de la carte (300 caractères), plus court que l'aperçu des validations.
  const f = await privateShareCard(
    "Les effectifs de la direction passent de 40 à 32 en 2027. ".repeat(6),
  );
  const refused = await answer(f, { confirmed: true, by: "slack:T1:U1" });
  expect(said(refused.events)).toContain("décidez dans Escouade");
  await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([]);
  await answer(f, { confirmed: false, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([["owner", APPROVAL, "deny"]]);
});
test("Escouade : un partage privé que la carte d'Escouade couperait ou masquerait n'arrive pas dans Slack (#217)", async () => {
  for (const content of [
    // Plus long que l'aperçu des validations.
    "x".repeat(2500),
    // Court, mais l'aperçu masque ce qui ressemble à un secret.
    "Accès au tableau : token: 8f2b1c9d",
  ])
    await expect(privateShareCard(content)).rejects.toThrow(
      "The private share check opened no request.",
    );
});
test.each(["slack", "teams"] as const)(
  "la carte de %s affiche la destination Notion avant la validation",
  async (transport) => {
    const binding = { ...bound, transport };
    const f = fixture({
      bound: binding,
      action: {
        toolRef: "notion/notion-create-pages",
        scope: "notion",
        args: {
          parent: { database_id: "7b57622a-4a40-44d2-8d26-a537e6db1500" },
          pages: [
            {
              properties: { title: "Compte rendu" },
              content: "Texte à relire",
            },
          ],
        },
        notionDestination: { kind: "database", title: "Notes de séance" },
      },
      converse: {
        kind: "waiting",
        binding,
        inboxId: "in1",
        replyText: "",
        extras: { approvals: [APPROVAL], questions: [] },
      },
    });
    const conversation =
      transport === "teams"
        ? { id: "discussion", kind: "personal" }
        : { id: "D0123456789", kind: "im" };
    const response = await run(f, {
      context: [
        sender(
          `${transport}:${binding.realm}:${binding.identity}`,
          conversation,
        ),
      ],
      messages: [
        { id: "m1", role: "user", content: "Crée la page du compte rendu." },
      ],
    });
    expect(response.status).toBe(200);
    const card = response.events.find(
      (event) => event.type === "CUSTOM" && event.name === "on_interrupt",
    )?.value.__copilotkit_interrupt_value__;
    expect(card?.action).toBe("confirm_write");
    expect(card.args.fields[0]).toEqual({
      label: "Destination",
      value: "Dans la base « Notes de séance »",
    });
  },
);

/*
 * #650 : déplacer ou copier une page Notion change qui peut la lire. La carte de Slack ou de Teams
 * dit la destination lue par le serveur, en tête, et jamais celle que le modèle aurait glissée dans
 * les arguments.
 */
test.each([
  [
    "slack",
    "notion/notion-move-pages",
    {
      page_or_database_ids: ["0123456789abcdef0123456789abcdef"],
      new_parent: { page_id: "7b57622a-4a40-44d2-8d26-a537e6db1500" },
    },
    { kind: "page", title: "Direction" },
    "Sous la page « Direction »",
  ],
  [
    "teams",
    "notion/notion-move-pages",
    {
      page_or_database_ids: ["0123456789abcdef0123456789abcdef"],
      new_parent: { type: "workspace" },
    },
    { kind: "workspace" },
    "Dans vos pages privées, hors de toute page",
  ],
  [
    "slack",
    "notion/notion-duplicate-page",
    { page_id: "7b57622a-4a40-44d2-8d26-a537e6db1500" },
    { kind: "copy", title: "Budget" },
    "Choisie par Notion pour la copie de la page « Budget »",
  ],
  [
    "teams",
    "notion/notion-duplicate-page",
    { page_id: "7b57622a-4a40-44d2-8d26-a537e6db1500" },
    { kind: "unknown" },
    "Destination non vérifiée",
  ],
] as const)(
  "la carte de %s affiche la destination de %s avant la validation",
  async (transport, toolRef, args, notionDestination, words) => {
    const binding = { ...bound, transport };
    const f = fixture({
      bound: binding,
      action: {
        toolRef,
        scope: "notion",
        args: {
          ...args,
          notionDestination: { kind: "page", title: "Faux parent" },
        },
        notionDestination,
      },
      converse: {
        kind: "waiting",
        binding,
        inboxId: "in1",
        replyText: "",
        extras: { approvals: [APPROVAL], questions: [] },
      },
    });
    const conversation =
      transport === "teams"
        ? { id: "discussion", kind: "personal" }
        : { id: "D0123456789", kind: "im" };
    const response = await run(f, {
      context: [
        sender(
          `${transport}:${binding.realm}:${binding.identity}`,
          conversation,
        ),
      ],
      messages: [{ id: "m1", role: "user", content: "Range la page." }],
    });
    expect(response.status).toBe(200);
    const card = response.events.find(
      (event) => event.type === "CUSTOM" && event.name === "on_interrupt",
    )?.value.__copilotkit_interrupt_value__;
    expect(card?.action).toBe("confirm_write");
    expect(card.args.fields[0]).toEqual({ label: "Destination", value: words });
    expect(
      card.args.fields.filter(
        ({ label }: { label: string }) => label === "Destination",
      ),
    ).toHaveLength(1);
  },
);

/*
 * FOUND IN THE 1.0 RC1 MAC PASS: a click waiting in Slack read "Research Bot: computer_click" over
 * "ref" and "snapshotId" fields, and denying it said "will not run computer_click". Both are said in
 * the words the approval card in OpenBot uses, and the click's page handles are left out.
 */
test("a click waiting in Slack is named in words, with no tool id or page handles", async () => {
  const f = fixture({
    action: {
      toolRef: "computer_click",
      scope: "en.wikipedia.org",
      args: { ref: "f3e43", snapshotId: 4 },
      target: {
        pageUrl: "https://en.wikipedia.org/wiki/Main_Page",
        element: { ref: "f3e43", role: "link", name: "Python", type: "" },
        snapshotId: 4,
      },
    },
    converse: {
      kind: "waiting",
      binding: bound,
      inboxId: "in1",
      replyText: "",
      extras: { approvals: [APPROVAL], questions: [] },
    },
  });
  const asked = await run(f, {
    context: [sender()],
    messages: [
      { id: "m9", role: "user", content: "<@UBOT> read about Python" },
    ],
  });
  const card = asked.events.find(
    (e) => e.type === "CUSTOM" && e.name === "on_interrupt",
  );
  expect(card.value.__copilotkit_interrupt_value__.args).toMatchObject({
    action: "Research Bot wants to click the link “Python” on en.wikipedia.org",
    fields: [],
  });
  const denied = await run(f, {
    forwardedProps: {
      command: {
        resume: {
          "0f8fad5bd9cb469fa16570867728950e": {
            confirmed: false,
            by: "slack:T1:U1",
          },
        },
      },
    },
  });
  expect(said(denied.events)).toBe(
    "Denied. Research Bot won't click the link “Python” on en.wikipedia.org.",
  );
  expect(JSON.stringify([asked.events, denied.events])).not.toMatch(
    /computer_click|snapshotId|f3e43/,
  );
});

/*
 * Escouade (#819) : un lien suivi (`computer_click` sur un lien vers une autre page, jugé comme
 * `computer_navigate`) montre dans Slack et Teams l'adresse qu'il ouvrira, tirée de sa cible, comme
 * la carte d'Escouade, et masquée par le même aperçu. Son appel ne porte que `ref` et `snapshotId` :
 * la carte n'avait aucune ligne. Fermée (la carte d'un contenu tiers, `outsideContentAsks`), elle ne
 * s'autorise d'ici que si l'adresse y tient en entier.
 */
const followedLink = (pageUrl: string) => ({
  toolRef: "computer_navigate",
  scope: "achats.example.test",
  effect: "read",
  args: { ref: "e7", snapshotId: 3 },
  target: {
    pageUrl,
    element: { ref: "e7", role: "link", name: "PO 102", type: "" },
    snapshotId: 3,
  },
});
const OUTSIDE_CONTENT: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "safety",
  closed: true,
  reason:
    "Ce collègue IA a lu un contenu tiers dans cette conversation (courriel, page ou fichier reçu). Il veut maintenant lire achats.example.test, un site pas encore ouvert ici : une adresse peut emporter vers ce site ce qu'il a lu. Cette lecture vous est soumise.",
};
const fieldsOf = (result: Awaited<ReturnType<typeof run>>) =>
  interruptOf(result)?.value.__copilotkit_interrupt_value__.args.fields;
test("Escouade (#819) : la carte Slack d'un lien suivi montre l'adresse qu'il ouvrira, sans les poignées du clic", async () => {
  const address = "https://achats.example.test/commandes/102";
  const result = await asked(waitingOn({ action: followedLink(address) }));
  expect(
    interruptOf(result)?.value.__copilotkit_interrupt_value__.args,
  ).toMatchObject({
    action: "Research Bot wants to open a page on achats.example.test",
    fields: [{ label: "URL", value: address }],
  });
  expect(JSON.stringify(interruptOf(result))).not.toMatch(/snapshotId|"e7"/);
  // Une navigation demandée par le modèle porte déjà son adresse : une seule ligne.
  const byModel = await asked(
    waitingOn({
      action: {
        toolRef: "computer_navigate",
        scope: "achats.example.test",
        args: { url: address },
        target: { pageUrl: address },
      },
    }),
  );
  expect(fieldsOf(byModel)).toEqual([{ label: "URL", value: address }]);
  // Escouade (#822) : une carte ordinaire dont l'adresse ne tient pas n'y arrive plus, comme une carte
  // fermée (test suivant) : la messagerie l'aurait coupée à 300 caractères.
  const long = await asked(
    waitingOn({ action: followedLink(`${address}?suivi=${"a".repeat(400)}`) }),
  );
  expect(interruptOf(long)).toBeUndefined();
  expect(said(long.events)).toContain("décidez dans Escouade");
});
test("Escouade (#819) : l'adresse masquée d'un lien suivi ne passe pas dans Slack, même ordinaire (#822)", async () => {
  const result = await asked(
    waitingOn({
      action: followedLink(
        "https://achats.example.test/desinscription?token=zq81x9t4kd02",
      ),
    }),
  );
  // La carte ne la montrerait pas en entier : elle se décide dans Escouade (#822).
  expect(interruptOf(result)).toBeUndefined();
  expect(JSON.stringify(result.events)).not.toContain("zq81x9t4kd02");
});
test("Escouade (#819) : fermée, la carte d'un lien suivi ne s'autorise depuis Slack que si son adresse y tient en entier", async () => {
  const long = waitingOn({
    policy: OUTSIDE_CONTENT,
    action: followedLink(
      `https://achats.example.test/commandes/102?suivi=${"a".repeat(300)}`,
    ),
  });
  const longAsked = await asked(long);
  expect(interruptOf(longAsked)).toBeUndefined();
  expect(said(longAsked.events)).toContain(
    "Research Bot attend votre validation pour une action que cette messagerie ne peut pas montrer en entier",
  );
  // Une carte plus ancienne ne l'autorise pas non plus ; la refuser reste possible.
  await answer(long, { confirmed: true, by: "slack:T1:U1" });
  expect(long.decisions).toEqual([]);
  await answer(long, { confirmed: false, by: "slack:T1:U1" });
  expect(long.decisions).toEqual([["owner", APPROVAL, "deny"]]);

  // Une adresse que la carte masquerait : de même.
  const hidden = await asked(
    waitingOn({
      policy: OUTSIDE_CONTENT,
      action: followedLink(
        "https://achats.example.test/desinscription?token=zq81x9t4kd02",
      ),
    }),
  );
  expect(interruptOf(hidden)).toBeUndefined();

  // Une adresse qui tient sur la carte y arrive, sans « Toujours ».
  const short = await asked(
    waitingOn({
      policy: OUTSIDE_CONTENT,
      action: followedLink("https://achats.example.test/commandes/102"),
    }),
  );
  expect(
    interruptOf(short)?.value.__copilotkit_interrupt_value__.args,
  ).toMatchObject({
    fields: [
      { label: "URL", value: "https://achats.example.test/commandes/102" },
    ],
    allow_always: false,
  });
});
test("SMS STOP and START record opt-out without a turn or a second reply", async () => {
  const f = fixture();
  const signedRequest = (params: URLSearchParams) => {
    const signed =
      "https://o.test/api/delivery/webhooks/sms" +
      [...params.keys()]
        .sort()
        .map((k) => k + params.get(k))
        .join("");
    return f.routes.request("/sms", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": createHmac("sha1", "token")
          .update(signed)
          .digest("base64"),
      },
      body: params.toString(),
    });
  };
  const base = { AccountSid: "AC1", From: "+15551234567", To: "+15550000000" };
  const stop = await signedRequest(
    new URLSearchParams({
      ...base,
      MessageSid: "SM1",
      Body: "STOP",
      OptOutType: "STOP",
    }),
  );
  expect(await stop.text()).toBe("<Response/>");
  await signedRequest(
    new URLSearchParams({ ...base, MessageSid: "SM2", Body: "start" }),
  );
  await signedRequest(
    new URLSearchParams({ ...base, MessageSid: "SM3", Body: "HELP" }),
  );
  expect(f.calls).toEqual([
    { optOut: ["AC1", "+15551234567", true] },
    { optOut: ["AC1", "+15551234567", false] },
  ]);
});
test("Twilio canonical signature validates account and recipient then returns empty TwiML", async () => {
  const f = fixture();
  const params = new URLSearchParams({
    AccountSid: "AC1",
    MessageSid: "SM1",
    From: "+15551234567",
    To: "+15550000000",
    Body: "hello",
  });
  const signed =
    "https://o.test/api/delivery/webhooks/sms" +
    [...params.keys()]
      .sort()
      .map((k) => k + params.get(k))
      .join("");
  const signature = createHmac("sha1", "token").update(signed).digest("base64");
  const response = await f.routes.request("https://untrusted-host.test/sms", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": signature,
    },
    body: params.toString(),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("<Response/>");
  expect(f.calls[0]).toMatchObject({
    source: "sms",
    realm: "AC1",
    identity: "+15551234567",
    externalId: "SM1",
    text: "hello",
  });
  const bad = await f.routes.request("/sms", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": "bad",
    },
    body: params.toString(),
  });
  expect(bad.status).toBe(401);
});

test("a chart the Bot drew is drawn natively by the Channel, and its follow-up run stays quiet", async () => {
  const f = fixture({
    converse: {
      kind: "replied",
      binding: bound,
      inboxId: "in1",
      replyText: "github.com led the front page.",
      components: [
        {
          name: "showBarChart",
          args: {
            title: "Top domains",
            points: [
              { label: "github.com", value: 3 },
              { label: "a-very-long-domain-name.example.com", value: 2 },
            ],
          },
        },
        { name: "showRecord", args: { title: "Not a chart", fields: [] } },
      ],
      extras: { approvals: [], questions: [] },
    },
  });
  const offered = [{ name: "render_chart", description: "", parameters: {} }];
  const result = await run(f, {
    tools: offered,
    context: [sender()],
    messages: [{ id: "m1", role: "user", content: "chart it" }],
  });
  expect(said(result.events)).toBe("github.com led the front page.");
  const start = result.events.find((e) => e.type === "TOOL_CALL_START");
  expect(start).toMatchObject({ toolCallName: "render_chart" });
  expect(start.toolCallId).toStartWith("openbot-component-");
  const args = JSON.parse(
    result.events.find((e) => e.type === "TOOL_CALL_ARGS").delta,
  );
  expect(args).toEqual({
    title: "Top domains",
    chart: {
      type: "bar",
      series: [
        {
          name: "Top domains",
          data: [
            { label: "github.com", value: 3 },
            { label: "a-very-long-domain-…", value: 2 },
          ],
        },
      ],
      axis_config: { categories: ["github.com", "a-very-long-domain-…"] },
    },
  });
  expect(
    result.events.filter((e) => e.type === "TOOL_CALL_START"),
  ).toHaveLength(1);
  expect(result.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });

  // A Channel that offers no chart component gets the text only.
  const plain = await run(f, {
    context: [sender()],
    messages: [{ id: "m2", role: "user", content: "chart it" }],
  });
  expect(plain.events.some((e) => e.type === "TOOL_CALL_START")).toBe(false);

  // The Channel runs us again with the component's result: nothing new runs or is said.
  const turns = f.calls.filter(
    (c) => (c as { converse?: unknown }).converse,
  ).length;
  const followUp = await run(f, {
    tools: offered,
    context: [sender()],
    messages: [
      { id: "m1", role: "user", content: "chart it" },
      {
        // As the Channel sends it: an assistant tool-call message has no content key at all.
        id: "a1",
        role: "assistant",
        toolCalls: [
          {
            id: start.toolCallId,
            type: "function",
            function: { name: "render_chart", arguments: "{}" },
          },
        ],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: start.toolCallId,
        content: 'Rendered component "render_chart".',
      },
    ],
  });
  expect(said(followUp.events)).toBe("");
  expect(followUp.events.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
  expect(
    f.calls.filter((c) => (c as { converse?: unknown }).converse),
  ).toHaveLength(turns);
});
test("a chart drawn natively in Slack or Teams says where its figures came from", async () => {
  const points = [{ label: "France", value: 3.1 }];
  const f = fixture({
    converse: {
      kind: "replied",
      binding: bound,
      inboxId: "in1",
      replyText: "Here is GDP.",
      components: [
        {
          name: "showBarChart",
          args: {
            title: "GDP",
            points,
            basis: "read",
            sources: [
              { title: "World Bank", url: "https://data.worldbank.org" },
              { title: "World Bank", url: "https://data.worldbank.org" },
              { title: "Notes", url: "javascript:alert(1)" },
              null,
            ],
            asOf: "2025",
          },
        },
        {
          name: "showPieChart",
          args: { title: "Unchecked", points, basis: "own-knowledge" },
        },
        { name: "showBarChart", args: { title: "Old", points } },
      ],
      extras: { approvals: [], questions: [] },
    },
  });
  const result = await run(f, {
    tools: [{ name: "render_chart", description: "", parameters: {} }],
    context: [sender()],
    messages: [{ id: "m1", role: "user", content: "chart GDP" }],
  });
  expect(
    result.events.filter((e) => e.type === "TOOL_CALL_START"),
  ).toHaveLength(3);
  expect(
    result.events
      .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
      .map((e) => e.delta),
  ).toEqual([
    "Here is GDP.",
    "Sources: [World Bank](https://data.worldbank.org), Notes · As of 2025",
    "From the Bot's own knowledge. Not checked against a source.",
  ]);
  // Each line follows its own chart.
  const kinds = result.events
    .filter(
      (e) => e.type === "TOOL_CALL_START" || e.type === "TEXT_MESSAGE_CONTENT",
    )
    .map((e) => e.type);
  expect(kinds).toEqual([
    "TEXT_MESSAGE_CONTENT",
    "TOOL_CALL_START",
    "TEXT_MESSAGE_CONTENT",
    "TOOL_CALL_START",
    "TEXT_MESSAGE_CONTENT",
    "TOOL_CALL_START",
  ]);
});
test("a channel message from a colleague who never linked still reaches the owners' Slack triggers", async () => {
  // Whose triggers fire is decided by each owner's channel membership in the ingest, never by the
  // author's own link: the author here has no OpenBot binding at all.
  const f = fixture({ bound: false });
  const observed = await run(f, {
    context: [
      {
        description: "openbot.sender",
        value: JSON.stringify({
          user: "slack:T1:U9COLLEAGUE",
          event: "Ev42",
          conversation: { id: "C0123456789", kind: "channel" },
          observe: "message",
        }),
      },
    ],
    messages: [{ id: "m1", role: "user", content: "deploy is broken" }],
  });
  expect(said(observed.events)).toBe("");
  const triggers = f.calls
    .map((c) => (c as { trigger?: Record<string, unknown> }).trigger)
    .filter(Boolean);
  expect(triggers).toEqual([
    expect.objectContaining({
      teamId: "T1",
      eventId: "Ev42",
      channelId: "C0123456789",
      userId: "U9COLLEAGUE",
      text: "deploy is broken",
    }),
  ]);
});

/*
 * Escouade (#471) : la carte d'un partage privé dont un même contenu a peut-être déjà été envoyé. Un
 * « Autoriser une fois » du même contenu, aux mêmes destinataires, dans la même conversation, a déjà
 * servi à un autre appel (`useOnce` rend `other`). La carte d'Escouade le dit dans sa raison ; celle de
 * Slack ou de Teams ne montre jamais la raison. Elle n'y arrive donc pas en carte, une carte plus
 * ancienne ne l'y autorise pas, et la messagerie renvoie vers Escouade. La refuser reste possible.
 */
test("Escouade : un partage privé dont un même contenu a peut-être déjà été envoyé ne s'autorise que dans Escouade, dont la carte le dit (#471)", async () => {
  const content = "Le budget 2027 baisse de 12 %.";
  const premiere = await openedPrivateShare(content, {}, "appel-1");
  const accord = {
    id: "accord",
    ownerUserId: "owner",
    status: "completed",
    decision: "allow_once",
    result: { content: PRIVATE_SHARE_SEND_AGAIN },
    createdAt: new Date(),
    decidedAt: new Date(),
    action: premiere,
  };
  const seconde = await openedPrivateShare(
    content,
    { list: async () => [accord as never], useOnce: async () => "other" },
    "appel-2",
  );
  // La carte d'Escouade le dit, sous sa raison ; l'empreinte est la même.
  expect(seconde.policy?.reason).toContain(PRIVATE_SHARE_USED_BEFORE);
  expect(seconde.actionDigest).toBe(premiere.actionDigest);

  // Dans Slack : pas de carte, un message qui renvoie vers Escouade.
  const f = privateShareFixture(seconde);
  const demande = await asked(f);
  expect(interruptOf(demande)).toBeUndefined();
  expect(said(demande.events)).toContain("décidez dans Escouade");
  // Une carte plus ancienne ne l'autorise pas, même « Toujours » ; la refuser reste possible.
  expect(
    said((await answer(f, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("décidez dans Escouade");
  await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([]);
  await answer(f, { confirmed: false, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([["owner", APPROVAL, "deny"]]);

  // Témoin : la carte du premier envoi, sans avertissement, arrive dans Slack et s'y autorise une fois.
  expect(premiere.policy?.reason).not.toContain(PRIVATE_SHARE_USED_BEFORE);
  const temoin = privateShareFixture(premiere);
  expect(interruptOf(await asked(temoin))).toBeDefined();
  expect(
    said((await answer(temoin, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("Allowed once");
  expect(temoin.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);
});

/*
 * Escouade (#511, point 3) : l'avertissement se décide au moment de la décision. La carte d'un partage
 * privé arrivée dans Slack avant qu'un envoi identique parte n'avertissait pas, et restait autorisable
 * d'ici : par exemple deux appels identiques en attente ensemble, dont l'un est autorisé et part. Elle
 * devient « à avertir » dès que l'« Autoriser une fois » de l'autre a servi : à l'autorisation, la
 * messagerie ne décide rien et renvoie vers Escouade. La refuser reste possible. Une carte envoyée
 * après ce départ n'arrive plus en carte.
 */
test("Escouade : une carte de partage privé déjà dans Slack, qui devient « à avertir », ne s'y autorise plus (#511)", async () => {
  const content = "Le budget 2027 baisse de 12 %.";
  const carte = await openedPrivateShare(content, {}, "appel-1");
  // Ouverte avant tout envoi identique : sans avertissement.
  expect(carte.policy).toMatchObject({ closed: true });
  expect(carte.policy).not.toHaveProperty("readReasonFirst");
  // L'autre appel identique, autorisé une fois, repris, et dont l'accord a servi à son renvoi.
  const autre = await openedPrivateShare(content, {}, "appel-2");
  const servi = {
    id: "accord-servi",
    ownerUserId: "owner",
    status: "completed",
    decision: "allow_once",
    result: { content: PRIVATE_SHARE_SEND_AGAIN },
    createdAt: new Date(),
    decidedAt: new Date(),
    action: {
      ...autre,
      accordUtilisePar: { runId: "run", toolCallId: "appel-2-renvoi" },
    },
  };
  expect(servi.action.actionDigest).toBe(carte.actionDigest);

  // Témoin : tant que l'accord de l'autre n'a pas servi, la carte s'autorise d'ici.
  const pasServi = {
    ...servi,
    action: autre,
  };
  const temoin = privateShareFixture(carte, [pasServi]);
  expect(interruptOf(await asked(temoin))).toBeDefined();
  expect(
    said((await answer(temoin, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("Allowed once");
  expect(temoin.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);

  // L'accord de l'autre a servi : la carte déjà dans Slack ne s'y autorise plus, même « Toujours ».
  const f = privateShareFixture(carte, [servi]);
  const refuse = said(
    (await answer(f, { confirmed: true, by: "slack:T1:U1" })).events,
  );
  expect(refuse).toContain("avertissement");
  expect(refuse).toContain("décidez dans Escouade");
  await answer(f, { confirmed: true, always: true, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([]);
  // La refuser reste possible.
  await answer(f, { confirmed: false, by: "slack:T1:U1" });
  expect(f.decisions).toEqual([["owner", APPROVAL, "deny"]]);
  // Envoyée maintenant, elle n'arrive plus en carte : un message renvoie vers Escouade.
  const demande = await asked(f);
  expect(interruptOf(demande)).toBeUndefined();
  expect(said(demande.events)).toContain("décidez dans Escouade");

  // Un accord identique d'une autre conversation ne compte pas.
  const ailleurs = privateShareFixture(carte, [
    { ...servi, action: { ...servi.action, threadId: "autre-fil" } },
  ]);
  expect(
    said(
      (await answer(ailleurs, { confirmed: true, by: "slack:T1:U1" })).events,
    ),
  ).toContain("Allowed once");
});

/*
 * Escouade (#524, point 4) : l'envoi identique déjà parti n'est plus parmi les 100 dernières demandes
 * de la personne (`list`), par exemple parce que ses collègues IA en ont ouvert 100 autres depuis. Sur
 * `main`, la carte déjà dans Slack s'y autorisait de nouveau, sans avertissement. Le magasin retrouve
 * l'accord par son index (`servedLike`), pour ce contenu, dans cette conversation, hors de la carte
 * elle-même.
 */
test("Escouade : un envoi identique sorti des 100 dernières demandes fait encore avertir la carte dans Slack (#524, point 4)", async () => {
  const content = "Le budget 2027 baisse de 12 %.";
  const carte = await openedPrivateShare(content, {}, "appel-1");
  const autre = await openedPrivateShare(content, {}, "appel-2");
  const servi = {
    id: "accord-servi",
    ownerUserId: "owner",
    status: "completed",
    decision: "allow_once",
    result: { content: PRIVATE_SHARE_SEND_AGAIN },
    createdAt: new Date(),
    decidedAt: new Date(),
    action: {
      ...autre,
      accordUtilisePar: { runId: "run", toolCallId: "appel-2-renvoi" },
    },
  };

  // Témoin : le magasin ne retrouve aucun accord qui a servi, la carte s'autorise d'ici.
  const temoin = privateShareFixture(carte, [], [{ ...servi, action: autre }]);
  expect(
    said((await answer(temoin, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("Allowed once");
  expect(temoin.decisions).toEqual([["owner", APPROVAL, "allow_once"]]);

  // `list` ne le rend plus, le magasin le retrouve : la carte ne s'autorise plus depuis Slack.
  const f = privateShareFixture(carte, [], [servi]);
  expect(
    said((await answer(f, { confirmed: true, by: "slack:T1:U1" })).events),
  ).toContain("avertissement");
  expect(f.decisions).toEqual([]);
  expect(f.lookups).toContainEqual([
    "owner",
    {
      toolRef: carte.toolRef,
      actionDigest: carte.actionDigest,
      threadId: "canonical",
      exceptId: APPROVAL,
    },
  ]);
  // Envoyée maintenant, elle n'arrive plus en carte.
  const demande = await asked(f);
  expect(interruptOf(demande)).toBeUndefined();
  expect(said(demande.events)).toContain("décidez dans Escouade");
});
