import { expect, test } from "bun:test";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import {
  refusPlafond,
  TourRefuseParLeBudget,
} from "../src/consommation/budget";
import {
  type ConverseResult,
  createDeliveryRouter,
  WAIT_FOR_TURN_MS,
} from "../src/delivery/router";
import type {
  deliveryBindings,
  deliveryInbox,
  deliveryOutbox,
  pushDevices,
} from "../src/db/schema/delivery";
import { DeliveryProviderError } from "../src/delivery/types";

// Les lignes entières, comme la base les rend : le magasin du routeur les type ainsi.
type BindingRow = typeof deliveryBindings.$inferSelect;
type InboxRow = typeof deliveryInbox.$inferSelect;
type OutboxRow = typeof deliveryOutbox.$inferSelect;
type DeviceRow = typeof pushDevices.$inferSelect;
/**
 * Rien : le magasin rend `null` quand la ligne manque (`[0] ?? null`), mais le type qu'il en tire ne
 * le dit pas. Le faux magasin rend le même `null` sous le type du vrai.
 */
const nothing = null as never;

const scope = {
  ownerUserId: "owner",
  channelId: "channel",
  agentId: "bot",
  threadId: "canonical",
};
const binding: BindingRow = {
  ...scope,
  id: "binding",
  transport: "slack",
  realm: "T",
  identity: "U",
  address: "D",
  enabled: true,
  mentionId: null,
  optedOutAt: null,
  createdAt: new Date(0),
};
function fixture(
  override: Partial<BindingRow> = {},
  turnHook?: (router: ReturnType<typeof createDeliveryRouter>) => Promise<void>,
) {
  const ownedBinding = { ...binding, ...override };
  const inbox: InboxRow = {
    ...scope,
    id: "in",
    bindingId: "binding",
    source: "slack",
    realm: "T",
    externalId: "event",
    text: "Hi",
    state: "queued",
    error: null,
    createdAt: new Date(0),
  };
  const outbound: OutboxRow = {
    ...scope,
    id: "out",
    dedupeKey: "out",
    bindingId: "binding",
    deviceId: null,
    transport: "slack",
    text: "Reply",
    kind: "reply",
    requestId: null,
    state: "queued",
    error: null,
    providerId: null,
    createdAt: new Date(0),
  };
  const offered: unknown[] = [];
  const statuses: unknown[] = [];
  const calls: unknown[] = [];
  let live = true;
  // Escouade (#430) : la conversation au travail, un message reçu avant qui attend, et la file.
  const waiting = { busy: false, earlier: false, accepted: true };
  const parked: string[] = [];
  const released: unknown[] = [];
  const finished: string[] = [];
  const store = {
    findBinding: async (
      _source: string,
      realm: string,
      identity: string,
      address?: string,
    ) =>
      realm === ownedBinding.realm &&
      identity === ownedBinding.identity &&
      (!address || address === ownedBinding.address)
        ? ownedBinding
        : nothing,
    binding: async () => ownedBinding,
    bindingsFor: async () => [ownedBinding],
    bindingsByUse: async () => [ownedBinding],
    checkInConversations: async () => [],
    devices: async (): Promise<DeviceRow[]> => [],
    offerInbox: async (input: unknown) => {
      offered.push(input);
      return { queued: true, id: "in" };
    },
    inbox: async () => inbox,
    setInbox: async (_id: string, state: string, error?: string | null) => {
      statuses.push({ state, error });
    },
    offerOutbox: async (input: unknown) => {
      offered.push(input);
      return outbound;
    },
    outbox: async () => outbound,
    startOutbox: async () => outbound,
    setOutbox: async (
      _id: string,
      state: string,
      error?: string | null,
      providerId?: string,
    ) => {
      statuses.push({ state, error, providerId });
    },
    offerReceipt: async () => {},
    removeDevice: async () => {},
    device: async () => nothing,
    recordInbox: async (input: Record<string, unknown>) => {
      offered.push({ recorded: input });
      return input.externalId === "seen" ? nothing : { ...inbox, id: "in2" };
    },
    setSmsOptOut: async (...input: unknown[]) => {
      calls.push({ optOut: input });
      return [{ id: "binding", ownerUserId: "owner", channelId: "channel" }];
    },
    botIdentity: async (agentId: string) => ({ agentId, name: "Research Bot" }),
    waitInbox: async (id: string) => {
      parked.push(id);
      return waiting.accepted;
    },
    earlierWaiting: async () => waiting.earlier,
  };
  const queue = {
    claim: async ({ kind }: { kind: string }) => [
      {
        kind,
        key: kind === "delivery.inbound" ? "in" : "out",
        payload: {},
        attempts: 1,
      },
    ],
    renew: async () => live,
    finish: async ({ key }: { key: string }) => {
      finished.push(key);
      return true;
    },
    release: async (input: unknown) => {
      released.push(input);
      return true;
    },
  };
  const router = createDeliveryRouter({
    store,
    queue,
    owner: "worker",
    authoriseScope: async () => live,
    scopeFor: async () => null,
    runTurn: async (input) => {
      calls.push(input);
      await turnHook?.(router);
      return { replyText: "Reply" };
    },
    threadBusy: async () => waiting.busy,
    providers: {
      slack: {
        send: async (input) => {
          calls.push(input);
          return { id: "ts", status: "sent" };
        },
      },
    },
  });
  return {
    router,
    store,
    queue,
    inbox,
    outbound,
    offered,
    statuses,
    calls,
    waiting,
    parked,
    released,
    finished,
    revoke: () => {
      live = false;
    },
  };
}
test("verified identity resolves canonical scope and suppresses echoes", async () => {
  const f = fixture();
  expect(
    await f.router.receive({
      source: "sms",
      realm: "T",
      identity: "U",
      address: "D",
      externalId: "e",
      text: "Hi",
      echo: true,
    }),
  ).toEqual({ queued: false });
  expect(f.offered).toHaveLength(0);
  await f.router.receive({
    source: "sms",
    realm: "T",
    identity: "U",
    address: "D",
    externalId: "e",
    text: "Hi",
  });
  expect(f.offered[0]).toMatchObject({
    ...scope,
    source: "sms",
    bindingId: "binding",
  });
});
test("queue invokes selected Bot and original conversation, emits durable async reply", async () => {
  const f = fixture();
  await f.router.sweep("delivery.inbound");
  expect(f.calls[0]).toMatchObject({ ...scope, runId: "in", text: "Hi" });
  expect(f.offered[0]).toMatchObject({
    ...scope,
    bindingId: "binding",
    transport: "slack",
    text: "Reply",
    kind: "reply",
  });
  expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
});
test("a turn knows where its message was written, so its surface can be told", async () => {
  const queued = fixture();
  await queued.router.sweep("delivery.inbound");
  const native = fixture();
  native.inbox.source = "native";
  await native.router.sweep("delivery.inbound");
  const paired = fixture();
  await paired.router.converse({
    transport: "teams",
    realm: "T",
    identity: "U",
    externalId: "m1",
    text: "Hi",
    signal: new AbortController().signal,
  });
  expect(
    [queued, native, paired].map(
      (f) => (f.calls[0] as { source?: unknown }).source,
    ),
  ).toEqual(["slack", "native", "teams"]);
});
test("revoked source ownership and lost lease cannot execute turns or sends", async () => {
  const f = fixture();
  f.revoke();
  await f.router.sweep("delivery.inbound");
  await f.router.sweep("delivery.outbound");
  expect(f.calls).toHaveLength(0);
});
test("uncertain recovered outbound is never silently resent", async () => {
  const f = fixture();
  f.outbound.state = "running";
  f.store.startOutbox = async () => nothing;
  await f.router.sweep("delivery.outbound");
  expect(f.calls).toHaveLength(0);
  expect(f.statuses).toContainEqual({
    state: "unknown",
    error:
      "Previous delivery stopped after sending began; inspect provider history before retrying.",
    providerId: undefined,
  });
});
test("provider refusal persists failure while uncertain network persists unknown", async () => {
  const f = fixture();
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    threadBusy: async () => false,
    runTurn: async () => ({ replyText: "" }),
    providers: {
      slack: {
        send: async () => {
          throw new DeliveryProviderError("Slack", "network_error", true);
        },
      },
    },
  });
  await router.sweep("delivery.outbound");
  expect(f.statuses.at(-1)).toMatchObject({
    state: "unknown",
    error: "Slack delivery failed (network_error).",
  });
});

