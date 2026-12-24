import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray } from "drizzle-orm";
import {
  createApprovalService,
  HANDLED_BY_PERSON,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type {
  ApprovalAction,
  ApprovalCandidate,
  RuleBehaviour,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import {
  approvalTeamRules,
  approvalTeamSettings,
  auditEvents,
} from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Rules, team settings, hand-offs and the audit trail, against real tables. Needs a database with
 * the TS schema applied (the coordinator's generated migration, or `drizzle-kit push` on a scratch
 * database). The team settings row is deployment-wide, so this file restores it afterwards.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `policy-${randomUUID()}`;
const owner = `${prefix}-owner`;
const admin = `${prefix}-admin`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const teamRuleIds: string[] = [];
let priorTeam: typeof approvalTeamSettings.$inferSelect | undefined;

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: admin, email: `${admin}@example.test` },
  ]);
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
  await database.delete(workItems).where(
    and(
      eq(workItems.kind, "approval.resume"),
      inArray(
        workItems.key,
        (await store.list(owner)).map((request) => request.id),
      ),
    ),
  );
  // Audit rows are append-only by design and stay; they name only this run's throwaway ids.
  await database.delete(users).where(inArray(users.id, [owner, admin]));
  await database.$client.close();
});

function candidate(over: Partial<ApprovalCandidate> = {}): ApprovalCandidate {
  const toolCallId = randomUUID();
  return {
    actorId: owner,
    botId: `${prefix}-bot`,
    // An ordinary change: sending, deleting, sharing and publishing ask whatever the rules say.
    toolRef: "mcp/gmail/create_label",
    effect: "write",
    scope: "gmail",
    args: { name: "Receipts" },
    continuation: {
      runId: randomUUID(),
      // Its own conversation, so earlier answers in this file do not apply to it.
      threadId: `${prefix}-thread-${toolCallId}`,
      toolCallId,
      toolName: "mcp/gmail/create_label",
      args: { name: "Receipts" },
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
      initiator: { kind: "routine", id: `${prefix}-routine` },
    },
    ...over,
  };
}

const suspends = (promise: Promise<unknown>) =>
  promise.then(
    () => false,
    (error: unknown) => error instanceof HeadlessToolSuspension,
  );

