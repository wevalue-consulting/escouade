// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#232, point 2, tranché le 7 décembre 2026) : la carte d'un envoi que la porte des
 * validations reconnaît. Elle ne masque jamais un secret (l'appel est refusé avant elle, dans
 * plugins/plugin-store/calls.ts, voir `tasks-connected-apps.integration.test.ts`) et montre ses textes
 * en entier dans Escouade. Slack et Teams gardent leur limite.
 */
import { describe, expect, test } from "bun:test";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import { recognizedSend } from "../src/approvals/policy";
import {
  approvalPreview,
  hidesSecret,
  shownWhole,
  WHOLE_TEXT_LIMITS,
} from "../src/approvals/types";
import { shownWholeInChat } from "../src/delivery/opentag";

const candidate = (toolRef: string, args: Record<string, unknown>) => ({
  actorId: "owner",
  botId: "bot",
  toolRef,
  effect: "write" as const,
  scope: "slack",
  args,
});

describe("la carte d'un envoi reconnu", () => {
  test("hidesSecret voit un secret où qu'il soit, et rien d'autre", () => {
    expect(hidesSecret({ text: "Access: password=hunter2" })).toBe(true);
    expect(hidesSecret({ text: "token: zz232" })).toBe(true);
    expect(hidesSecret({ text: "Bearer zz232" })).toBe(true);
    expect(hidesSecret({ text: "ok", api_token: "zz232" })).toBe(true);
    // Au-delà de la coupe à 2 000 caractères, et au-delà de quatre niveaux.
    expect(hidesSecret({ text: `${"a".repeat(2500)} password=zz` })).toBe(true);
    expect(
      hidesSecret({ a: [{ b: [{ c: [{ text: "secret=zz232" }] }] }] }),
    ).toBe(true);
    // Un texte long, beaucoup de champs ou une imbrication profonde ne cachent aucun secret.
    expect(hidesSecret({ text: "a".repeat(5000) })).toBe(false);
    expect(
      hidesSecret(
        Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => [`f${i}`, "x"]),
        ),
      ),
    ).toBe(false);
    expect(hidesSecret({ a: [{ b: [{ c: [{ text: "profond" }] }] }] })).toBe(
      false,
    );
    expect(hidesSecret({ text: "le token expire demain" })).toBe(false);
  });

  test("l'aperçu d'un envoi reconnu montre un texte long en entier, et masque toujours un secret", () => {
    const long = `${"a".repeat(4000)}fin`;
    expect(approvalPreview({ text: long }, 0, WHOLE_TEXT_LIMITS)).toEqual({
      text: long,
    });
    expect(
      approvalPreview({ text: "password=zz232" }, 0, WHOLE_TEXT_LIMITS),
    ).toEqual({ text: "password=[private value]" });
    // L'aperçu ordinaire coupe toujours, et `shownWhole` le sait.
    expect(approvalPreview({ text: long })).not.toEqual({ text: long });
    expect(shownWhole({ text: long })).toBe(false);
  });

  test("Slack et Teams gardent leur limite : un envoi long ne s'y montre pas en entier", () => {
    expect(shownWholeInChat({ text: "a".repeat(2500) })).toBe(false);
    expect(shownWholeInChat({ text: "a".repeat(301) })).toBe(false);
    expect(shownWholeInChat({ text: "Court." })).toBe(true);
  });

  test("recognizedSend nomme un envoi, un partage, une publication ou un identifiant, et rien d'autre", () => {
    expect(
      recognizedSend(candidate("slack/send_message", { text: "Bonjour" })),
    ).toBe("sending");
    expect(
      recognizedSend(
        candidate("crm/update_contact", { note: "api_key=zz232" }),
      ),
    ).toBe("credentials");
    expect(
      recognizedSend(candidate("notion/delete_page", { id: "p-1" })),
    ).toBeUndefined();
    expect(
      recognizedSend({
        ...candidate("slack/send_message", { text: "Bonjour" }),
        effect: "read",
      }),
    ).toBeUndefined();
  });

  test("le refus dit pourquoi et quoi faire, sans rien promettre d'autre", () => {
    expect(SECRET_HIDDEN_ON_CARD).toStartWith(
      "Refused before asking the person",
    );
    expect(SECRET_HIDDEN_ON_CARD).toContain("Nothing was sent");
    expect(SECRET_HIDDEN_ON_CARD).toContain("Leave such values out");
    expect(SECRET_HIDDEN_ON_CARD).toContain("do it themselves");
  });
});
