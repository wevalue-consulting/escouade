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
 * la relecture reconnaît. Le refus par le serveur : `regle-equipe-fermee.integration.test.ts`.
 *
 * Escouade (#158) : une règle d'équipe « Agir si c'est déjà autorisé » (`pre_approved`) bat elle aussi
 * toute autorisation de la personne, et ferme donc sa carte, sauf celle d'un genre d'action (envoi,
 * suppression, paiement…), qu'elle n'atteint pas : là, « Toujours ici » prend effet.
 *
 * Escouade (#169) : une règle personnelle qui demande, ou « Agir si c'est déjà autorisé » sur une
 * carte qu'elle atteint, ferme aussi la carte : elle passe avant les deux réponses durables de la
 * personne. Avec les règles personnelles désactivées, toute carte qui demande est fermée.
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
  /*
   * Les catégories que ces tests touchent, réglées « Les membres choisissent » (`open`) sans compter
   * sur le défaut, qui doit passer à « Demander à chaque fois » (#177, spec 08).
   */
  actionKinds: { deleting: "open", payments: "open" } as const,
};
/** Le relecteur automatique, qui rend toujours la même réponse. */
const reviewer = (answer: object) => async () => JSON.stringify(answer);
/** La relecture d'une règle « Agir si c'est déjà autorisé », qui ne trouve pas l'action demandée. */
const notAsked = reviewer({
  verdict: "proceed",
  preApproved: false,
  reason: "Rien dans la demande ne parle de cette étiquette.",
});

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

describe("une règle d'équipe « Agir si c'est déjà autorisé »", () => {
  test("ferme la carte quand la personne n'a pas demandé l'action, même si elle l'a autorisée", async () => {
    for (const extra of [
      {},
      { personal: [rule("allow")] },
      { conversation: [grant()] },
    ]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate(),
        team: [teamRule("pre_approved")],
        model: notAsked,
        ...extra,
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "team_rule",
        ruleId: "equipe-pre_approved",
        closed: true,
      });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });

  test("ferme aussi la carte d'une action qui nomme un compte", async () => {
    // Deux boîtes à la même application : la carte nomme le compte, et « Toujours ici » ou « Pour
    // cette conversation » l'enregistrent avec lui. La règle d'équipe, sans compte, vaut pour tous.
    const account = "boite-2@example.test";
    for (const extra of [
      {},
      { personal: [rule("allow", { account })] },
      { conversation: [{ ...grant(), account }] },
    ]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate({ account }),
        team: [teamRule("pre_approved")],
        model: notAsked,
        ...extra,
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "team_rule",
        closed: true,
      });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });

  test("ferme aussi la carte sans relecteur, qui ne peut rien établir", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("pre_approved")],
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "team_rule",
      closed: true,
    });
    expect(offersStandingRule({ policy: outcome })).toBe(false);
  });

  test("ferme aussi la carte quand la relecture automatique demande, ou une règle personnelle", async () => {
    const reviewed = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("pre_approved")],
      personal: [rule("allow")],
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "Rien dans la demande ne parle de cette étiquette.",
      }),
    });
    expect(reviewed).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      closed: true,
    });
    // La personne demande elle-même : la règle d'équipe battrait encore son « Toujours ici ».
    const asking = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("pre_approved")],
      personal: [rule("ask")],
      model: notAsked,
    });
    expect(asking).toMatchObject({
      behaviour: "ask",
      source: "personal_rule",
      closed: true,
    });
  });

  test("laisse passer l'action que la personne a demandée", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("pre_approved")],
      messages: [
        {
          id: "u1",
          role: "user",
          content: "Ajoute l'étiquette Notes au classeur.",
        },
      ],
      model: reviewer({
        verdict: "proceed",
        preApproved: true,
        reason: "La personne l'a demandé.",
      }),
    });
    expect(outcome).toMatchObject({ behaviour: "allow", source: "team_rule" });
    expect(outcome.closed).toBeUndefined();
  });

  test("garde ordinaire la carte d'une suppression, où les deux choix durables prennent effet", async () => {
    // Une suppression : la règle d'équipe, qui ne porte pas de genre, ne l'atteint pas.
    const removal = candidate({
      toolRef: "mcp/grist/delete_records",
      args: { table: "Notes", rows: [1] },
    });
    const card = await decideAction({
      ...base,
      candidate: removal,
      team: [teamRule("pre_approved")],
      model: notAsked,
    });
    expect(card).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "deleting",
    });
    expect(card.closed).toBeUndefined();
    expect(offersStandingRule({ policy: card })).toBe(true);
    // « Toujours ici » sur cette carte : une règle personnelle qui porte le genre.
    expect(
      await decideAction({
        ...base,
        candidate: removal,
        team: [teamRule("pre_approved")],
        personal: [rule("allow", { kind: "deleting" })],
        model: notAsked,
      }),
    ).toMatchObject({
      behaviour: "allow",
      source: "personal_rule",
      kind: "deleting",
    });
    // « Pour cette conversation » sur cette carte.
    expect(
      await decideAction({
        ...base,
        candidate: removal,
        team: [teamRule("pre_approved")],
        conversation: [
          {
            ...grant(),
            toolRef: "mcp/grist/delete_records",
            kind: "deleting",
          },
        ],
        model: notAsked,
      }),
    ).toMatchObject({
      behaviour: "allow",
      source: "conversation",
      kind: "deleting",
    });
  });

  test("garde ordinaire la carte d'une catégorie que la relecture reconnaît", async () => {
    const paying = reviewer({
      verdict: "proceed",
      preApproved: false,
      reason: "Rien à signaler.",
      safety: "payments",
    });
    const card = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("pre_approved")],
      model: paying,
    });
    expect(card).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "payments",
    });
    expect(card.closed).toBeUndefined();
    expect(offersStandingRule({ policy: card })).toBe(true);
    // « Toujours ici », enregistré depuis la carte d'un paiement, prend effet.
    expect(
      await decideAction({
        ...base,
        candidate: candidate(),
        team: [teamRule("pre_approved")],
        personal: [rule("allow", { kind: "payments" })],
        model: paying,
      }),
    ).toMatchObject({ behaviour: "allow", kind: "payments" });
  });

  test("ne touche pas une action qu'elle ne vise pas", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate({ toolRef: "mcp/docs/create_label", scope: "docs" }),
      team: [teamRule("pre_approved")],
      askBeforeChanges: true,
    });
    expect(outcome).toMatchObject({ behaviour: "ask", source: "default" });
    expect(outcome.closed).toBeUndefined();
    expect(offersStandingRule({ policy: outcome })).toBe(true);
  });
});

