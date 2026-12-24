// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { ANCIENNE_ENTREE_RESTE } from "@openbot/shared/agenda-event";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import {
  ALWAYS_ASK_REASON,
  alwaysAsks,
  notShownWholeRefusal,
} from "../src/approvals/always-ask";
import { decideAction } from "../src/approvals/policy";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalCandidate,
  type ApprovalConversationGrant,
  type ApprovalRule,
  type ApprovalTeamRule,
  type RuleBehaviour,
} from "../src/approvals/types";
import { catalogueEntry } from "../src/plugins/catalogue";

/**
 * La règle par défaut de l'invitation Microsoft 365 : elle est soumise à la personne à chaque fois.
 *
 * Le fichier que les mutants de `scripts/mutants-invitation.ts` font tourner : chaque mutation de la
 * règle doit faire échouer au moins un test ici. Tout passe par `decideAction`, la décision réelle
 * de la passerelle, sans base de données.
 */

const BOT = "bot-assistant";
const PERSON = "person-alice";

const invitation = (
  args: Record<string, unknown> = {
    subject: "Point budget",
    start: "2026-12-08T09:00:00Z",
    end: "2026-12-08T09:30:00Z",
    attendees: ["directrice@example.test"],
  },
  overrides: Partial<ApprovalCandidate> = {},
): ApprovalCandidate => ({
  actorId: PERSON,
  botId: BOT,
  toolRef: "microsoft-365/create_event",
  effect: "write",
  scope: "microsoft-365",
  args,
  target: { serverId: "microsoft-365", toolName: "create_event" },
  ...overrides,
});

const draft = (
  overrides: Partial<ApprovalCandidate> = {},
): ApprovalCandidate => ({
  actorId: PERSON,
  botId: BOT,
  toolRef: "microsoft-365/create_draft",
  effect: "write",
  scope: "microsoft-365",
  args: { to: ["directrice@example.test"], subject: "Re", body: "Merci." },
  target: { serverId: "microsoft-365", toolName: "create_draft" },
  ...overrides,
});

const rule = (
  behaviour: RuleBehaviour,
  overrides: Partial<ApprovalRule> = {},
): ApprovalRule => ({
  id: `rule-${behaviour}`,
  ownerUserId: PERSON,
  botId: "*",
  toolRef: "microsoft-365/*",
  effect: "*",
  scope: "*",
  behaviour,
  account: null,
  kind: "sending",
  revokedAt: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  ...overrides,
});

const teamRule = (behaviour: RuleBehaviour): ApprovalTeamRule => ({
  id: `team-${behaviour}`,
  botId: "*",
  toolRef: "microsoft-365/*",
  effect: "*",
  scope: "*",
  behaviour,
  account: null,
  revokedAt: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  createdBy: "admin@example.test",
});

const grant = (candidate: ApprovalCandidate): ApprovalConversationGrant => ({
  id: "grant-1",
  ownerUserId: PERSON,
  threadId: "thread-1",
  approvalId: "approval-1",
  botId: candidate.botId,
  toolRef: candidate.toolRef,
  effect: candidate.effect,
  scope: candidate.scope,
  account: null,
  kind: "sending",
  createdAt: new Date("2026-12-01T00:00:00Z"),
});

/** Une personne qui a tout ouvert : aucune question avant les modifications, aucune relecture. */
const open = {
  team: [] as ApprovalTeamRule[],
  personal: [] as ApprovalRule[],
  customRulesEnabled: true,
  autoReview: false,
  askBeforeChanges: false,
};

/** Une relecture automatique qui laisse tout passer, et dit que la personne l'a demandé. */
const permissiveReviewer = async () =>
  JSON.stringify({
    verdict: "proceed",
    preApproved: true,
    safety: "none",
    reason: "The person asked for exactly this.",
  });

const expectAskedEveryTime = (
  outcome: Awaited<ReturnType<typeof decideAction>>,
) => {
  expect(outcome.behaviour).toBe("ask");
  expect(outcome.closed).toBe(true);
  expect(outcome.source).toBe("safety");
  expect(outcome.kind).toBe("sending");
  expect(outcome.reason).toBe(`${ALWAYS_ASK_REASON} ${ANCIENNE_ENTREE_RESTE}`);
  // La carte n'offre ni « Toujours autoriser » ni « Pour cette conversation ».
  expect(offersStandingRule({ policy: outcome })).toBe(false);
};

