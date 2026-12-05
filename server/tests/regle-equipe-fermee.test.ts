// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { decideAction } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalConversationGrant,
  ApprovalRule,
  ApprovalTeamRule,
} from "../src/approvals/types";

/**
 * Escouade (#132, spec 03 §4) : une règle d'équipe qui demande ouvre une carte fermée.
 *
 * Elle bat toute autorisation de la personne : « Pour cette conversation » et « Toujours ici » n'y
 * prendraient jamais effet. La carte n'offre donc que « Autoriser une fois » et « Refuser », quelle
 * que soit la couche qui demande : la règle elle-même, la relecture automatique, ou la catégorie que
 * la relecture reconnaît. Une règle personnelle qui demande, elle, garde la carte ordinaire : la
 * personne peut la retirer. Le refus par le serveur : `regle-equipe-fermee.integration.test.ts`.
 */

const candidate = (
  over: Partial<ApprovalCandidate> = {},
): ApprovalCandidate => ({
  actorId: "agent",
  botId: "bot",
  // Une modification ordinaire : ni envoi, ni suppression, ni partage, ni paiement.
  toolRef: "mcp/grist/create_label",
  effect: "write",
  scope: "grist",
  args: { name: "Notes" },
  ...over,
});
const rule = (
  behaviour: ApprovalRule["behaviour"],
  over: Partial<ApprovalRule> = {},
): ApprovalRule => ({
  id: `personnelle-${behaviour}`,
  ownerUserId: "agent",
  botId: "*",
  toolRef: "mcp/grist/*",
  effect: "*",
  scope: "*",
  behaviour,
  revokedAt: null,
  createdAt: new Date(),
  ...over,
});
const teamRule = (
  behaviour: ApprovalTeamRule["behaviour"],
  over: Partial<ApprovalTeamRule> = {},
): ApprovalTeamRule => {
  const { ownerUserId: _owner, ...rest } = rule(behaviour);
  return {
    ...rest,
    id: `equipe-${behaviour}`,
    createdBy: "administrateur",
    ...over,
  };
};
/** « Pour cette conversation », donné sur cette action dans cette conversation. */
const grant = (): ApprovalConversationGrant => ({
  id: "conversation",
  ownerUserId: "agent",
  threadId: "fil",
  approvalId: "demande",
  botId: "bot",
  toolRef: "mcp/grist/create_label",
  effect: "write",
  scope: "grist",
  account: null,
  kind: null,
  createdAt: new Date(),
});
const base = {
  team: [] as ApprovalTeamRule[],
  personal: [] as ApprovalRule[],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};
/** Le relecteur automatique, qui rend toujours la même réponse. */
const reviewer = (answer: object) => async () => JSON.stringify(answer);

describe("une règle d'équipe qui demande", () => {
  test("ouvre une carte fermée, même quand la personne a autorisé l'action", async () => {
    for (const extra of [
      {},
      { personal: [rule("allow")] },
      { conversation: [grant()] },
      { personal: [rule("pre_approved")] },
    ]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate(),
        team: [teamRule("ask")],
        ...extra,
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "team_rule",
        ruleId: "equipe-ask",
        closed: true,
      });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });

  test("ferme aussi la carte quand la relecture automatique demande", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("ask")],
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "Rien dans la demande ne parle de cette étiquette.",
      }),
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      closed: true,
    });
    expect(offersStandingRule({ policy: outcome })).toBe(false);
  });

  test("ferme aussi la carte d'une catégorie que la relecture reconnaît", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("ask")],
      // « Toujours ici », enregistré depuis la carte d'un paiement : la règle d'équipe le bat.
      personal: [rule("allow", { kind: "payments" })],
      autoReview: true,
      model: reviewer({
        verdict: "proceed",
        preApproved: false,
        reason: "Rien à signaler.",
        safety: "payments",
      }),
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "payments",
      closed: true,
    });
    expect(offersStandingRule({ policy: outcome })).toBe(false);
  });

  test("ne touche pas une action qu'elle ne vise pas", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate({ toolRef: "mcp/docs/create_label", scope: "docs" }),
      team: [teamRule("ask")],
      askBeforeChanges: true,
    });
    expect(outcome).toMatchObject({ behaviour: "ask", source: "default" });
    expect(outcome.closed).toBeUndefined();
    expect(offersStandingRule({ policy: outcome })).toBe(true);
  });

  test("laisse l'action à la personne quand une règle plus stricte le dit", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("ask"), teamRule("hand_off")],
    });
    expect(outcome).toMatchObject({
      behaviour: "hand_off",
      source: "team_rule",
    });
    expect(outcome.closed).toBeUndefined();
  });
});

describe("hors d'une règle d'équipe qui demande", () => {
  test("une règle personnelle qui demande garde la carte ordinaire, même avec une règle d'équipe qui autorise", async () => {
    for (const team of [[], [teamRule("allow")]]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate(),
        team,
        personal: [rule("ask")],
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "personal_rule",
      });
      expect(outcome.closed).toBeUndefined();
      expect(offersStandingRule({ policy: outcome })).toBe(true);
    }
  });

  test("la relecture automatique sans règle d'équipe garde la carte ordinaire", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "Rien dans la demande ne parle de cette étiquette.",
      }),
    });
    expect(outcome).toMatchObject({ behaviour: "ask", source: "auto_review" });
    expect(outcome.closed).toBeUndefined();
  });

  test("une règle d'équipe qui autorise laisse passer", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("allow")],
      askBeforeChanges: true,
    });
    expect(outcome).toMatchObject({ behaviour: "allow", source: "team_rule" });
  });
});
