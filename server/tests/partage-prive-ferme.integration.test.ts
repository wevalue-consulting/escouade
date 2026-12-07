// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { and, eq, inArray } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createDatabase } from "../src/db/client";
import {
  approvalConversationGrants,
  approvalRequests,
  approvalRules,
  approvalTeamRules,
} from "../src/db/schema/approvals";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { setEdition } from "../src/edition";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_EFFECT,
  PRIVATE_SHARE_SEND_AGAIN,
  PRIVATE_SHARE_TOOL_REF,
  type PrivateShareInput,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#174) : la carte d'un partage privé est fermée, par le vrai contrôle, le vrai magasin et
 * la vraie base, branchés comme dans `index.ts` (`approvals: approvalService.store`). Le navigateur
 * la reçoit fermée, le serveur refuse « Pour cette conversation » et « Toujours ici » sans rien
 * enregistrer, « Autoriser une fois » laisse passer le même partage et lui seul, et couper
 * l'interrupteur des validations ne retire pas la demande.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `partage-prive-${randomUUID()}`;
const owner = `${prefix}-agent`;
const admin = `${prefix}-administrateur`;
const teamRuleIds: string[] = [];
const bot = `${prefix}-collegue`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const check = createPrivateShareCheck({ approvals: service.store });

function share(threadId: string, content: string): PrivateShareInput {
  return {
    ownerUserId: owner,
    botId: bot,
    // Un passage de relais au collègue IA d'une autre personne : un partage que ce contrôle voit.
    // Un message posté par l'application Slack connectée passe, lui, par la carte d'envoi.
    audience: {
      kind: "handoff",
      id: `${prefix}-collegue-de-priya`,
      label: "Le collègue IA de Priya",
      recipientUserIds: [owner, `${prefix}-collegue-humain`],
    },
    content,
    origin: { kind: "memory" },
    continuation: {
      runId: randomUUID(),
      threadId,
      toolCallId: randomUUID(),
      toolName: "post_message",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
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
    .delete(approvalConversationGrants)
    .where(eq(approvalConversationGrants.ownerUserId, owner));
  await database
    .delete(approvalRules)
    .where(eq(approvalRules.ownerUserId, owner));
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner, admin]));
  await database.$client.close();
});

test("la carte d'un partage privé est fermée, et le serveur n'en accepte que deux réponses", async () => {
  const here = `${prefix}-fil-${randomUUID()}`;
  const content = "Le budget 2027 de la direction baisse de 12 %.";
  const verdict = await check(share(here, content));
  expect(verdict.status).toBe("pending");
  if (verdict.status !== "pending") return;

  const card = await store.get(owner, verdict.approvalId);
  expect(card.action.policy).toMatchObject({
    behaviour: "ask",
    source: "safety",
    kind: "sharing",
    closed: true,
  });
  expect(offersStandingRule(card.action)).toBe(false);
  // Ce que lit le navigateur pour dessiner la carte : la même fermeture, et le texte en entier.
  const shown = (await service.inbox(owner)).requests.find(
    (request) => request.id === card.id,
  );
  expect(shown?.action.policy).toMatchObject({ closed: true });
  expect(offersStandingRule(shown?.action ?? {})).toBe(false);
  expect(shown?.action.args).toMatchObject({ preview: content });

  await expect(
    service.decide(owner, card.id, "allow_conversation"),
  ).rejects.toThrow("ask every time");
  await expect(service.decide(owner, card.id, "allow_always")).rejects.toThrow(
    "ask every time",
  );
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
  expect((await store.get(owner, card.id)).status).toBe("pending");

  // Couper l'interrupteur des validations ne retire pas la demande : ce contrôle est toujours actif.
  await service.setPreferences(owner, { enabled: false });
  expect((await store.get(owner, card.id)).status).toBe("pending");
  await service.setPreferences(owner, { enabled: true });

  expect((await service.decide(owner, card.id, "allow_once")).status).toBe(
    "approved",
  );
  // Escouade (#458) : la reprise de la demande rend au collègue IA la consigne de renvoyer, qui
  // rend l'accord utilisable une fois (`approvals/execute.ts`).
  await store.saveResult(owner, card.id, { content: PRIVATE_SHARE_SEND_AGAIN });
  // Le renvoi du même partage, dans la même conversation, passe sans redemander.
  expect((await check(share(here, content))).status).toBe("allowed");
  // Un autre contenu vers le même public redemande, fermé aussi : rien de durable n'a été enregistré.
  const next = await check(share(here, `${content} Et les effectifs aussi.`));
  expect(next.status).toBe("pending");
  if (next.status !== "pending") return;
  expect((await store.get(owner, next.approvalId)).action.policy).toMatchObject(
    { closed: true },
  );
  expect((await service.decide(owner, next.approvalId, "deny")).status).toBe(
    "denied",
  );
});