test("personal and team rules layer, the strictest wins, and switching custom rules off keeps team rules", async () => {
  await service.createRule(owner, {
    botId: "*",
    toolRef: "mcp/gmail/*",
    effect: "*",
    scope: "*",
    behaviour: "allow",
  });
  await expect(service.gate(candidate())).resolves.toBeUndefined();

  const locked = await service.createTeamRule(admin, {
    botId: "*",
    toolRef: "mcp/gmail/create_*",
    effect: "write",
    scope: "*",
    behaviour: "ask",
  });
  teamRuleIds.push(locked.id);
  expect(await suspends(service.gate(candidate()))).toBeTrue();

  await service.setTeamSettings(admin, { customRulesEnabled: false });
  await expect(
    service.createRule(owner, {
      botId: "*",
      toolRef: "*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    }),
  ).rejects.toThrow("switched custom rules off");
  await service.revokeTeamRule(admin, locked.id);
  // Personal allow no longer applies; with no preference that is the default (allow).
  await expect(service.gate(candidate())).resolves.toBeUndefined();
  await service.setTeamSettings(admin, { customRulesEnabled: true });

  const inbox = await service.inbox(owner);
  expect(inbox.rules.map((rule) => rule.behaviour)).toContain("allow");
  expect(inbox.team).toMatchObject({ customRulesEnabled: true });
});

test("a safety hand-off is stored, cannot be allowed, and is marked done by the person", async () => {
  // A password typed on a website: the one thing always handed to the person.
  const paying = candidate({
    toolRef: "computer_type",
    args: { field: "New password", text: "x" },
  });
  expect(await suspends(service.gate(paying))).toBeTrue();
  const [request] = (await store.list(owner)).filter(
    (row) => row.action.toolCallId === paying.continuation?.toolCallId,
  );
  expect(request?.action.policy).toMatchObject({
    behaviour: "hand_off",
    source: "safety",
  });
  await expect(
    service.decide(owner, request?.id as string, "allow_always"),
  ).rejects.toThrow("handed to you");
  const decided = await service.decide(owner, request?.id as string, "handled");
  expect(decided.decision).toBe("handled");
  await expect(service.gate(paying)).resolves.toMatchObject({
    replay: HANDLED_BY_PERSON,
  });
});

test("la vigilance exige un accord ponctuel à chaque fois et conserve la règle (#810)", async () => {
  const cible = { toolRef: "mcp/drive/rename_file", scope: "drive" };
  const règle = await service.createRule(owner, {
    ...cible,
    botId: "*",
    effect: "write",
    behaviour: "allow",
  });
  await service.setPreferences(owner, { enabled: true });
  try {
    for (const choix of ["allow_once", "deny"] as const) {
      const action = candidate(cible);
      expect(await suspends(service.gate(action))).toBeTrue();
      const request = (await store.list(owner)).find(
        (row) => row.action.toolCallId === action.continuation?.toolCallId,
      );
      if (!request) throw new Error("La validation manque.");
      expect(request.action.policy).toMatchObject({
        behaviour: "ask",
        reasonId: "review_changes",
        closed: true,
      });
      for (const durée of ["allow_always", "allow_conversation"] as const)
        await expect(
          service.decide(owner, request.id, durée),
        ).rejects.toThrow();
      expect((await service.decide(owner, request.id, choix)).decision).toBe(
        choix,
      );
    }
  } finally {
    await service.setPreferences(owner, { enabled: false });
  }
  expect(
    (await store.rules(owner)).filter((row) => row.toolRef === cible.toolRef),
  ).toEqual([règle]);
  await expect(service.gate(candidate(cible))).resolves.toBeUndefined();
});

const outilDepot = "microsoft-365/save_file_to_computer";
const idsSource = { driveId: "lecteur-test", itemId: "fichier-test" };

async function depotAvecRegles(
  connecteur?: RuleBehaviour,
  poste?: RuleBehaviour,
) {
  const contexte = candidate().continuation;
  if (!contexte) throw new Error("Conversation de test absente.");
  const depot = candidate({
    botId: `${prefix}-${randomUUID()}`,
    toolRef: outilDepot,
    scope: "microsoft-365",
    effect: "write",
    args: idsSource,
    writesToComputer: true,
    continuation: { ...contexte, toolName: outilDepot, args: idsSource },
  });
  const regle = (toolRef: string, scope: string, behaviour: RuleBehaviour) => ({
    botId: depot.botId,
    toolRef,
    scope,
    behaviour,
    effect: "write",
  });
  if (connecteur)
    await service.createRule(
      owner,
      regle(outilDepot, "microsoft-365", connecteur),
    );
  if (poste)
    await service.createRule(
      owner,
      regle("computer_write_file", "workspace", poste),
    );
  const carte = async () =>
    (await service.inbox(owner)).requests.filter(
      (request) => request.action.botId === depot.botId,
    );
  return { depot, carte };
}

test.each([
  ["allow", "allow", "allow"],
  ["ask", "allow", "ask"],
  ["allow", "ask", "ask"],
  ["ask", "hand_off", "hand_off"],
  ["hand_off", "ask", "hand_off"],
] as const)(
  "dépôt avec les règles %s du connecteur et %s du poste",
  async (connecteur, poste, attendu) => {
    const { depot, carte } = await depotAvecRegles(connecteur, poste);
    if (attendu === "allow") {
      await expect(service.gate(depot)).resolves.toBeUndefined();
      expect(await carte()).toBeEmpty();
      return;
    }
    expect(await suspends(service.gate(depot))).toBe(true);
    const cartes = await carte();
    expect(cartes).toHaveLength(1);
    const demande = cartes[0];
    if (!demande) throw new Error("La validation manque.");
    expect(demande.action.toolRef).toBe(outilDepot);
    expect(demande.action.args).toEqual(idsSource);
    expect(demande.action.policy?.behaviour).toBe(attendu);
    if (attendu === "hand_off")
      await expect(
        service.decide(owner, demande.id, "allow_once"),
      ).rejects.toThrow();
    if (poste !== "allow") {
      await expect(
        service.decide(owner, demande.id, "allow_always"),
      ).rejects.toThrow();
      await expect(
        service.decide(owner, demande.id, "allow_conversation"),
      ).rejects.toThrow();
    }
    await service.decide(owner, demande.id, "deny");
    const suite = depot.continuation;
    if (!suite) throw new Error("Conversation de test absente.");
    await expect(
      service.gate({
        ...depot,
        continuation: { ...suite, toolCallId: randomUUID() },
      }),
    ).rejects.toThrow("declined");
    expect(await carte()).toHaveLength(1);
  },
);

test("une autorisation du connecteur laisse la carte fermée exigée par le poste en attente", async () => {
  const { depot, carte } = await depotAvecRegles("ask", "ask");
  expect(await suspends(service.gate(depot))).toBe(true);
  const [demande] = await carte();
  if (!demande) throw new Error("La validation manque.");
  expect(demande.action.policy?.closed).toBe(true);
  await service.createRule(owner, {
    botId: depot.botId,
    toolRef: outilDepot,
    effect: "write",
    scope: "microsoft-365",
    behaviour: "allow",
  });
  expect((await store.get(owner, demande.id)).status).toBe("pending");
});

test("désactiver le réglage général retire ses cartes et conserve les dépôts qui demandent par une règle", async () => {
  await service.setPreferences(owner, { enabled: true });
  try {
    const general = await depotAvecRegles();
    const autre = candidate({
      toolRef: "mcp/drive/nommer_un_dossier",
      scope: "drive",
    });
    const connecteur = await depotAvecRegles("ask");
    const poste = await depotAvecRegles(undefined, "ask");
    for (const action of [general.depot, autre, connecteur.depot, poste.depot])
      expect(await suspends(service.gate(action))).toBe(true);
    const [seulReglage] = await general.carte();
    const decision = seulReglage?.action.policy;
    if (!decision) throw new Error("La décision de validation manque.");
    expect(decision.source).toBe("default");
    expect(decision.closed).toBeTrue();
    await service.setPreferences(owner, { enabled: false });
    expect((await general.carte())[0]?.status).toBe("denied");
    const demandes = await store.list(owner);
    expect(
      demandes.find(
        (demande) =>
          demande.action.toolCallId === autre.continuation?.toolCallId,
      )?.status,
    ).toBe("denied");
    expect((await connecteur.carte())[0]?.status).toBe("pending");
    expect((await poste.carte())[0]?.status).toBe("pending");
  } finally {
    await service.setPreferences(owner, { enabled: false });
  }
});

test("l'accord demandé par le poste reprend le fichier du connecteur une seule fois", async () => {
  const { depot, carte } = await depotAvecRegles("allow", "ask");
  expect(await suspends(service.gate(depot))).toBe(true);
  const [demande] = await carte();
  if (!demande) throw new Error("La validation manque.");
  expect(demande.action.policy?.closed).toBe(true);
  await service.decide(owner, demande.id, "allow_once");
  const depots: unknown[] = [];
  const execute = async (action: ApprovalAction) => {
    expect(action.toolRef).toBe(outilDepot);
    await service.gate(depot);
    depots.push(action.args);
    return { path: "import-exemple.csv", size: 2, sha256: "a".repeat(64) };
  };
  const suite = {
    execute,
    validate: (action: ApprovalAction) =>
      service.validateReentry(action, () => execute(action)),
    continue: async () => {},
  };
  await service.resume(owner, demande.id, suite);
  await service.resume(owner, demande.id, suite);
  expect(depots).toEqual([idsSource]);
  expect(await carte()).toHaveLength(1);
  expect((await store.get(owner, demande.id)).status).toBe("completed");
});

test("every non-trivial verdict is on the audit trail with its initiator", async () => {
  const rows = await database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, owner),
        eq(auditEvents.eventType, "approval.evaluated"),
      ),
    );
  expect(rows.length).toBeGreaterThanOrEqual(4);
  expect(rows).toContainEqual(
    expect.objectContaining({
      initiatorKind: "routine",
      initiatorId: `${prefix}-routine`,
      payload: expect.objectContaining({
        outcome: expect.objectContaining({ source: "safety" }),
      }),
    }),
  );
  const changes = await database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.actorUserId, admin));
  expect(changes.map((row) => row.eventType)).toEqual(
    expect.arrayContaining([
      "approval.rule_changed",
      "approval.settings_changed",
    ]),
  );
});

