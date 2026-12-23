// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { actionFaite } from "../src/approvals/resume-sweep";
import type { ApprovalResult } from "../src/approvals/types";
import { vendorAnswer } from "../src/plugins/tools";
import { PRIVATE_SHARE_EFFECT } from "../src/proactive/private-share";

/* Escouade (#1873) : tout un groupe lit « L'action validée a été faite » : au moindre doute, non. */
const courriel = (outcome: NonNullable<ApprovalResult["mail"]>["outcome"]) => ({
  content: "Envoyé.",
  mail: { outcome, accepted: [], rejected: [] },
});

test.each<[string, ApprovalResult | null, boolean]>([
  ["un résultat", { content: "Envoyé." }, true],
  ["un courriel accepté", courriel("accepted"), true],
  ["un courriel parti à une partie", courriel("partial"), false],
  ["un courriel sans réponse", courriel("uncertain"), false],
  [
    "une écriture Grist vérifiée",
    { content: "Écrit.", gristUpdate: "confirmed" },
    true,
  ],
  [
    "une écriture Grist non vérifiée",
    { content: "Écrit.", gristUpdate: "uncertain" },
    false,
  ],
  [
    "un ajout Grist vérifié",
    { content: "Ajouté.", gristAdd: "confirmed" },
    true,
  ],
  [
    "un ajout Grist non vérifié",
    { content: "Ajouté.", gristAdd: "uncertain" },
    false,
  ],
  [
    "une erreur que le connecteur rend comme un texte",
    { content: vendorAnswer({ text: "550 refusé", isError: true }) },
    false,
  ],
  ["une erreur", { content: "Non.", error: "Non." }, false],
  ["aucun résultat enregistré", null, false],
])("%s", (_nom, result, faite) => {
  const consumedAt = new Date();
  const action = { effect: "write" };
  expect(actionFaite({ consumedAt, result, action })).toBe(faite);
  // Jamais partie, ou l'accord de partager une réponse : pas une action faite.
  expect(actionFaite({ consumedAt: null, result, action })).toBe(false);
  expect(
    actionFaite({
      consumedAt,
      result,
      action: { effect: PRIVATE_SHARE_EFFECT },
    }),
  ).toBe(false);
});
