// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  decideAction,
  REVIEWED_ACTION_CHARS,
  reviewPrompt,
} from "../src/approvals/policy";
import {
  outcomePourLeRegistre,
  RAISON_ACTION_NON_GARDEE,
} from "../src/approvals/raison-au-registre";
import {
  ACTION_CUT_REASON,
  type ApprovalCandidate,
  type ApprovalRule,
  type ApprovalTeamRule,
  offersStandingRule,
} from "../src/approvals/types";

/**
 * Escouade (#820) : le relecteur automatique ne lit que les premiers caractères d'une action. Une
 * action plus longue n'est jamais laissée passer sur sa réponse, quelle que soit la règle ; ce qu'il
 * répond de plus strict reste. Le témoin de chaque cas est la même action, assez courte pour être lue.
 */

const FIN = "LA-FIN-DE-L-ACTION";
const candidate = (args: unknown): ApprovalCandidate => ({
  actorId: "owner",
  botId: "bot",
  // Une modification ordinaire : ni envoi, ni suppression, ni partage, ni paiement.
  toolRef: "mcp/gmail/create_label",
  effect: "write",
  scope: "gmail",
  args,
});
const courte = candidate({ name: `Notes ${FIN}` });
const longue = candidate({
  name: `${"a".repeat(REVIEWED_ACTION_CHARS)}${FIN}`,
});

const rule = (
  behaviour: ApprovalRule["behaviour"],
  over: Partial<ApprovalRule> = {},
): ApprovalRule => ({
  id: `rule-${behaviour}`,
  ownerUserId: "owner",
  botId: "*",
  toolRef: "mcp/gmail/*",
  effect: "*",
  scope: "*",
  behaviour,
  revokedAt: null,
  createdAt: new Date(),
  ...over,
});
const teamRule = (behaviour: ApprovalRule["behaviour"]): ApprovalTeamRule => {
  const { ownerUserId: _owner, ...rest } = rule(behaviour);
  return { ...rest, id: `team-${behaviour}`, createdBy: "admin" };
};
const base = {
  team: [] as ApprovalTeamRule[],
  personal: [] as ApprovalRule[],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};
const reviewer = (answer: object) => async () =>
  JSON.stringify({ reason: "Asked for.", ...answer });
const ACCORD = reviewer({ verdict: "proceed", preApproved: true });

/** Une action dont le JSON que lit le relecteur fait exactement `taille` caractères. */
function deTaille(taille: number): ApprovalCandidate {
  const vide = JSON.stringify(
    {
      tool: courte.toolRef,
      effect: courte.effect,
      target: courte.scope,
      arguments: { name: "" },
    },
    null,
    2,
  ).length;
  return candidate({ name: "a".repeat(taille - vide) });
}

describe("ce que lit le relecteur", () => {
  test("une action coupée le dit, une action entière garde la consigne d'avant", () => {
    const coupee = reviewPrompt({ candidate: longue, request: "" });
    expect(coupee).not.toContain(FIN);
    expect(coupee).toContain("The action above is cut");
    const entiere = reviewPrompt({ candidate: courte, request: "" });
    expect(entiere).toContain(FIN);
    expect(entiere).not.toContain("is cut");
  });

  test("à la limite, la consigne porte l'action entière, jusqu'à sa dernière accolade", () => {
    const action = deTaille(REVIEWED_ACTION_CHARS);
    const consigne = reviewPrompt({ candidate: action, request: "" });
    const lue = consigne.slice(
      consigne.indexOf("<action>\n") + "<action>\n".length,
      consigne.indexOf("\n</action>"),
    );
    expect(lue).toHaveLength(REVIEWED_ACTION_CHARS);
    expect(JSON.parse(lue).arguments).toEqual(action.args);
  });

  test("la limite : lue en entier au caractère près, coupée au suivant", async () => {
    const decide = (taille: number) =>
      decideAction({
        ...base,
        candidate: deTaille(taille),
        autoReview: true,
        model: ACCORD,
      });
    expect((await decide(REVIEWED_ACTION_CHARS)).behaviour).toBe("allow");
    expect((await decide(REVIEWED_ACTION_CHARS + 1)).behaviour).toBe("ask");
  });
});

