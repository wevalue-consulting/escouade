// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ACTION_KIND_POLICY,
  offersStandingRule,
} from "@openbot/shared/standing-rule";
import { closedKind, decideAction } from "../src/approvals/policy";
import {
  ACTION_KINDS,
  type ApprovalCandidate,
  type ApprovalRule,
  type ApprovalTeamRule,
} from "../src/approvals/types";

/**
 * Escouade (#177, spec 08 §3) : sans réglage de l'administrateur, chaque catégorie d'actions
 * sensibles demande à chaque fois, et la carte n'offre que « Autoriser une fois » et « Refuser ».
 * Une règle « L'agent le fait lui-même », d'équipe ou personnelle, garde son effet, que « Demander »
 * vienne du défaut ou de l'administrateur. Une règle « Autoriser » n'atteint pas une catégorie
 * fermée, même venue de sa carte.
 *
 * La décision seule, sans base. Par la vraie porte et le vrai store :
 * `approvals-open-by-default.integration.test.ts`. Mutants : `scripts/mutants-vigilance.ts`.
 */

/** Un paiement sur un site : reconnu par les mots de l'action (`safetyRequirement`). */
const paying = (over: Partial<ApprovalCandidate> = {}): ApprovalCandidate => ({
  actorId: "owner",
  botId: "bot",
  toolRef: "computer_type",
  effect: "write",
  scope: "shop.example",
  args: { button: "Place order", url: "https://shop.example/checkout" },
  ...over,
});

const rule = (
  behaviour: ApprovalRule["behaviour"],
  over: Partial<ApprovalRule> = {},
): ApprovalRule => ({
  id: `rule-${behaviour}`,
  ownerUserId: "owner",
  botId: "*",
  toolRef: "computer_type",
  effect: "*",
  scope: "*",
  behaviour,
  revokedAt: null,
  createdAt: new Date(),
  ...over,
});

const team = (behaviour: ApprovalRule["behaviour"]): ApprovalTeamRule => {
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

describe("le défaut d'une catégorie", () => {
  test("est « Demander à chaque fois », déclaré une fois pour le serveur et l'écran", () => {
    expect(DEFAULT_ACTION_KIND_POLICY).toBe("ask");
  });

  test("ferme chaque catégorie sans réglage, sans dire que l'administrateur l'a réglée", () => {
    for (const kind of ACTION_KINDS)
      for (const settings of [undefined, {}]) {
        const closed = closedKind(kind, settings);
        expect(closed).toMatchObject({
          behaviour: "ask",
          source: "safety",
          kind,
          closed: true,
        });
        expect(closed?.reason).not.toContain("admin");
        expect(offersStandingRule({ policy: closed })).toBeFalse();
      }
  });

  test("laisse au réglage choisi le dernier mot : rouvert, demandé ou laissé à la personne", () => {
    for (const kind of ACTION_KINDS) {
      expect(closedKind(kind, { [kind]: "open" })).toBeUndefined();
      expect(closedKind(kind, { [kind]: "ask" })).toMatchObject({
        behaviour: "ask",
        closed: true,
        reason: expect.stringContaining("Your admin set this."),
      });
      expect(closedKind(kind, { [kind]: "hand_off" })).toMatchObject({
        behaviour: "hand_off",
        kind,
      });
    }
    // Le réglage d'une catégorie ne rouvre pas les autres.
    expect(closedKind("sending", { payments: "open" })).toMatchObject({
      behaviour: "ask",
      closed: true,
    });
  });
});

describe("la décision sous le défaut", () => {
  test("un « Toujours ici » venu de la carte ne laisse plus passer l'action ; il reprend effet si l'administrateur rouvre", async () => {
    const saved = [rule("allow", { kind: "payments" })];
    const closed = await decideAction({
      ...base,
      candidate: paying(),
      personal: saved,
    });
    expect(closed).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "payments",
      closed: true,
    });
    expect(offersStandingRule({ policy: closed })).toBeFalse();
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: saved,
        actionKinds: { payments: "open" },
      }),
    ).toMatchObject({ behaviour: "allow", source: "personal_rule" });
  });

  test("une règle « Autoriser » d'équipe, ou personnelle sans catégorie, reste sans effet", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        team: [team("allow")],
        personal: [rule("allow")],
      }),
    ).toMatchObject({ behaviour: "ask", kind: "payments", closed: true });
  });

  test("une règle personnelle « L'agent le fait lui-même » garde son effet", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: [rule("hand_off")],
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      source: "personal_rule",
      ruleId: "rule-hand_off",
      kind: "payments",
    });
  });

  test("une règle d'équipe « L'agent le fait lui-même » garde son effet", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        team: [team("hand_off")],
        // Plus stricte, elle bat aussi un « Toujours ici » de la personne.
        personal: [rule("allow", { kind: "payments" })],
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      source: "team_rule",
      kind: "payments",
    });
  });

  test("la même préséance vaut sous un « Demander à chaque fois » choisi par l'administrateur", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: [rule("hand_off")],
        actionKinds: { payments: "ask" },
      }),
    ).toMatchObject({ behaviour: "hand_off", source: "personal_rule" });
    // Laissée à la personne par l'administrateur, la catégorie le reste, avec sa phrase à lui.
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: [rule("hand_off")],
        actionKinds: { payments: "hand_off" },
      }),
    ).toMatchObject({ behaviour: "hand_off", source: "safety" });
  });

  test("des règles personnelles désactivées n'y laissent plus la règle personnelle", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: [rule("hand_off")],
        customRulesEnabled: false,
      }),
    ).toMatchObject({ behaviour: "ask", kind: "payments", closed: true });
  });

  test("une règle « L'agent le fait lui-même » qui vise une autre action n'y change rien", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: paying(),
        personal: [rule("hand_off", { toolRef: "computer_click" })],
      }),
    ).toMatchObject({ behaviour: "ask", kind: "payments", closed: true });
  });
});
