// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, expect, test } from "bun:test";
import { GRIST_UPDATE, GRIST_WRITE_REASON } from "@openbot/shared/grist-update";
import { setLocale } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";

afterEach(() => setLocale("en"));

test.each([
  ["fr", "Vous avez déjà refusé cette action dans cette conversation. "],
  ["en", "You already denied this action in this conversation. "],
] as const)(
  "une carte déjà refusée le dit d'abord, puis garde sa raison (%s, #2207)",
  (langue, phrase) => {
    setLocale(langue);
    for (const [policy, action] of [
      [{ reason: "Une raison.", reasonId: "task_asks" }, undefined],
      [{ reason: GRIST_WRITE_REASON }, { toolRef: GRIST_UPDATE }],
      [{ reason: "Une raison libre." }, undefined],
    ] as const) {
      const sans = approvalReasonForPerson(policy, action);
      expect(sans).not.toContain(phrase);
      expect(
        approvalReasonForPerson({ ...policy, dejaRefusee: true }, action),
      ).toBe(`${phrase}${sans}`);
    }
  },
);