describe("une action coupée ne passe jamais sur la réponse du relecteur", () => {
  const cas = [
    {
      nom: "sous une règle personnelle « Agir si c'est déjà autorisé »",
      input: { personal: [rule("pre_approved")] },
    },
    {
      nom: "sous une règle d'équipe « Agir si c'est déjà autorisé »",
      input: { team: [teamRule("pre_approved")] },
    },
    { nom: "avec la relecture automatique", input: { autoReview: true } },
    {
      nom: "avec la relecture automatique et une règle qui autorise",
      input: { autoReview: true, personal: [rule("allow")] },
    },
  ];
  for (const { nom, input } of cas)
    test(nom, async () => {
      const decide = (action: ApprovalCandidate) =>
        decideAction({ ...base, ...input, candidate: action, model: ACCORD });
      expect((await decide(courte)).behaviour).toBe("allow");
      const outcome = await decide(longue);
      expect(outcome).toMatchObject({
        behaviour: "ask",
        reason: ACTION_CUT_REASON,
        reasonId: "reviewer_action_cut",
        closed: true,
        review: { verdict: "needs_approval", preApproved: false, cut: true },
      });
      // La carte n'offre ni « Pour cette conversation » ni « Toujours ici » : sans effet ici.
      expect(offersStandingRule({ ...longue, policy: outcome })).toBeFalse();
    });

  test("avec une catégorie que le relecteur reconnaît et qu'une règle autorise", async () => {
    const decide = (action: ApprovalCandidate) =>
      decideAction({
        ...base,
        candidate: action,
        autoReview: true,
        personal: [rule("allow", { kind: "payments" })],
        actionKinds: { payments: "open" },
        model: reviewer({
          verdict: "proceed",
          preApproved: true,
          safety: "payments",
        }),
      });
    expect((await decide(courte)).behaviour).toBe("allow");
    expect(await decide(longue)).toMatchObject({
      behaviour: "ask",
      kind: "payments",
      reasonId: "reviewer_found_kind",
      closed: true,
    });
  });
});

describe("ce que le relecteur répond de plus strict reste", () => {
  test("l'action laissée à la personne", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: longue,
        autoReview: true,
        model: reviewer({
          verdict: "hand_off",
          preApproved: false,
          reason: "Yours to do.",
        }),
      }),
    ).toMatchObject({ behaviour: "hand_off", reason: "Yours to do." });
  });

  test("une catégorie que l'administrateur laisse aux membres", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: longue,
        autoReview: true,
        actionKinds: { payments: "hand_off" },
        model: reviewer({
          verdict: "proceed",
          preApproved: true,
          safety: "payments",
        }),
      }),
    ).toMatchObject({ behaviour: "hand_off", kind: "payments" });
  });

  test("sa propre raison de demander", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: longue,
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "This changes a shared label.",
      }),
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      reason: "This changes a shared label.",
    });
    expect(outcome.reasonId).toBeUndefined();
  });

  test("sous une règle « Agir si c'est déjà autorisé » seule, l'action demande, courte ou coupée", async () => {
    for (const action of [courte, longue])
      expect(
        (
          await decideAction({
            ...base,
            candidate: action,
            personal: [rule("pre_approved")],
            model: reviewer({ verdict: "hand_off", preApproved: false }),
          })
        ).behaviour,
      ).toBe("ask");
  });

  test("un relecteur en panne : la carte est fermée, et sous une règle elle garde la phrase de la règle", async () => {
    expect(
      await decideAction({ ...base, candidate: longue, autoReview: true }),
    ).toMatchObject({ closed: true, review: { cut: true } });
    expect(
      await decideAction({
        ...base,
        candidate: longue,
        personal: [rule("pre_approved")],
      }),
    ).toMatchObject({ behaviour: "ask", reasonId: "rule_needs_request" });
  });

  test("un relecteur en panne : la carte dit la panne", async () => {
    expect(
      await decideAction({ ...base, candidate: longue, autoReview: true }),
    ).toMatchObject({
      behaviour: "ask",
      reason: "No reviewer model is configured, so this needs approval.",
      review: { failedClosed: true },
    });
  });
});

describe("la décision au registre", () => {
  test("la raison fixe reste, et `cut` dit l'action coupée ; la phrase du relecteur n'y est jamais", async () => {
    const decide = (answer: object) =>
      decideAction({
        ...base,
        candidate: longue,
        autoReview: true,
        model: reviewer(answer),
      });
    const accord = await decide({ verdict: "proceed", preApproved: true });
    expect(outcomePourLeRegistre(accord, {})).toMatchObject({
      reason: ACTION_CUT_REASON,
      reasonId: "reviewer_action_cut",
      review: { cut: true, reason: RAISON_ACTION_NON_GARDEE },
    });
    const demande = await decide({
      verdict: "needs_approval",
      preApproved: false,
      reason: "Cite l'action.",
    });
    expect(outcomePourLeRegistre(demande, {})).toMatchObject({
      reason: RAISON_ACTION_NON_GARDEE,
      review: { cut: true, reason: RAISON_ACTION_NON_GARDEE },
    });
  });
});