test("paired chat turn runs inline, is recorded once, and keeps its own approvals and questions", async () => {
  const f = fixture({}, async (router) => {
    await router.notify(scope, {
      id: "a1",
      text: "asks for approval",
      kind: "approval",
      requestId: "a1",
    });
    await router.notify(scope, {
      id: "q1",
      text: "Bot asks: which repo?",
      kind: "question",
      requestId: "q1",
    });
  });
  const result = await f.router.converse({
    transport: "slack",
    realm: "T",
    identity: "U",
    externalId: "m1",
    text: "Hi",
    signal: new AbortController().signal,
  });
  expect(result).toMatchObject({
    kind: "waiting",
    inboxId: "in2",
    replyText: "Reply",
    extras: {
      approvals: ["a1"],
      questions: [{ id: "q1", text: "Bot asks: which repo?" }],
    },
  });
  expect(f.calls[0]).toMatchObject({ ...scope, runId: "in2", text: "Hi" });
  // Neither the approval nor the question became a second, proactive Slack message.
  expect(f.offered.filter((o) => (o as { kind?: string }).kind)).toHaveLength(
    0,
  );
  expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
  // Once the turn ends, notifications go through the outbox again.
  await f.router.notify(scope, { id: "r", text: "Later", kind: "question" });
  expect(f.offered.at(-1)).toMatchObject({
    kind: "question",
    transport: "slack",
  });
  expect(
    await f.router.converse({
      transport: "slack",
      realm: "T",
      identity: "U",
      externalId: "seen",
      text: "Hi",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ kind: "duplicate" });
  expect(
    await f.router.converse({
      transport: "slack",
      realm: "T",
      identity: "STRANGER",
      externalId: "m2",
      text: "Hi",
      signal: new AbortController().signal,
    }),
  ).toEqual({ kind: "unbound" });
  expect(f.calls).toHaveLength(1);
});
test("a suspended governed turn reports its pending approval", async () => {
  const f = fixture();
  const suspended = Object.assign(new Error("waiting"), {
    name: "HeadlessToolSuspension",
    waiting: { kind: "approval", approvalId: "a9", requestId: "a9" },
  });
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    threadBusy: async () => false,
    runTurn: async () => {
      throw suspended;
    },
    providers: {},
  });
  expect(
    await router.converse({
      transport: "slack",
      realm: "T",
      identity: "U",
      externalId: "m3",
      text: "go",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ kind: "waiting", extras: { approvals: ["a9"] } });
  expect(f.statuses.at(-1)).toMatchObject({ state: "accepted" });
});
// Escouade (#69) : la personne au plafond lit la phrase qui le nomme, pas un échec anonyme en anglais.
test("un tour refusé par le budget de jetons dit le plafond à la personne", async () => {
  const phrase = refusPlafond(200_000, 200_004);
  const f = fixture({}, async () => {
    throw new TourRefuseParLeBudget(phrase);
  });
  expect(
    await f.router.converse({
      transport: "slack",
      realm: "T",
      identity: "U",
      externalId: "m4",
      text: "go",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ kind: "failed", message: phrase });
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
});
test("chat sends carry the Bot's identity; SMS after STOP is recorded opted out, not sent", async () => {
  const f = fixture();
  await f.router.sweep("delivery.outbound");
  expect(f.calls[0]).toMatchObject({
    address: "D",
    transport: "slack",
    sender: { agentId: "bot", name: "Research Bot" },
  });
  const sms = fixture({ transport: "sms", optedOutAt: new Date() });
  sms.outbound.transport = "sms";
  await sms.router.sweep("delivery.outbound");
  expect(sms.calls).toHaveLength(0);
  expect(sms.statuses.at(-1)).toMatchObject({ state: "opted_out" });
  expect(
    await sms.router.receive({
      source: "sms",
      realm: "T",
      identity: "U",
      externalId: "x",
      text: "hello",
    }),
  ).toEqual({ queued: false });
  const refused = fixture({ transport: "sms" });
  refused.outbound.transport = "sms";
  const router = createDeliveryRouter({
    store: refused.store,
    queue: refused.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    threadBusy: async () => false,
    runTurn: async () => ({ replyText: "" }),
    audit: async (event) => {
      refused.calls.push({ audit: event });
    },
    providers: {
      sms: {
        send: async () => {
          throw new DeliveryProviderError("Twilio", "21610");
        },
      },
    },
  });
  await router.sweep("delivery.outbound");
  expect(refused.calls).toContainEqual({ optOut: ["T", "U", true] });
  expect(refused.calls).toContainEqual({
    audit: {
      ownerUserId: "owner",
      channelId: "channel",
      id: "binding",
      kind: "sms_opt_out",
      state: "opted_out",
    },
  });
  expect(refused.statuses.at(-1)).toMatchObject({ state: "opted_out" });
});

test("the person's update routing decides which transports carry each kind", async () => {
  const f = fixture();
  const devices = [
    {
      id: "d1",
      ownerUserId: "owner",
      token: "t",
      projectId: "p",
      platform: "ios" as const,
      enabled: true,
      createdAt: new Date(0),
    },
  ];
  f.store.devices = async () => devices;
  const kinds: string[] = [];
  const router = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    threadBusy: async () => false,
    runTurn: async () => ({ replyText: "" }),
    providers: {},
    routeFor: async ({ kind }) => {
      kinds.push(kind);
      return {
        kind: kind === "reply" ? "progress" : "question",
        notify: true,
        allows: (transport) =>
          kind === "reply" ? transport === "push" : transport === "slack",
      };
    },
  });
  await router.notify(scope, { id: "r1", text: "progress", kind: "reply" });
  await router.notify(scope, { id: "q1", text: "question", kind: "question" });
  expect(kinds).toEqual(["reply", "question"]);
  expect(
    f.offered.map((row) => {
      const r = row as { kind: string; transport: string };
      return `${r.kind}:${r.transport}`;
    }),
  ).toEqual(["reply:push", "question:slack"]);
});