describe("une invitation Microsoft 365 est soumise à la personne à chaque fois", () => {
  test("par défaut, même quand la personne ne demande rien avant les modifications", async () => {
    expectAskedEveryTime(
      await decideAction({ ...open, candidate: invitation() }),
    );
  });

  test("même sans invités", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        candidate: invitation({
          subject: "Bloc de travail",
          start: "2026-12-08T09:00:00Z",
          end: "2026-12-08T10:00:00Z",
        }),
      }),
    );
  });

  test("même si l'outil était un jour déclaré en lecture", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        candidate: invitation(undefined, { effect: "read" }),
      }),
    );
  });

  test("malgré « Toujours autoriser » enregistré par la personne", async () => {
    for (const personal of [
      [rule("allow")],
      [
        rule("allow", {
          toolRef: "microsoft-365/create_event",
          kind: "sending",
        }),
      ],
      [rule("allow", { toolRef: "*", kind: null })],
    ]) {
      expectAskedEveryTime(
        await decideAction({ ...open, personal, candidate: invitation() }),
      );
    }
  });

  test("malgré « Autoriser pour cette conversation »", async () => {
    const candidate = invitation();
    expectAskedEveryTime(
      await decideAction({
        ...open,
        conversation: [grant(candidate)],
        candidate,
      }),
    );
  });

  test("malgré une règle d'équipe qui autorise", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        team: [teamRule("allow")],
        candidate: invitation(),
      }),
    );
  });

  test("malgré une règle « autorisé si demandé » et une relecture qui confirme la demande", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        personal: [rule("pre_approved")],
        model: permissiveReviewer,
        candidate: invitation(),
      }),
    );
  });

  test("malgré une relecture automatique qui laisse passer", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        autoReview: true,
        model: permissiveReviewer,
        candidate: invitation(),
      }),
    );
  });

  test("malgré un administrateur qui a ouvert les envois", async () => {
    expectAskedEveryTime(
      await decideAction({
        ...open,
        actionKinds: { sending: "open" },
        candidate: invitation(),
      }),
    );
  });

  /*
   * Escouade (#1006, revue de la PR 988) : par défaut, la catégorie fermée des envois décide avant
   * la règle d'invitation, et une autorisation n'y arrive jamais. Les envois ouverts, la règle
   * d'invitation décide seule : une autorisation enregistrée, de l'équipe, de la personne ou de la
   * conversation, ne passe pas avant elle.
   */
  test("malgré un administrateur qui a ouvert les envois et une autorisation enregistrée", async () => {
    const candidate = invitation();
    for (const saved of [
      { personal: [rule("allow")] },
      { personal: [rule("allow", { toolRef: "*", kind: null })] },
      { team: [teamRule("allow")] },
      { conversation: [grant(candidate)] },
    ])
      expectAskedEveryTime(
        await decideAction({
          ...open,
          ...saved,
          actionKinds: { sending: "open" },
          candidate,
        }),
      );
  });

  test("seule une décision plus stricte l'emporte : laisser l'action à la personne", async () => {
    const byRule = await decideAction({
      ...open,
      team: [teamRule("hand_off")],
      candidate: invitation(),
    });
    expect(byRule.behaviour).toBe("hand_off");

    const byKind = await decideAction({
      ...open,
      actionKinds: { sending: "hand_off" },
      candidate: invitation(),
    });
    expect(byKind.behaviour).toBe("hand_off");

    // Escouade : sans invités aussi, l'événement étant soumis comme un envoi.
    const byKindAlone = await decideAction({
      ...open,
      actionKinds: { sending: "hand_off" },
      candidate: invitation({
        subject: "Bloc de travail",
        start: "2026-12-08T09:00:00Z",
        end: "2026-12-08T10:00:00Z",
      }),
    });
    expect(byKindAlone.behaviour).toBe("hand_off");
  });
});