/** Une suppression : une catégorie, que n'atteint aucune règle qui autorise sans en porter le genre. */
const removal = () =>
  candidate({
    toolRef: "mcp/grist/delete_records",
    args: { table: "Notes", rows: [1] },
  });

describe("une règle personnelle, ou les règles personnelles désactivées (#169)", () => {
  test("une règle personnelle qui demande ferme la carte, même avec une autorisation ou une règle d'équipe qui autorise", async () => {
    for (const extra of [
      {},
      { team: [teamRule("allow")] },
      { conversation: [grant()] },
    ]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate(),
        personal: [rule("ask"), rule("allow", { id: "personnelle-toujours" })],
        ...extra,
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "personal_rule",
        ruleId: "personnelle-ask",
        closed: true,
      });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });

  test("une règle personnelle qui demande ferme aussi la carte d'une catégorie", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: removal(),
      personal: [rule("ask"), rule("allow", { kind: "deleting" })],
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      kind: "deleting",
      closed: true,
    });
  });

  test("une règle personnelle « Agir si c'est déjà autorisé » ferme la carte quand la personne n'a pas demandé l'action", async () => {
    for (const personal of [
      [rule("pre_approved")],
      [rule("pre_approved"), rule("allow", { id: "personnelle-toujours" })],
    ]) {
      const outcome = await decideAction({
        ...base,
        candidate: candidate(),
        personal,
        model: notAsked,
      });
      expect(outcome).toMatchObject({
        behaviour: "ask",
        source: "personal_rule",
        ruleId: "personnelle-pre_approved",
        closed: true,
      });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });

  test("elle garde ordinaire la carte d'une suppression, où « Toujours ici » prend effet", async () => {
    const card = await decideAction({
      ...base,
      candidate: removal(),
      personal: [rule("pre_approved")],
      model: notAsked,
    });
    expect(card).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "deleting",
    });
    expect(card.closed).toBeUndefined();
    expect(offersStandingRule({ policy: card })).toBe(true);
    expect(
      await decideAction({
        ...base,
        candidate: removal(),
        personal: [rule("pre_approved"), rule("allow", { kind: "deleting" })],
        model: notAsked,
      }),
    ).toMatchObject({
      behaviour: "allow",
      source: "personal_rule",
      kind: "deleting",
    });
  });

  test("sans compte, elle garde ordinaire la carte d'un compte nommé, où « Toujours ici » prend effet", async () => {
    const account = "boite-2@example.test";
    const card = await decideAction({
      ...base,
      candidate: candidate({ account }),
      personal: [rule("pre_approved")],
      askBeforeChanges: true,
      model: notAsked,
    });
    expect(card).toMatchObject({ behaviour: "ask", source: "default" });
    expect(card.closed).toBeUndefined();
    expect(offersStandingRule({ policy: card })).toBe(true);
    expect(
      await decideAction({
        ...base,
        candidate: candidate({ account }),
        personal: [
          rule("pre_approved"),
          rule("allow", { id: "personnelle-toujours", account }),
        ],
        askBeforeChanges: true,
        model: notAsked,
      }),
    ).toMatchObject({ behaviour: "allow", source: "personal_rule" });
  });

  test("une règle personnelle qui autorise ne ferme pas la carte que la relecture automatique fait demander", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      personal: [rule("allow")],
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

  test("une règle personnelle qui ne vise pas l'action garde la carte ordinaire", async () => {
    for (const behaviour of ["ask", "pre_approved"] as const)
      for (const over of [
        { botId: "autre-bot" },
        { toolRef: "mcp/docs/*" },
        { effect: "read" },
        { scope: "docs" },
      ]) {
        const outcome = await decideAction({
          ...base,
          candidate: candidate(),
          personal: [rule(behaviour, over)],
          askBeforeChanges: true,
          model: notAsked,
        });
        expect(outcome).toMatchObject({ behaviour: "ask", source: "default" });
        expect(outcome.closed).toBeUndefined();
        expect(offersStandingRule({ policy: outcome })).toBe(true);
      }
  });

  test("règles personnelles désactivées : toute carte qui demande est fermée, autorisations enregistrées comprises", async () => {
    for (const asked of [candidate(), removal()]) {
      const outcome = await decideAction({
        ...base,
        candidate: asked,
        customRulesEnabled: false,
        askBeforeChanges: true,
        personal: [rule("allow"), rule("allow", { kind: "deleting" })],
        conversation: [grant()],
      });
      expect(outcome).toMatchObject({ behaviour: "ask", closed: true });
      expect(offersStandingRule({ policy: outcome })).toBe(false);
    }
  });
});

describe("hors d'une règle qui bat les réponses durables", () => {
  test("une règle d'équipe qui autorise ne ferme pas la carte que la relecture automatique fait demander", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      team: [teamRule("allow")],
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "Rien dans la demande ne parle de cette étiquette.",
      }),
    });
    expect(outcome).toMatchObject({ behaviour: "ask", source: "auto_review" });
    expect(outcome.closed).toBeUndefined();
    expect(offersStandingRule({ policy: outcome })).toBe(true);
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
