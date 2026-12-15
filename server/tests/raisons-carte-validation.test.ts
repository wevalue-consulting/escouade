// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { APPROVAL_REASON_IDS } from "@openbot/shared/approval-reasons";
import { decideAction } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalRule,
  ApprovalTeamRule,
} from "../src/approvals/types";

/**
 * Escouade (#255, spec 11 §1) : chaque raison fixe qu'une carte de validation montre sous son titre
 * porte son identifiant (`reasonId`), et la catégorie quand la phrase la nomme (`kind`). L'interface
 * écrit alors la phrase dans sa langue (`app/src/lib/i18n/approval-reasons.ts`).
 *
 * `reason` ne change pas, mot pour mot : le modèle, le registre, Slack et Teams le lisent en anglais.
 * Chaque cas le vérifie avec son identifiant. La décision seule, sans base ; ce que le navigateur en
 * reçoit : `raisons-carte-validation.integration.test.ts`. La carte de chaque cas, interface en
 * français : `app/tests/carte-validation-en-francais.test.tsx`.
 */

const candidate = (
  over: Partial<ApprovalCandidate> = {},
): ApprovalCandidate => ({
  actorId: "owner",
  botId: "bot",
  // Une modification ordinaire : ni envoi, ni suppression, ni partage, ni paiement.
  toolRef: "mcp/gmail/create_label",
  effect: "write",
  scope: "gmail",
  args: { name: "Notes" },
  ...over,
});

