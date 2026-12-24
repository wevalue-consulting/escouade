// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#751, suite de #485) : la boîte des validations marque un envoi que la porte reconnaît
 * (`recognizedSend`), pour que la carte de la conversation montre ses destinataires et son contenu même
 * quand l'administrateur a rouvert sa catégorie et qu'elle offre une réponse permanente. L'interface ne
 * peut pas le reconnaître elle-même : la porte seule sait classer une action. Ce que la carte dessine
 * est prouvé dans `app/tests/approval-closed-card-details.test.tsx`.
 */
import { expect, test } from "bun:test";
import { createApprovalService } from "../src/approvals/service";
import type { ApprovalRecord, ApprovalStore } from "../src/approvals/types";

const OWNER = "personne-751";

/** Une demande ouverte sous une catégorie rouverte : elle demande, sans être fermée. */
const demande = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  decision: ApprovalRecord["decision"] = null,
): ApprovalRecord =>
  ({
    id,
    ownerUserId: OWNER,
    action: {
      actorId: OWNER,
      botId: "bot-751",
      toolRef,
      effect: "write",
      scope: toolRef.split("/")[0],
      args,
      target: null,
      runId: `run-${id}`,
      threadId: `fil-${id}`,
      toolCallId: `appel-${id}`,
      actionDigest: `empreinte-${id}`,
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        reason: "This sends something to other people.",
      },
    },
    status: decision ? "completed" : "pending",
    decision,
    result: null,
    createdAt: new Date("2026-12-24T10:00:00Z"),
    decidedAt: null,
    consumedAt: null,
    completedAt: null,
  }) as unknown as ApprovalRecord;

test("la boîte marque un envoi reconnu qui attend, et rien d'autre (#751)", async () => {
  const demandes = [
    demande("envoi", "slack/send_message", { text: "Bonjour" }),
    // Il garde la carte d'un paiement, et reste un envoi (#808).
    demande("remboursement", "gmail/send_email", {
      to: ["lea@atlas.test"],
      body: "Payment refund",
    }),
    demande("fiche", "crm/update_contact", { note: "À rappeler" }),
    demande("decidee", "slack/send_message", { text: "Bonjour" }, "allow_once"),
  ];
  const service = createApprovalService({
    enabled: async () => true,
    list: async () => demandes,
    rules: async () => [],
  } as unknown as ApprovalStore);
  const { requests } = await service.inbox(OWNER);
  expect(requests.map(({ id, action }) => [id, action.recognizedSend])).toEqual(
    [
      ["envoi", true],
      ["remboursement", true],
      ["fiche", undefined],
      ["decidee", undefined],
    ],
  );
});
