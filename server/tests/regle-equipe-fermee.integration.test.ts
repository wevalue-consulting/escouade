// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { APPROVED_IN_PROGRESS } from "@openbot/shared/approval-outcomes";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray } from "drizzle-orm";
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
  approvalRules,
  approvalTeamRules,
} from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { setEdition } from "../src/edition";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#132, spec 03 §4) : une règle d'équipe qui demande ouvre une carte fermée, par la vraie
 * porte, le vrai magasin et la vraie base. La carte n'offre que « Autoriser une fois » et
 * « Refuser », et le serveur refuse « Pour cette conversation » et « Toujours ici » sur cette carte,
 * sans rien enregistrer, comme sur les autres cartes fermées.
 *
 * Escouade (#158) : de même pour une règle d'équipe « Agir si c'est déjà autorisé », quand la
 * personne n'a pas demandé l'action ; demandée, l'action passe sans carte.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `regle-equipe-${randomUUID()}`;
const owner = `${prefix}-agent`;
const admin = `${prefix}-administrateur`;
// Le collègue IA de ce fichier seulement : la règle d'équipe ne touche aucun autre test.
const bot = `${prefix}-collegue`;
const teamRuleIds: string[] = [];
const store = createApprovalStore(database);
const service = createApprovalService(store);

/** Une modification ordinaire dans Grist : ni envoi, ni suppression, ni partage, ni paiement. */
const action: Omit<ApprovalCandidate, "actorId"> = {
  botId: bot,
  toolRef: "composio-grist/GRIST_CREATE_LABEL",
  effect: "write",
  scope: "composio-grist",
  args: { name: "Subventions" },
  target: {
    serverId: "composio-grist",
    toolName: "GRIST_CREATE_LABEL",
    url: "composio://composio-grist",
    effect: "write",
  },
};

/**
 * La porte dans `threadId` : undefined si l'action passe, la demande si elle attend la personne.
 * `via` : un service qui a un relecteur ; `botId` : un autre collègue IA de ce fichier.
 */
async function gate(
  threadId: string,
  { via = service, botId = bot }: { via?: typeof service; botId?: string } = {},
) {
  const toolCallId = randomUUID();
  const outcome = await withApprovalContext(
    {
      runId: randomUUID(),
      threadId,
      toolCallId,
      toolName: action.toolRef,
      args: action.args as Record<string, unknown>,
      messages: [{ id: "u1", role: "user", content: "Range le classeur." }],
      state: {},
      context: [],
      forwardedProps: {},
    },
    () => via.gate({ ...action, botId, actorId: owner }),
  ).then(
    () => undefined,
    (error: unknown) => {
      if (!(error instanceof HeadlessToolSuspension)) throw error;
      return error;
    },
  );
  if (!outcome) return undefined;
  const [request] = (await store.list(owner)).filter(
    (row) => row.action.toolCallId === toolCallId,
  );
  if (!request) throw new Error("The gate suspended without a request.");
  return request;
}

beforeAll(async () => {
  setEdition("team");
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: admin, email: `${admin}@example.test` },
  ]);
});

afterAll(async () => {
  if (teamRuleIds.length)
    await database
      .delete(approvalTeamRules)
      .where(inArray(approvalTeamRules.id, teamRuleIds));
  const asked = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  if (asked.length)
    await database.delete(workItems).where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(
          workItems.key,
          asked.map((request) => request.id),
        ),
      ),
    );
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner, admin]));
  await database.$client.close();
});