test("une nouvelle règle personnelle ne retire pas la demande ; seule une règle « Agir sans demander » laisse passer le partage", async () => {
  const here = `${prefix}-fil-${randomUUID()}`;
  const waiting = await check(
    share(here, "Les effectifs 2027 de la direction."),
  );
  expect(waiting.status).toBe("pending");
  if (waiting.status !== "pending") return;

  // Une règle « Agir sans demander » pour ce public : la demande déjà ouverte reste en attente.
  const rule = await service.createRule(owner, {
    botId: bot,
    toolRef: PRIVATE_SHARE_TOOL_REF,
    effect: PRIVATE_SHARE_EFFECT,
    scope: `handoff:${prefix}-collegue-de-priya`,
    behaviour: "allow",
  });
  expect((await store.get(owner, waiting.approvalId)).status).toBe("pending");
  // Elle laisse passer un nouveau partage vers ce public, sans carte.
  expect(
    (await check(share(here, "Un autre extrait de mémoire."))).status,
  ).toBe("allowed");

  // Passée à « Demander » dans les paramètres, elle ne laisse plus rien passer : la carte fermée
  // demande. De même pour « Vous laisser la main ».
  await service.updateRule(owner, rule.id, { behaviour: "ask" });
  const asked = await check(share(here, "Encore un extrait de mémoire."));
  expect(asked.status).toBe("pending");
  if (asked.status !== "pending") return;
  expect(
    (await store.get(owner, asked.approvalId)).action.policy,
  ).toMatchObject({ closed: true });
  await service.updateRule(owner, rule.id, { behaviour: "hand_off" });
  expect(
    (await check(share(here, "Un dernier extrait de mémoire."))).status,
  ).toBe("pending");
});