describe("la règle ne touche que l'invitation", () => {
  test("un brouillon ordinaire demande un accord ponctuel si la vigilance est active (#810)", async () => {
    const outcome = await decideAction({ ...open, candidate: draft() });
    expect(outcome.behaviour).toBe("allow");
    expect(outcome.closed).toBeUndefined();

    const asked = await decideAction({
      ...open,
      askBeforeChanges: true,
      candidate: draft(),
    });
    expect(asked.behaviour).toBe("ask");
    expect(asked.closed).toBeTrue();
    expect(offersStandingRule({ policy: asked })).toBe(false);
  });

  test("une lecture de la boîte n'est pas soumise", async () => {
    const outcome = await decideAction({
      ...open,
      candidate: draft({
        toolRef: "microsoft-365/read_mail",
        effect: "read",
        args: { messageId: "AAMk=" },
      }),
    });
    expect(outcome.behaviour).toBe("allow");
  });

  test("un outil du même nom chez un autre connecteur suit les règles ordinaires", async () => {
    const elsewhere = invitation(undefined, {
      toolRef: "composio-googlecalendar/create_event",
      scope: "composio-googlecalendar",
    });
    // Escouade (#177) : les envois demandent à chaque fois par défaut ; ouverts par
    // l'administrateur, ils suivent les règles ordinaires.
    const opened = await decideAction({
      ...open,
      actionKinds: { sending: "open" },
      personal: [rule("allow", { toolRef: "composio-googlecalendar/*" })],
      candidate: elsewhere,
    });
    expect(opened.behaviour).toBe("allow");
    expect(alwaysAsks(elsewhere)).toBeUndefined();
    // Par défaut, la phrase générique de la catégorie, pas celle de l'invitation.
    const byDefault = await decideAction({
      ...open,
      personal: [rule("allow", { toolRef: "composio-googlecalendar/*" })],
      candidate: elsewhere,
    });
    expect(byDefault).toMatchObject({
      behaviour: "ask",
      closed: true,
      kind: "sending",
      reason: "Sending something to other people asks you every time.",
    });
  });

  test("une référence sans connecteur ne correspond à rien", () => {
    expect(alwaysAsks({ toolRef: "create_event" })).toBeUndefined();
    expect(alwaysAsks({ toolRef: "/create_event" })).toBeUndefined();
    expect(
      alwaysAsks({ toolRef: "microsoft-365/create_events" }),
    ).toBeUndefined();
  });
});

/*
 * Escouade (#104) : avec des invités, l'invitation part chez eux dès sa création. Elle doit donc
 * tenir en entier sur la carte d'Escouade, qui coupe une liste au-delà de vingt éléments et un texte
 * au-delà de 2 000 caractères, alors que le connecteur admet cinquante adresses. Sinon elle est
 * refusée avant la carte.
 */
describe("une invitation que la carte couperait est refusée avant elle", () => {
  const entry = catalogueEntry("microsoft-365");
  const guests = (count: number) =>
    Array.from({ length: count }, (_, i) => `invite${i}@example.test`);
  const refusal = (args: Record<string, unknown>) =>
    notShownWholeRefusal(entry, "create_event", args);
  const base = {
    subject: "Point budget",
    start: "2026-12-08T09:00:00Z",
    end: "2026-12-08T09:30:00Z",
  };

  test("vingt invités passent, vingt et un sont refusés", () => {
    expect(refusal({ ...base, attendees: guests(20) })).toBeNull();
    expect(refusal({ ...base, attendees: guests(21) })).toContain(
      "Refused before asking the person: with attendees",
    );
  });

  test("avec des invités, un texte coupé ou masqué est refusé", () => {
    const attendees = guests(1);
    expect(
      refusal({ ...base, attendees, body: "x".repeat(APPROVAL_PREVIEW_CHARS) }),
    ).toBeNull();
    expect(
      refusal({
        ...base,
        attendees,
        body: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      }),
    ).not.toBeNull();
    expect(
      refusal({ ...base, attendees, body: "Accès : password=Printemps2026!" }),
    ).not.toBeNull();
  });

  test("sans invités, rien ne part chez personne : rien n'est refusé", () => {
    const body = "x".repeat(APPROVAL_PREVIEW_CHARS + 1);
    expect(refusal({ ...base, body })).toBeNull();
    expect(refusal({ ...base, attendees: [], body })).toBeNull();
    expect(refusal({ ...base, attendees: null, body })).toBeNull();
  });

  test("le brouillon n'est pas concerné", () => {
    expect(
      notShownWholeRefusal(entry, "create_draft", {
        to: guests(30),
        body: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      }),
    ).toBeNull();
  });
});