test("une règle d'équipe qui demande ouvre une carte fermée, et le serveur n'en accepte que deux réponses", async () => {
  const here = `${prefix}-fil-${randomUUID()}`;
  // Avant la règle, l'action passe sans carte : Vigilance renforcée est désactivée.
  expect(await gate(here)).toBeUndefined();
  const rule = await service.createTeamRule(admin, {
    botId: bot,
    toolRef: "composio-grist/*",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  teamRuleIds.push(rule.id);

  const card = await gate(here);
  expect(card?.status).toBe("pending");
  expect(card?.action.policy).toMatchObject({
    behaviour: "ask",
    source: "team_rule",
    ruleId: rule.id,
    closed: true,
  });
  expect(offersStandingRule(card?.action ?? {})).toBe(false);
  // Ce que lit le navigateur pour dessiner la carte : la même fermeture.
  const shown = (await service.inbox(owner)).requests.find(
    (request) => request.id === card?.id,
  );
  expect(shown?.action.policy).toMatchObject({ closed: true });
  expect(offersStandingRule(shown?.action ?? {})).toBe(false);

  await expect(
    service.decide(owner, card?.id ?? "", "allow_conversation"),
  ).rejects.toThrow("ask every time");
  await expect(
    service.decide(owner, card?.id ?? "", "allow_always"),
  ).rejects.toThrow("ask every time");
  // Rien d'enregistré par les deux refus, et la demande attend toujours.
  expect(
    await database
      .select()
      .from(approvalConversationGrants)
      .where(eq(approvalConversationGrants.ownerUserId, owner)),
  ).toEqual([]);
  expect(
    await database
      .select()
      .from(approvalRules)
      .where(eq(approvalRules.ownerUserId, owner)),
  ).toEqual([]);
  expect((await store.get(owner, card?.id ?? "")).status).toBe("pending");
  expect(
    (await service.decide(owner, card?.id ?? "", "allow_once")).status,
  ).toBe("approved");

  /*
   * Escouade (#1845) : tant que l'action autorisée n'est pas faite, la redemander n'ouvre pas de
   * seconde carte. Ce test en attendait une : deux accords pour une même action, faite deux fois.
   */
  await expect(gate(here)).rejects.toThrow(APPROVED_IN_PROGRESS);
  await service.resume(owner, card?.id ?? "", {
    validate: async (reprise) => reprise,
    execute: async () => ({ content: "Étiquette créée." }),
    continue: async () => {},
  });
  expect((await store.get(owner, card?.id ?? "")).status).toBe("completed");

  // Une fois faite, la suivante redemande, fermée aussi ; « Refuser » reste possible.
  const next = await gate(here);
  expect(next?.action.policy).toMatchObject({ closed: true });
  expect((await service.decide(owner, next?.id ?? "", "deny")).status).toBe(
    "denied",
  );

  // Règle retirée : l'action passe à nouveau, sans carte, dans une autre conversation (dans celle-ci,
  // le refus qui précède vaut pour la suite).
  await service.revokeTeamRule(admin, rule.id);
  expect(await gate(`${prefix}-fil-${randomUUID()}`)).toBeUndefined();
});

test("une règle d'équipe « Agir si c'est déjà autorisé » ferme sa carte quand la personne n'a pas demandé l'action (#158)", async () => {
  // Un autre collègue IA : la règle de ce test ne touche pas celle du précédent.
  const other = `${bot}-158`;
  const here = `${prefix}-fil-${randomUUID()}`;
  expect(await gate(here, { botId: other })).toBeUndefined();
  const rule = await service.createTeamRule(admin, {
    botId: other,
    toolRef: "composio-grist/*",
    effect: "*",
    scope: "*",
    behaviour: "pre_approved",
  });
  teamRuleIds.push(rule.id);

  // Sans relecteur, la demande de la personne ne peut pas être établie : la carte est fermée.
  const card = await gate(here, { botId: other });
  expect(card?.status).toBe("pending");
  expect(card?.action.policy).toMatchObject({
    behaviour: "ask",
    source: "team_rule",
    ruleId: rule.id,
    closed: true,
  });
  const shown = (await service.inbox(owner)).requests.find(
    (request) => request.id === card?.id,
  );
  expect(shown?.action.policy).toMatchObject({ closed: true });
  expect(offersStandingRule(shown?.action ?? {})).toBe(false);

  await expect(
    service.decide(owner, card?.id ?? "", "allow_conversation"),
  ).rejects.toThrow("ask every time");
  await expect(
    service.decide(owner, card?.id ?? "", "allow_always"),
  ).rejects.toThrow("ask every time");
  expect(
    await database
      .select()
      .from(approvalConversationGrants)
      .where(eq(approvalConversationGrants.ownerUserId, owner)),
  ).toEqual([]);
  expect(
    await database
      .select()
      .from(approvalRules)
      .where(eq(approvalRules.ownerUserId, owner)),
  ).toEqual([]);
  expect(
    (await service.decide(owner, card?.id ?? "", "allow_once")).status,
  ).toBe("approved");

  // Avec un relecteur : une demande qui ne parle pas de l'action garde la carte fermée, et celle qui
  // la demande la laisse passer sans carte.
  let asked = false;
  const reviewing = createApprovalService(store, undefined, undefined, {
    review: async () =>
      JSON.stringify({
        verdict: "proceed",
        preApproved: asked,
        reason: asked ? "La personne l'a demandé." : "Rien de tel demandé.",
      }),
  });
  const again = await gate(`${prefix}-fil-${randomUUID()}`, {
    via: reviewing,
    botId: other,
  });
  expect(again?.action.policy).toMatchObject({
    source: "team_rule",
    closed: true,
  });
  expect((await reviewing.decide(owner, again?.id ?? "", "deny")).status).toBe(
    "denied",
  );
  asked = true;
  expect(
    await gate(`${prefix}-fil-${randomUUID()}`, {
      via: reviewing,
      botId: other,
    }),
  ).toBeUndefined();

  await service.revokeTeamRule(admin, rule.id);
});

test("une règle personnelle qui demande, ou les règles personnelles désactivées, ferment la carte (#169)", async () => {
  // Un autre collègue IA : rien de ce test ne touche les précédents.
  const other = `${bot}-169`;
  const own = await service.createRule(owner, {
    botId: other,
    toolRef: "composio-grist/*",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  try {
    const card = await gate(`${prefix}-fil-${randomUUID()}`, { botId: other });
    expect(card?.action.policy).toMatchObject({
      behaviour: "ask",
      source: "personal_rule",
      ruleId: own.id,
      closed: true,
    });
    await expect(
      service.decide(owner, card?.id ?? "", "allow_conversation"),
    ).rejects.toThrow("ask every time");
    await expect(
      service.decide(owner, card?.id ?? "", "allow_always"),
    ).rejects.toThrow("ask every time");
    expect(
      await database
        .select()
        .from(approvalConversationGrants)
        .where(eq(approvalConversationGrants.ownerUserId, owner)),
    ).toEqual([]);
    expect(
      (
        await database
          .select({ id: approvalRules.id })
          .from(approvalRules)
          .where(eq(approvalRules.ownerUserId, owner))
      ).map((row) => row.id),
    ).toEqual([own.id]);
    expect(
      (await service.decide(owner, card?.id ?? "", "allow_once")).status,
    ).toBe("approved");
  } finally {
    await database.delete(approvalRules).where(eq(approvalRules.id, own.id));
  }

  // Règles personnelles désactivées, Vigilance renforcée activée : la carte d'une modification
  // ordinaire est fermée, et le serveur refuse les deux réponses durables.
  await service.setPreferences(owner, { enabled: true });
  await service.setTeamSettings(admin, { customRulesEnabled: false });
  try {
    const card = await gate(`${prefix}-fil-${randomUUID()}`, { botId: other });
    expect(card?.action.policy).toMatchObject({
      behaviour: "ask",
      closed: true,
    });
    await expect(
      service.decide(owner, card?.id ?? "", "allow_conversation"),
    ).rejects.toThrow("ask every time");
    await expect(
      service.decide(owner, card?.id ?? "", "allow_always"),
    ).rejects.toThrow("ask every time");
    expect(
      await database
        .select()
        .from(approvalRules)
        .where(eq(approvalRules.ownerUserId, owner)),
    ).toEqual([]);
    expect(
      await database
        .select()
        .from(approvalConversationGrants)
        .where(eq(approvalConversationGrants.ownerUserId, owner)),
    ).toEqual([]);
    expect((await service.decide(owner, card?.id ?? "", "deny")).status).toBe(
      "denied",
    );
  } finally {
    await service.setTeamSettings(admin, { customRulesEnabled: true });
    await service.setPreferences(owner, { enabled: false });
  }
});