test("une règle plus stricte, d'équipe ou personnelle plus large, bat l'ancien « Toujours ici » exact", async () => {
  const here = `${prefix}-fil-${randomUUID()}`;
  // Un autre public que le test précédent : sa règle « Vous laisser la main » ne compte pas ici.
  const other = (content: string) => {
    const input = share(here, content);
    return {
      ...input,
      audience: { ...input.audience, id: "G174", kind: "group" as const },
    };
  };
  const first = await check(other("Premier extrait."));
  expect(first.status).toBe("pending");
  if (first.status !== "pending") return;
  const asked = await store.get(owner, first.approvalId);
  // L'ancien « Toujours ici » exact pour ce groupe, tel que la carte l'enregistrait.
  await service.createRule(owner, {
    botId: bot,
    toolRef: PRIVATE_SHARE_TOOL_REF,
    effect: PRIVATE_SHARE_EFFECT,
    scope: asked.action.scope,
    behaviour: "allow",
  });
  expect((await check(other("Deuxième extrait."))).status).toBe("allowed");

  // Une règle d'équipe « Demander avant d'agir » sur cet outil, pour ce collègue IA : elle l'emporte.
  const teamRule = await service.createTeamRule(admin, {
    botId: bot,
    toolRef: PRIVATE_SHARE_TOOL_REF,
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  teamRuleIds.push(teamRule.id);
  expect((await check(other("Troisième extrait."))).status).toBe("pending");
  await service.revokeTeamRule(admin, teamRule.id);
  expect((await check(other("Quatrième extrait."))).status).toBe("allowed");

  // Une règle personnelle plus large, telle que le formulaire la pré-remplit (`*`, « Demander
  // avant d'agir ») : elle l'emporte aussi.
  await service.createRule(owner, {
    botId: "*",
    toolRef: PRIVATE_SHARE_TOOL_REF,
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  expect((await check(other("Cinquième extrait."))).status).toBe("pending");
});

/*
 * Escouade (#217) : un partage que la carte ne montrerait pas en entier est refusé avant elle, sur la
 * vraie base : aucune demande n'est ouverte, et le registre (`approval.evaluated`) garde la raison, le
 * collègue IA et le public, jamais le texte ni la partie que la carte aurait coupée ou masquée.
 */
test("un partage coupé ou masqué est refusé avant la carte, et le registre n'en garde que la raison", async () => {
  const here = `${prefix}-fil-${randomUUID()}`;
  const ailleurs = (content: string): PrivateShareInput => {
    const base = share(here, content);
    return {
      ...base,
      audience: {
        ...base.audience,
        id: `${prefix}-collegue-de-karim`,
        label: "Le collègue IA de Karim",
      },
    };
  };
  const cases = [
    {
      content: `Notes du comité. ${"Les effectifs passent de 40 à 32. ".repeat(70)}Fin des notes confidentielles.`,
      hidden: "Fin des notes confidentielles.",
      reason: "dépasse les 2000 caractères",
    },
    {
      content: "Accès au tableau : password=correct-horse-217",
      hidden: "correct-horse-217",
      reason: "ressemble à un mot de passe",
    },
    {
      content: "En-tête de l'API : Bearer eyJ217.secret.jeton",
      hidden: "eyJ217.secret.jeton",
      reason: "ressemble à un mot de passe",
    },
  ];
  const before = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  for (const { content } of cases) {
    const verdict = await check(ailleurs(content));
    expect(verdict.status).toBe("denied");
    if (verdict.status === "denied")
      expect(verdict.message).toStartWith("Refused before asking the person");
  }
  // Aucune carte ouverte.
  expect(
    await database
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.ownerUserId, owner)),
  ).toHaveLength(before.length);

  const rows = (
    await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, owner),
          eq(auditEvents.eventType, "approval.evaluated"),
        ),
      )
  ).filter(
    (row) =>
      (row.payload as { scope?: string }).scope ===
      `handoff:${prefix}-collegue-de-karim`,
  );
  expect(rows).toHaveLength(cases.length);
  const written = JSON.stringify(rows);
  for (const { content, hidden, reason } of cases) {
    expect(written).not.toContain(content);
    expect(written).not.toContain(hidden);
    expect(
      rows.some((row) =>
        (
          row.payload as { outcome?: { reason?: string } }
        ).outcome?.reason?.includes(reason),
      ),
    ).toBe(true);
  }
  for (const row of rows)
    expect(row.payload).toMatchObject({
      decidedBy: "policy",
      bot,
      tool: PRIVATE_SHARE_TOOL_REF,
      effect: PRIVATE_SHARE_EFFECT,
      outcome: { behaviour: "deny", source: "safety", kind: "sharing" },
    });

  // Le même public, un texte court et sans secret : la carte fermée s'ouvre.
  const court = await check(ailleurs("Le comité se réunit jeudi."));
  expect(court.status).toBe("pending");
  if (court.status !== "pending") return;
  expect(
    (await store.get(owner, court.approvalId)).action.policy,
  ).toMatchObject({ closed: true });
});
