// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { actionFaite } from "../src/approvals/resume-sweep";
import type { ApprovalResult } from "../src/approvals/types";
import { botSeat } from "../src/computer/computer-key";
import {
  ComputerStillStartingError,
  createComputerGateway,
} from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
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
  const action = { effect: "write", toolRef: "messagerie/send_mail" };
  expect(actionFaite({ consumedAt, result, action })).toBe(faite);
  // Jamais partie, ou l'accord de partager une réponse : pas une action faite.
  expect(actionFaite({ consumedAt: null, result, action })).toBe(false);
  expect(
    actionFaite({
      consumedAt,
      result,
      action: { ...action, effect: PRIVATE_SHARE_EFFECT },
    }),
  ).toBe(false);
});

const parLOrdinateur = (content: string) =>
  actionFaite({
    consumedAt: new Date(),
    result: { content },
    action: { effect: "write", toolRef: "computer_run_command" },
  });

test.each<[string, unknown, boolean]>([
  ["une page ouverte", { ok: true, title: "Accueil" }, true],
  ["une commande réussie", { ok: true, exitCode: 0, timedOut: false }, true],
  ["une commande en échec", { ok: true, exitCode: 1, timedOut: false }, false],
  [
    "une commande arrêtée au délai",
    { ok: true, exitCode: 0, timedOut: true },
    false,
  ],
  ["une personne a la main", { ok: false, notPerformed: true }, false],
  ["un résultat vide", null, false],
])("l'ordinateur : %s", (_nom, rendu, faite) => {
  expect(parLOrdinateur(JSON.stringify(rendu))).toBe(faite);
});

test("l'ordinateur : un résultat illisible n'est pas une action faite", () => {
  expect(parLOrdinateur("ok: true")).toBe(false);
});

test("l'ordinateur démarre encore : ce que rend son outil n'est pas une action faite", async () => {
  const outils = createHeadlessComputerTools({
    gateway: createComputerGateway({
      provider: {
        name: "test",
        isolation: "per-person",
        locate: async () => {
          throw new ComputerStillStartingError();
        },
        status: async ({ botId }) => ({ botId, state: "starting" }),
        list: async () => [],
        stop: async () => ({ wasRunning: false }),
        reset: async () => ({ cleared: false }),
      },
      auditStore: { insert: async () => {} },
      policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
    }),
    seat: botSeat("bot"),
    actor: { id: "owner", userId: "owner" },
  });
  const commande = outils.find(
    ({ definition }) => definition.name === "computer_run_command",
  );
  if (!commande) throw new Error("L'outil manque.");
  const rendu = await commande.execute(
    { command: "ls" },
    { toolCallId: "appel", signal: new AbortController().signal },
  );
  expect(rendu).toMatchObject({ notPerformed: true });
  expect(parLOrdinateur(JSON.stringify(rendu))).toBe(false);
});