test("host commands: the member's setting under the team cap, stricter wins", async () => {
  await service.setPreferences(owner, { hostCommands: "allow" });
  await service.setTeamSettings(admin, { hostCommandsCap: "ask" });
  expect(await service.hostCommandPolicy(owner)).toBe("ask");
  await service.setPreferences(owner, { hostCommands: "never" });
  expect(await service.hostCommandPolicy(owner)).toBe("never");
  await service.setTeamSettings(admin, { hostCommandsCap: "allow" });
  await service.setPreferences(owner, { hostCommands: "allow" });
  expect(await service.hostCommandPolicy(owner)).toBe("allow");
});

test("a saved rule is changed in place, only by its owner, and the change is on the trail", async () => {
  const rule = await service.createRule(owner, {
    botId: "*",
    toolRef: "mcp/calendar/*",
    effect: "*",
    scope: "*",
    behaviour: "allow",
  });
  await expect(
    service.updateRule(admin, rule.id, { behaviour: "hand_off" }),
  ).rejects.toThrow("could not be found");
  const changed = await service.updateRule(owner, rule.id, {
    behaviour: "ask",
  });
  expect(changed).toMatchObject({ id: rule.id, behaviour: "ask" });
  expect(
    await suspends(
      service.gate(candidate({ toolRef: "mcp/calendar/create_event" })),
    ),
  ).toBeTrue();
  const locked = await service.createTeamRule(admin, {
    botId: "*",
    toolRef: "mcp/crm/*",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  teamRuleIds.push(locked.id);
  await expect(
    service.updateTeamRule(admin, locked.id, { behaviour: "hand_off" }),
  ).resolves.toMatchObject({ behaviour: "hand_off" });
  const rows = await database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.eventType, "approval.rule_changed"));
  expect(
    rows.filter(
      (row) =>
        (row.targetId === rule.id || row.targetId === locked.id) &&
        (row.payload as { change?: string }).change === "updated",
    ),
  ).toHaveLength(2);
});