// --- Escouade (#430, spec 14 §6) : un message de Slack ou de Teams envoyé pendant un tour attend.
const pendant = (externalId: string, text = "Plutôt le fichier de mars") => ({
  transport: "slack" as const,
  realm: "T",
  identity: "U",
  externalId,
  text,
  signal: new AbortController().signal,
});
const suspension = () =>
  Object.assign(new Error("waiting"), {
    name: "HeadlessToolSuspension",
    waiting: { kind: "approval", approvalId: "a9", requestId: "a9" },
  });

test("#430 : pendant un tour, le message est accusé et attend, sans lancer de tour ni échouer", async () => {
  const f = fixture();
  f.waiting.busy = true;
  expect(await f.router.converse(pendant("m1"))).toEqual({
    kind: "queued",
    binding,
    inboxId: "in2",
    replyHere: true,
  });
  expect(f.parked).toEqual(["in2"]);
  expect(f.calls).toHaveLength(0);
  expect(f.statuses).toHaveLength(0);
});

test("#430 : derrière un message qui attend encore, le suivant attend aussi, la conversation libre", async () => {
  const f = fixture();
  f.waiting.earlier = true;
  expect(await f.router.converse(pendant("m2"))).toMatchObject({
    kind: "queued",
  });
  expect(f.parked).toEqual(["in2"]);
  expect(f.calls).toHaveLength(0);
});

