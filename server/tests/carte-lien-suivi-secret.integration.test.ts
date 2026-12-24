// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction, withApprovalContext } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { approvalRequests } from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#972, suite de #819) : le secret d'une adresse suivie est masqué dans ce que le
 * navigateur reçoit de la carte (`publicApproval`, approvals/service.ts), par `GET /api/approvals`.
 *
 * En vrai, une telle navigation est refusée avant la carte (#794, `SECRET_HIDDEN_ON_CARD` dans
 * computer/gateway.ts). Le test contourne ce refus : il enregistre la demande dans le magasin, sans
 * passer par la passerelle. Le masque tient donc seul, si ce refus change un jour.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const owner = `lien-suivi-secret-${randomUUID()}`;
const store = createApprovalStore(database);
const routes = createApprovalRoutes(
  createApprovalService(store),
  async (context, next) => {
    context.set("actor", {
      id: owner,
      email: `${owner}@example.test`,
      role: "user",
    });
    await next();
  },
);

const SECRET = "zq81x9t4kd02";
const CLIC = { ref: "e7", snapshotId: 3 };

/** La carte d'un lien suivi vers cette adresse, telle que `GET /api/approvals` la rend. */
async function carte(pageUrl: string) {
  const toolCallId = randomUUID();
  await withApprovalContext(
    {
      runId: randomUUID(),
      threadId: `${owner}-fil`,
      toolCallId,
      toolName: "computer_click",
      args: CLIC,
      messages: [{ id: "u1", role: "user" as const, content: "Suis le lien." }],
      state: {},
      context: [],
      forwardedProps: {},
    },
    () =>
      store.open(
        approvalAction({
          actorId: owner,
          botId: `${owner}-collegue`,
          toolRef: "computer_navigate",
          effect: "read",
          scope: "achats.example.test",
          args: CLIC,
          target: {
            pageUrl,
            element: { ref: "e7", role: "link", name: "PO 102", type: "" },
            snapshotId: 3,
          },
        }),
      ),
  );
  const response = await routes.request("/");
  expect(response.status).toBe(200);
  const texte = await response.text();
  const { requests } = JSON.parse(texte) as {
    requests: {
      action: { toolCallId: string; target?: { pageUrl?: string } };
    }[];
  };
  const demande = requests.find(
    (request) => request.action.toolCallId === toolCallId,
  );
  if (!demande) throw new Error("La demande n'est pas dans la boîte.");
  return { pageUrl: demande.action.target?.pageUrl, texte };
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});

afterAll(async () => {
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

test("le secret de l'adresse d'un lien suivi n'arrive pas au navigateur, et le reste de l'adresse si", async () => {
  const { pageUrl, texte } = await carte(
    `https://achats.example.test/sortie?token=${SECRET}`,
  );
  expect(pageUrl).toBe(
    "https://achats.example.test/sortie?token=[private value]",
  );
  expect(texte).not.toContain(SECRET);
});

test("une adresse sans secret arrive telle quelle, même au-delà de 2 000 caractères", async () => {
  const adresse = `https://achats.example.test/commandes/102?suite=${"a".repeat(2500)}`;
  expect((await carte(adresse)).pageUrl).toBe(adresse);
});
