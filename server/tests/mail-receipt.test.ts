// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import {
  mailOf,
  notSentMail,
  reviewedMail,
  smtpReceipt,
  uncertainMail,
} from "../src/approvals/mail";
import { type ApprovalRecord, approvalAction } from "../src/approvals/types";

const a = "Idriss@ministere.test";
const b = "idriss@ministere.test";
const c = "idriss+comite@ministere.test";

test("la partie locale reste exacte, même si le domaine est normalisé et une adresse répétée", () => {
  const original = "Idriss@MINISTERE.TEST";
  expect(smtpReceipt([original, a, b, c], [a, c], [b])).toEqual({
    outcome: "partial",
    accepted: [original, c],
    rejected: [b],
  });
});

test("une adresse absente, inattendue ou en conflit ne vaut jamais confirmation", () => {
  for (const [yes, no] of [
    [[a, b], undefined],
    [undefined, [a, b]],
    [[a], []],
    [[], []],
    [[a, b], [a]],
    [[a, b, b], []],
    [[a, c], [b]],
    [[a, {}], [b]],
  ])
    expect(smtpReceipt([a, b], yes, no)).toEqual(uncertainMail());
});

test("seuls les destinataires visibles de la carte consommée ont un reçu", () => {
  const args = { to: [a], cc: [b] };
  const mail = smtpReceipt([a, b], [a], [b]);
  const request: ApprovalRecord = {
    id: "card",
    ownerUserId: "owner",
    status: "completed",
    decision: "allow_once",
    consumedAt: new Date(),
    createdAt: new Date(),
    decidedAt: new Date(),
    completedAt: new Date(),
    action: approvalAction({
      actorId: "owner",
      botId: "bot",
      toolRef: "messagerie/send_mail",
      effect: "write",
      scope: "messagerie",
      args,
      continuation: {
        runId: "run",
        threadId: "thread",
        toolCallId: "call",
        toolName: "mcp__messagerie__send_mail",
        args,
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    }),
    result: { content: "réponse", mail },
  };
  expect(reviewedMail(request, args)).toEqual(mail);
  expect(reviewedMail(request, { ...args, cc: ["[private value]"] })).toEqual(
    uncertainMail(),
  );
  expect(
    reviewedMail({ ...request, ownerUserId: "other" }, args),
  ).toBeUndefined();
  expect(reviewedMail({ ...request, consumedAt: null }, args)).toBeUndefined();
  expect(
    reviewedMail(
      { ...request, action: { ...request.action, threadId: "other" } },
      args,
    ),
  ).toBeUndefined();
  expect(
    reviewedMail(
      { ...request, result: { content: JSON.stringify(mail) } },
      args,
    ),
  ).toBeUndefined();
  expect(mailOf({ mail })).toBeUndefined();

  const refused = { content: "refus", error: "refus", mail: notSentMail() };
  expect(
    reviewedMail({ ...request, result: refused, consumedAt: null }, args),
  ).toEqual(notSentMail());
  expect(
    reviewedMail(
      {
        ...request,
        result: { content: "refus", error: "refus" },
        consumedAt: null,
      },
      args,
    ),
  ).toBeUndefined();
  expect(
    reviewedMail(
      { ...request, result: { ...refused, error: OUTCOME_UNKNOWN } },
      args,
    ),
  ).toEqual(uncertainMail());
  expect(
    reviewedMail(
      {
        ...request,
        result: { ...refused, mail: { ...notSentMail(), accepted: [a] } },
      },
      args,
    ),
  ).toEqual(uncertainMail());
});
