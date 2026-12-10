// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  ALREADY_WAITING,
  CUT_ON_CARD,
  DECLINED_BY_PERSON,
  NOT_RUN_WHILE_WAITING,
  SECRET_HIDDEN_ON_CARD,
} from "@openbot/shared/approval-outcomes";
import { browserStepDetails } from "../src/components/channels/browser-activity";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { failedComputerCall } from "../src/lib/computers/call";

/**
 * Escouade (#722) : un refus de la porte des validations, pour une action de l'ordinateur des
 * collègues IA, reconnu à sa phrase quel que soit le code de la réponse.
 *
 * La route des validations (`POST /api/approvals/computer/:botId`), que prend chaque changement, le
 * rend en 400 avec le code générique (`approvalErrorBody`, server/src/approvals/routes.ts) ; la route
 * directe de l'ordinateur, en 403. `failedComputerCall` ne marquait refusé que le 403 : le refus de la
 * route des validations se dessinait comme un échec, sans que la personne le sache refusé. Le dessin
 * dans la conversation est éprouvé de bout en bout par `computer-activity-conversation.test.tsx`.
 */

/** The body the approval route answers a gate refusal with: the Bot's sentence, and the generic code. */
const refusedWith = (sentence: string) => ({
  error: sentence,
  code: "request.invalid",
  params: {},
});

test("a gate refusal from the approval route is a refusal, whatever its status, and the Bot still reads its sentence", () => {
  for (const sentence of [
    SECRET_HIDDEN_ON_CARD,
    CUT_ON_CARD,
    ALREADY_WAITING,
    DECLINED_BY_PERSON,
  ]) {
    const outcome = failedComputerCall(400, refusedWith(sentence));
    expect(outcome).toMatchObject({
      ok: false,
      reason: sentence,
      refused: true,
      rule: null,
    });
    // The direct computer route answers the same refusal with 403, and it reads the same.
    expect(failedComputerCall(403, refusedWith(sentence))).toMatchObject({
      ok: false,
      reason: sentence,
      refused: true,
    });
  }
});

test("an equivalent action the person declined reads as their refusal, and only that one", () => {
  expect(
    failedComputerCall(400, refusedWith(DECLINED_BY_PERSON)).declined,
  ).toBe(true);
  for (const sentence of [SECRET_HIDDEN_ON_CARD, CUT_ON_CARD, ALREADY_WAITING])
    expect(failedComputerCall(400, refusedWith(sentence))).not.toHaveProperty(
      "declined",
    );
});

test("any other answer of the approval route stays a failure: a request that does not match, a sentence that only starts like a refusal, a text that quotes one, no sentence at all", () => {
  for (const body of [
    refusedWith(
      "The action does not match an unanswered tool call in this conversation.",
    ),
    refusedWith(SECRET_HIDDEN_ON_CARD.slice(0, 80)),
    refusedWith(NOT_RUN_WHILE_WAITING),
    {
      error: "The approved action returned no result.",
      code: "request.failed",
    },
    null,
  ]) {
    const outcome = failedComputerCall(400, body);
    expect(outcome.ok).toBe(false);
    expect(outcome).not.toHaveProperty("refused");
    expect(outcome).not.toHaveProperty("declined");
    expect(failedComputerCall(500, body)).not.toHaveProperty("refused");
  }
  /*
   * A text that only quotes a gate sentence, in its middle or at its start, is not the gate's refusal:
   * the action may have taken place. Neither refused, nor the person's refusal, whatever the status.
   */
  for (const quoting of [
    `Error: ${DECLINED_BY_PERSON}`,
    `${SECRET_HIDDEN_ON_CARD} From the page.`,
  ])
    for (const status of [400, 500]) {
      const outcome = failedComputerCall(status, refusedWith(quoting));
      expect(outcome).toMatchObject({ ok: false, reason: quoting });
      expect(outcome).not.toHaveProperty("refused");
      expect(outcome).not.toHaveProperty("declined");
    }
  // A boundary's 403 is still a refusal, with its rule.
  expect(
    failedComputerCall(403, { error: "Site blocked", rule: "no-shops" }),
  ).toMatchObject({ refused: true, rule: "no-shops" });
});

function step(
  name: string,
  result: string,
): Extract<VisibleChatItem, { kind: "tool" }> {
  return {
    kind: "tool",
    id: `${name}-step`,
    toolCall: {
      id: `${name}-step`,
      type: "function",
      function: { name, arguments: '{"ref":"e12","snapshotId":3}' },
    },
    result,
  };
}

test("a browser step refused at the gate is drawn as refused in the transcript, with the person's sentence and never the Bot's", () => {
  const refused = browserStepDetails(
    step(
      "computer_type",
      JSON.stringify(
        failedComputerCall(400, refusedWith(SECRET_HIDDEN_ON_CARD)),
      ),
    ),
  );
  expect(refused).toMatchObject({
    failed: true,
    refused: true,
    reason:
      "Refused without an approval card: it would have hidden something that looks like a password or a key. Nothing was sent.",
  });
  // The same answer written by the server as a sentence, after a decision, is a refusal too.
  expect(
    browserStepDetails(step("computer_click", DECLINED_BY_PERSON)),
  ).toMatchObject({ refused: true, reason: "You declined it." });
  // A step not run, or one that did not work, is not a refusal.
  expect(
    browserStepDetails(step("computer_click", NOT_RUN_WHILE_WAITING)).refused,
  ).toBe(false);
  expect(
    browserStepDetails(
      step("computer_click", '{"ok":false,"reason":"Not on the page."}'),
    ),
  ).toMatchObject({ failed: true, refused: false, reason: "Not on the page." });
});