test("#430 : un tour qui prend la conversation juste avant lui le fait attendre, sans échec", async () => {
  const f = fixture({}, async () => {
    throw new ThreadBusyError("canonical");
  });
  expect(await f.router.converse(pendant("m3"))).toMatchObject({
    kind: "queued",
    inboxId: "in2",
  });
  expect(f.parked).toEqual(["in2"]);
  expect(f.statuses).toHaveLength(0);
});

test("#430 : une ligne qui ne peut plus attendre échoue, au lieu d'être annoncée en attente", async () => {
  const f = fixture();
  f.waiting.busy = true;
  f.waiting.accepted = false;
  expect(await f.router.converse(pendant("m4"))).toMatchObject({
    kind: "failed",
  });
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
});

test("#430 : la réponse ne revient ici que si les préférences et le transport le permettent", async () => {
  const f = fixture();
  const replyHere = async (
    providers: Parameters<typeof createDeliveryRouter>[0]["providers"],
    allowed: string[],
    transport: "slack" | "teams" = "slack",
  ) => {
    const router = createDeliveryRouter({
      store: {
        ...f.store,
        findBinding: async () => ({ ...binding, transport }),
      },
      queue: f.queue,
      owner: "w",
      authoriseScope: async () => true,
      scopeFor: async () => null,
      runTurn: async () => ({ replyText: "" }),
      threadBusy: async () => true,
      providers,
      routeFor: async () => ({
        kind: "progress",
        notify: true,
        allows: (to) => allowed.includes(to),
      }),
    });
    return (await router.converse(pendant(`r-${transport}`))) as Extract<
      ConverseResult,
      { kind: "queued" }
    >;
  };
  const slack = { send: async () => ({ id: "x", status: "sent" as const }) };
  expect((await replyHere({ slack }, ["slack"])).replyHere).toBe(true);
  // Ses préférences ne font pas revenir les réponses de ce collègue IA sur Slack.
  expect((await replyHere({ slack }, ["push"])).replyHere).toBe(false);
  // Le déploiement n'a pas de transport pour Slack.
  expect((await replyHere({}, ["slack"])).replyHere).toBe(false);
  // Teams passe par la même préférence que Slack.
  expect(
    (await replyHere({ teams: slack }, ["slack"], "teams")).replyHere,
  ).toBe(true);
});

