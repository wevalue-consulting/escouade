// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#835, revue de la PR 833) : une touche sans ref que la carte a montrée sur la zone
 * « Message », autorisée par la personne, et que l'ordinateur n'a pas pressée parce que le focus avait
 * bougé (409, `FOCUS_MOVED` dans `agent-computer/src/focused-key.ts`). La personne le lit dans ses
 * mots, sur la ligne de l'étape et dans l'activité de l'ordinateur, jamais la consigne du collègue IA
 * (« Take a new snapshot … »).
 */
import { afterEach, expect, test } from "bun:test";
import { COMPUTER_FOCUS_MOVED } from "@openbot/shared/approval-outcomes";
import { browserStepDetails } from "../src/components/channels/browser-activity";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { outputOf } from "../src/lib/computers/activity";
import { setLocale } from "../src/lib/i18n";

const FR =
  "Non fait : l'élément où la touche devait être pressée n'avait plus le focus. Rien n'a été pressé.";
const EN =
  "Not done: the element the key was meant for no longer had the focus. Nothing was pressed.";

// La langue des tests hérités, que `tests/preload.ts` pose : les fichiers suivants l'attendent.
afterEach(() => setLocale("en"));

/** L'étape d'une touche, telle que la conversation la garde après la reprise de sa validation. */
function touche(result: string): Extract<VisibleChatItem, { kind: "tool" }> {
  return {
    kind: "tool",
    id: "touche-835",
    toolCall: {
      id: "touche-835",
      type: "function",
      function: { name: "computer_key", arguments: '{"key":"Enter"}' },
    },
    result,
  };
}

test("la ligne de l'étape dit que la touche n'a pas été pressée, dans la langue de la personne", () => {
  setLocale("fr");
  const details = browserStepDetails(touche(COMPUTER_FOCUS_MOVED));
  expect(details.failed).toBe(true);
  expect(details.reason).toBe(FR);

  setLocale("en");
  expect(browserStepDetails(touche(COMPUTER_FOCUS_MOVED)).reason).toBe(EN);
});

test("de même quand l'ordinateur répond 409 à la route, sans carte : le résultat en JSON", () => {
  const resultat = JSON.stringify({
    ok: false,
    reason: COMPUTER_FOCUS_MOVED,
    staleRefs: true,
  });
  setLocale("fr");
  expect(browserStepDetails(touche(resultat)).reason).toBe(FR);
  setLocale("en");
  expect(browserStepDetails(touche(resultat)).reason).toBe(EN);
});

test("l'activité de l'ordinateur dit la même phrase", () => {
  setLocale("fr");
  expect(
    outputOf({ ok: false, reason: COMPUTER_FOCUS_MOVED, staleRefs: true }),
  ).toBe(FR);
  setLocale("en");
  expect(
    outputOf({ ok: false, reason: COMPUTER_FOCUS_MOVED, staleRefs: true }),
  ).toBe(EN);
});