/** Un envoi : reconnu comme tel par le nom de l'outil (`safetyRequirement`). */
const sending = candidate({
  toolRef: "mcp/gmail/send_email",
  args: { to: "sam@example.test", body: "Bonjour" },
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

const base = {
  team: [] as ApprovalTeamRule[],
  personal: [] as ApprovalRule[],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};

/** Un relecteur qui répond toujours la même chose. */
const reviewer = (answer: object) => async () => JSON.stringify(answer);

describe("la raison d'une carte porte son identifiant", () => {
  test("une catégorie fermée par défaut", async () => {
    expect(await decideAction({ ...base, candidate: sending })).toMatchObject({
      behaviour: "ask",
      kind: "sending",
      reason: "Sending something to other people asks you every time.",
      reasonId: "kind_asks_every_time",
    });
  });

  test("une catégorie que l'administrateur a réglée sur « Demander à chaque fois »", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: sending,
        actionKinds: { sending: "ask" },
      }),
    ).toMatchObject({
      behaviour: "ask",
      kind: "sending",
      reason:
        "Sending something to other people asks you every time. Your admin set this.",
      reasonId: "kind_asks_every_time_set",
    });
  });

  test("une catégorie que l'administrateur laisse à la personne", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: sending,
        actionKinds: { sending: "hand_off" },
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "sending",
      reason:
        "Sending something to other people is yours to do. Your admin set this.",
      reasonId: "kind_yours_set",
    });
  });

  test("une catégorie que l'administrateur a ouverte, que rien n'autorise", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: sending,
        actionKinds: { sending: "open" },
      }),
    ).toMatchObject({
      behaviour: "ask",
      kind: "sending",
      reason: "Sending something to other people asks you first.",
      reasonId: "kind_asks_first",
    });
  });

  test("un mot de passe à saisir sur un site", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate({
          toolRef: "computer_type",
          args: { ref: "e3", text: "hunter2", field: "New password" },
        }),
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "credentials",
      reason:
        "Changing a password or other sign-in detail on a website needs you to type it, so it's yours to do.",
      reasonId: "credential_typed",
    });
  });

  test("un outil que son application marque comme destructif", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate({
          toolRef: "mcp/acme/reset_workspace",
          scope: "acme",
          args: { workspace: "w1" },
          destructive: true,
        }),
        actionKinds: { deleting: "open" },
      }),
    ).toMatchObject({
      behaviour: "ask",
      kind: "deleting",
      reason:
        "The app marks this as deleting or overwriting something, so it asks you first.",
      reasonId: "app_marks_destructive",
    });
  });

  test("une catégorie que seule la relecture automatique reconnaît", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate({
          toolRef: "mcp/bank/submit_form",
          scope: "bank",
          args: { form: "f1" },
        }),
        autoReview: true,
        actionKinds: { payments: "open" },
        model: reviewer({
          verdict: "proceed",
          preApproved: true,
          safety: "payments",
          reason: "This submits a transfer.",
        }),
      }),
    ).toMatchObject({
      behaviour: "ask",
      kind: "payments",
      reason:
        "The reviewer found this pays, buys or moves money, so it asks you first.",
      reasonId: "reviewer_found_kind",
    });
  });

  test("une règle qui laisse l'action à la personne", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate(),
        personal: [rule("hand_off")],
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      reason: "A rule hands this kind of action to the person.",
      reasonId: "rule_hands_off",
    });
  });

  test("une règle qui demande", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate(),
        personal: [rule("ask")],
      }),
    ).toMatchObject({
      behaviour: "ask",
      reason: "A rule asks before this kind of action.",
      reasonId: "rule_asks",
    });
  });

  test("une règle « Agir si c'est déjà autorisé » que la demande n'a pas couverte", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate(),
        personal: [rule("pre_approved")],
        model: reviewer({
          verdict: "proceed",
          preApproved: false,
          reason: "Not asked for.",
        }),
      }),
    ).toMatchObject({
      behaviour: "ask",
      reason:
        "A rule allows this only when the person asked for it, and this run's request did not.",
      reasonId: "rule_needs_request",
    });
  });

  test("Vigilance renforcée", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: candidate(),
        askBeforeChanges: true,
      }),
    ).toMatchObject({
      behaviour: "ask",
      source: "default",
      reason: "You asked to review changes before they happen.",
      reasonId: "review_changes",
    });
  });

  test("une raison écrite par la relecture automatique n'a pas d'identifiant", async () => {
    const outcome = await decideAction({
      ...base,
      candidate: candidate(),
      autoReview: true,
      model: reviewer({
        verdict: "needs_approval",
        preApproved: false,
        reason: "This changes a shared label.",
      }),
    });
    expect(outcome).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      reason: "This changes a shared label.",
    });
    expect(outcome.reasonId).toBeUndefined();
  });

  /*
   * Escouade (#1006) : une combinaison de touches que la porte ne sait pas lire (`Tab+Enter`), dont
   * l'élément qui reçoit les touches après la première n'est pas connu.
   */
  const tabEntree = candidate({
    toolRef: "computer_key",
    scope: "mail.example.org",
    args: { key: "Tab+Enter" },
    target: { pageUrl: "https://mail.example.org/" },
  });

  test("une combinaison de touches dont l'élément est inconnu", async () => {
    expect(await decideAction({ ...base, candidate: tabEntree })).toMatchObject(
      {
        behaviour: "ask",
        kind: "sending",
        closed: true,
        reason:
          "Sending something to other people asks you every time. This key combination presses its keys one after another, and the element that receives them after the first one isn't known.",
        reasonId: "key_element_unknown",
      },
    );
  });

  test("la même combinaison, quand l'élément inconnu pourrait être une catégorie laissée à la personne", async () => {
    expect(
      await decideAction({
        ...base,
        candidate: tabEntree,
        actionKinds: { payments: "hand_off" },
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "payments",
      reason:
        "This key combination presses its keys one after another, and the element that receives them after the first one isn't known. It could be paying, buying or moving money, which your admin set to be yours to do.",
      reasonId: "key_element_unknown_yours",
    });
  });

  test("chaque identifiant posé est dans la liste partagée avec l'interface", () => {
    // Le type l'exige déjà ; la liste ne garde pas de doublon, qu'une table indexée écraserait.
    expect(new Set(APPROVAL_REASON_IDS).size).toBe(APPROVAL_REASON_IDS.length);
  });
});