test("#430 : un tour en direct garde ses validations quand un message arrive pendant lui", async () => {
  const f = fixture();
  let second: ConverseResult | undefined;
  let turns = 0;
  const router: ReturnType<typeof createDeliveryRouter> = createDeliveryRouter({
    store: f.store,
    queue: f.queue,
    owner: "w",
    authoriseScope: async () => true,
    scopeFor: async () => null,
    threadBusy: async () => false,
    runTurn: async () => {
      turns += 1;
      // Le second message passe la vérification, puis bute sur le verrou du premier.
      if (turns > 1) throw new ThreadBusyError("canonical");
      second = await router.converse(pendant("m-second"));
      await router.notify(scope, {
        id: "a1",
        text: "asks for approval",
        kind: "approval",
        requestId: "a1",
      });
      return { replyText: "Reply" };
    },
    providers: {},
  });
  const first = await router.converse(pendant("m-first"));
  expect(second).toMatchObject({ kind: "queued" });
  expect(first).toMatchObject({
    kind: "waiting",
    extras: { approvals: ["a1"] },
  });
  // La validation du premier n'est pas partie en second message.
  expect(f.offered.filter((o) => (o as { kind?: string }).kind)).toHaveLength(
    0,
  );
});

test("#430 : tant que la conversation travaille, il attend sans compter d'essai, puis part et sa réponse suit", async () => {
  const f = fixture();
  f.waiting.busy = true;
  await f.router.sweep("delivery.inbound");
  expect(f.calls).toHaveLength(0);
  expect(f.statuses).toHaveLength(0);
  expect(f.finished).toEqual([]);
  expect(f.released).toEqual([
    {
      kind: "delivery.inbound",
      key: "in",
      owner: "worker",
      delayMs: WAIT_FOR_TURN_MS,
      uncounted: true,
      reason: "Waiting for the conversation's current turn to finish.",
    },
  ]);
  // Le tour qui le retenait a fini.
  f.waiting.busy = false;
  await f.router.sweep("delivery.inbound");
  expect(f.calls).toEqual([
    expect.objectContaining({
      ...scope,
      runId: "in",
      text: "Hi",
      source: "slack",
    }),
  ]);
  expect(f.offered).toEqual([
    expect.objectContaining({
      ...scope,
      bindingId: "binding",
      transport: "slack",
      text: "Reply",
      kind: "reply",
    }),
  ]);
  expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
  expect(f.finished).toEqual(["in"]);
  expect(f.released).toHaveLength(1);
});

test.each(["sms", "native"] as const)(
  "#430 : un message reçu par %s pendant un tour attend aussi, puis part dans son tour",
  async (source) => {
    const f = fixture(source === "sms" ? { transport: "sms" } : {});
    f.inbox.source = source;
    f.waiting.busy = true;
    await f.router.sweep("delivery.inbound");
    expect(f.calls).toHaveLength(0);
    expect(f.statuses).toHaveLength(0);
    expect(f.released).toEqual([
      expect.objectContaining({ delayMs: WAIT_FOR_TURN_MS, uncounted: true }),
    ]);
    f.waiting.busy = false;
    await f.router.sweep("delivery.inbound");
    expect(f.calls).toEqual([
      expect.objectContaining({ runId: "in", text: "Hi", source }),
    ]);
    expect(f.statuses.at(-1)).toMatchObject({ state: "sent" });
    expect(f.finished).toEqual(["in"]);
  },
);