test("declining one connector call does not decline a different call to the same tool", async () => {
  await store.setEnabled(owner, true);
  const thread = `${prefix}-thread-equivalence`;
  const email = (to: string) => {
    const base = candidate();
    return candidate({
      // A tool no other test here has a rule for.
      toolRef: "mcp/mailer/send_email",
      scope: "mailer",
      args: { to, body: "hello" },
      // The connector target, as `plugins/store.ts` builds it: it names the tool, not the call.
      target: {
        serverId: "mailer",
        toolName: "send_email",
        url: "https://mailer.example",
        effect: "write",
      },
      continuation: {
        ...(base.continuation as NonNullable<
          ApprovalCandidate["continuation"]
        >),
        threadId: thread,
        args: { to, body: "hello" },
      },
    });
  };
  const first = email("a@example.test");
  expect(await suspends(service.gate(first))).toBeTrue();
  const [request] = (await store.list(owner)).filter(
    (row) => row.action.toolCallId === first.continuation?.toolCallId,
  );
  await service.decide(owner, request?.id as string, "deny");
  // The same call again, in the same conversation, is still declined.
  await expect(service.gate(email("a@example.test"))).rejects.toThrow(
    "declined",
  );
  // A different recipient is a different action: it is asked about, not refused as declined.
  expect(await suspends(service.gate(email("b@example.test")))).toBeTrue();
  await store.setEnabled(owner, false);
});

test("une action refusée, redemandée après un nouveau message, a une carte qui dit ce refus (#2207)", async () => {
  await store.setEnabled(owner, true);
  const thread = `${prefix}-thread-deja-refusee`;
  /** Le dépôt de ce fichier, demandé après `paroles` messages de la personne. */
  const depot = async (filename: string, paroles: number) => {
    const base = candidate();
    const demande = candidate({
      toolRef: "mcp/archives/upload_file",
      scope: "archives",
      args: { filename },
      target: { serverId: "archives", toolName: "upload_file" },
      continuation: {
        ...(base.continuation as NonNullable<
          ApprovalCandidate["continuation"]
        >),
        threadId: thread,
        args: { filename },
        messages: Array.from({ length: paroles }, (_, index) => ({
          id: `m-${index}`,
          role: "user" as const,
          content: "Continuez.",
        })),
      },
    });
    expect(await suspends(service.gate(demande))).toBeTrue();
    const carte = (await service.inbox(owner)).requests.find(
      (row) => row.action.toolCallId === demande.continuation?.toolCallId,
    );
    if (!carte) throw new Error("Carte attendue.");
    return carte;
  };
  const premiere = await depot("copie-07.md", 1);
  expect(premiere.action.policy).not.toHaveProperty("dejaRefusee");
  await service.decide(owner, premiere.id, "deny");
  expect((await depot("copie-07.md", 2)).action.policy).toMatchObject({
    dejaRefusee: true,
  });
  expect((await depot("copie-08.md", 2)).action.policy).not.toHaveProperty(
    "dejaRefusee",
  );
  await store.setEnabled(owner, false);
});
