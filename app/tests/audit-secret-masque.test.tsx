// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SECRET_HIDDEN_ON_CARD } from "@openbot/shared/approval-outcomes";
import {
  type AuditEvent,
  decisionDetails,
} from "@/components/audit/audit-cells";
import { setLocale } from "@/lib/i18n";

/**
 * Escouade (#482, suite de #232) : la colonne « Décision » du registre dit pourquoi un envoi a été
 * refusé avant sa carte, qui en aurait masqué un secret, dans les mots de la personne.
 *
 * Deux lignes portent ce refus, `refusal: "secret_hidden_on_card"` :
 * - `computer.action_refused`, pour un envoi par l'ordinateur des collègues IA
 *   (`server/src/computer/gateway.ts`). Elle garde pour raison la phrase écrite pour le collègue IA,
 *   que la colonne affichait telle quelle, en anglais ;
 * - `mcp.call_rejected`, pour un envoi par application connectée
 *   (`server/src/plugins/plugin-store/calls.ts`). Elle n'a pas de raison, et la colonne disait
 *   « Refusé » seul.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => setLocale("en"));
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const BOT = "bot-assistant";
const AT = new Date(Date.UTC(2026, 11, 8, 9, 0, 0)).toISOString();
const DECISION = {
  allowed: true,
  mode: "enforce",
  rule: "true",
  carriedOut: false,
};

/** Un envoi par l'ordinateur refusé avant sa carte, tel que `govern` l'écrit. */
const PAR_L_ORDINATEUR: AuditEvent = {
  id: "o1",
  actorUserId: "person",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "computer.action_refused",
  targetType: "computer",
  targetId: BOT,
  createdAt: AT,
  payload: {
    action: "computer_type",
    bot: BOT,
    actor: "person",
    page: "https://chat.example.org/room/equipe",
    ref: "e1",
    key: "Enter",
    element: { role: "textbox", name: "Message" },
    refusal: "secret_hidden_on_card",
    reason: SECRET_HIDDEN_ON_CARD,
    decision: DECISION,
  },
};

/** Un envoi par application connectée refusé avant sa carte, tel que `calls.ts` l'écrit. */
const PAR_UNE_APPLICATION: AuditEvent = {
  id: "m1",
  actorUserId: "person",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "mcp.call_rejected",
  targetType: "mcp_tool",
  targetId: "slack/post_message",
  createdAt: AT,
  payload: {
    bot: BOT,
    tool: "post_message",
    server: "slack",
    decision: DECISION,
    refusal: "secret_hidden_on_card",
  },
};

test("en français, les deux lignes disent le refus pour la personne, jamais la phrase du collègue IA", () => {
  setLocale("fr");
  for (const ligne of [PAR_L_ORDINATEUR, PAR_UNE_APPLICATION]) {
    // Administration, et une page que tout le monde ouvre.
    for (const lu of [decisionDetails(ligne), decisionDetails(ligne, false)]) {
      expect(lu).toContain(
        "Refusé sans carte de validation : elle aurait masqué ce qui ressemble à un mot de passe ou à une clé. Rien n'a été envoyé.",
      );
      expect(lu.join("\n")).not.toContain("Refused before asking the person");
    }
  }
});

test("en anglais, la même phrase pour la personne", () => {
  for (const ligne of [PAR_L_ORDINATEUR, PAR_UNE_APPLICATION]) {
    const lu = decisionDetails(ligne);
    expect(lu).toContain(
      "Refused without an approval card: it would have hidden something that looks like a password or a key. Nothing was sent.",
    );
    expect(lu.join("\n")).not.toContain("Refused before asking the person");
  }
});