test("#430 : derrière un message arrivé avant lui, il attend aussi", async () => {
  const f = fixture();
  f.waiting.earlier = true;
  await f.router.sweep("delivery.inbound");
  expect(f.calls).toHaveLength(0);
  expect(f.released).toEqual([expect.objectContaining({ uncounted: true })]);
});

test("#430 : refusé par le verrou au moment de partir, il revient en attente, sans compter d'essai", async () => {
  const f = fixture({}, async () => {
    throw new ThreadBusyError("canonical");
  });
  await f.router.sweep("delivery.inbound");
  // Strict : aucun message d'erreur n'est écrit sur la ligne qui attend de nouveau.
  expect(f.statuses).toStrictEqual([
    { state: "running", error: undefined },
    { state: "queued", error: undefined },
  ]);
  expect(f.released).toEqual([
    expect.objectContaining({ delayMs: WAIT_FOR_TURN_MS, uncounted: true }),
  ]);
  expect(f.offered).toHaveLength(0);
});

test("#430 : son tour échoue, et la personne lit sur Slack que son message n'a pas eu de réponse", async () => {
  const f = fixture({}, async () => {
    throw new Error("model down");
  });
  await expect(f.router.sweep("delivery.inbound")).rejects.toThrow(
    "model down",
  );
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
  expect(f.offered).toEqual([
    expect.objectContaining({
      transport: "slack",
      kind: "reply",
      text: "Research Bot n'a pas pu répondre au message que vous lui aviez écrit pendant qu'il travaillait. Ouvrez la conversation dans Escouade avant de le renvoyer.",
    }),
  ]);
  // Un échec, pas une attente : l'essai compte.
  expect(f.released).toEqual([
    expect.not.objectContaining({ uncounted: true }),
  ]);
});

test("#430 : sur Teams aussi, la personne lit que son message n'a pas eu de réponse", async () => {
  const f = fixture({ transport: "teams" }, async () => {
    throw new Error("model down");
  });
  f.inbox.source = "teams";
  await expect(f.router.sweep("delivery.inbound")).rejects.toThrow(
    "model down",
  );
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
  expect(f.offered).toEqual([
    expect.objectContaining({
      transport: "teams",
      kind: "reply",
      text: "Research Bot n'a pas pu répondre au message que vous lui aviez écrit pendant qu'il travaillait. Ouvrez la conversation dans Escouade avant de le renvoyer.",
    }),
  ]);
});

test("#430 : son tour est refusé par le budget, et la personne lit la phrase du plafond", async () => {
  const phrase = refusPlafond(200_000, 200_004);
  const f = fixture({}, async () => {
    throw new TourRefuseParLeBudget(phrase);
  });
  await expect(f.router.sweep("delivery.inbound")).rejects.toThrow();
  expect(f.offered).toEqual([expect.objectContaining({ text: phrase })]);
});

test("#430 : l'avis qui ne part pas ne cache pas l'échec du tour", async () => {
  const f = fixture({}, async () => {
    throw new Error("model down");
  });
  f.store.offerOutbox = async () => {
    throw new Error("outbox down");
  };
  await expect(f.router.sweep("delivery.inbound")).rejects.toThrow(
    "model down",
  );
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
});

test("#430 : un SMS dont le tour échoue ne reçoit rien, comme avant", async () => {
  const f = fixture({ transport: "sms" }, async () => {
    throw new Error("model down");
  });
  f.inbox.source = "sms";
  await expect(f.router.sweep("delivery.inbound")).rejects.toThrow();
  expect(f.statuses.at(-1)).toMatchObject({ state: "failed" });
  expect(f.offered).toHaveLength(0);
});

test("#430 : son tour s'arrête sur une validation, ce n'est pas un échec, et rien ne repart", async () => {
  const f = fixture({}, async () => {
    throw suspension();
  });
  await f.router.sweep("delivery.inbound");
  expect(f.statuses.at(-1)).toEqual({
    state: "accepted",
    error: "Waiting for a person's decision.",
  });
  expect(f.offered).toHaveLength(0);
  expect(f.finished).toEqual(["in"]);
  // Repris ensuite (un bail perdu, un redémarrage), il ne relance pas de tour.
  f.inbox.state = "accepted";
  await f.router.sweep("delivery.inbound");
  expect(f.calls).toHaveLength(1);
});
