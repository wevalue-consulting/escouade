// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createComputerGateway } from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";
import type { SnapshotResult } from "../src/computer/schema";
import { createDatabase } from "../src/db/client";
import { approvalRequests } from "../src/db/schema/approvals";
import { auditEvents, users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#721, suite de #482) : une frappe envoyée sans conversation, par la route directe de
 * l'ordinateur (`/api/computers/:botId/type`), devant la vraie porte des validations, sa vraie
 * politique et ses réglages par défaut.
 *
 * Le navigateur prend cette route quand il n'a pas de conversation à joindre. La porte n'y recevait
 * que la cible et la touche, ni le texte ni `submit` : une frappe suivie d'Entrée dans une zone de
 * message n'y était pas un envoi, et la catégorie des envois, qui demande par défaut (#177), ne la
 * voyait pas. Elle partait selon les règles seules. Elle reçoit maintenant l'action telle qu'elle est
 * arrivée : l'envoi est reconnu, la porte demande, et rien ne part sans la conversation où demander.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `sans-conversation-${randomUUID()}`;
const owner = `${prefix}-personne`;
const botId = `${prefix}-bot`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const reached: string[] = [];
const rows: AuditEventInput[] = [];

const SNAPSHOT: SnapshotResult = {
  snapshotId: 7,
  url: "https://chat.example.org/room/equipe",
  title: "Équipe",
  truncated: false,
  elements: [{ ref: "e1", role: "textbox", name: "Message" }],
};

const gateway = createComputerGateway({
  provider: {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    list: async () => [],
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
  },
  auditStore: { insert: async (event) => void rows.push(event) },
  policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  approvalGate: (candidate) => service.gate(candidate),
  fetchImpl: (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    reached.push(
      `${path} ${typeof init?.body === "string" ? init.body : ""}`.trim(),
    );
    return Response.json({ action: "type", url: SNAPSHOT.url, elapsedMs: 1 });
  }) as unknown as typeof fetch,
});

const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: owner,
    email: `${owner}@example.test`,
    role: "user",
  });
  await next();
};
const app = createComputerRoutes(
  gateway,
  {} as PolicyStore,
  asOwner,
  async () => true,
);
const post = (path: string, body?: unknown) =>
  app.request(`http://openbot.test/${botId}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  await database.insert(users).values({ id: owner, email: `${owner}@x.test` });
  expect((await post("/snapshot")).status).toBe(200);
});

afterAll(async () => {
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(auditEvents).where(eq(auditEvents.actorUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.$client.close();
});

describe("une frappe sans conversation, devant la vraie porte (#721)", () => {
  test("suivie d'Entrée dans une zone de message, elle est un envoi : la porte demande, rien n'est tapé et aucune carte ne s'ouvre", async () => {
    reached.length = 0;
    const response = await post("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 721 est en ligne.",
      submit: true,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      needsConversation: true,
      notPerformed: true,
    });
    expect(reached).toEqual([]);
    // Aucune carte : sans conversation, il n'y a nulle part où la montrer ni où reprendre.
    expect(await store.list(owner)).toEqual([]);
  });

  test("sans Entrée et sans secret, elle n'est pas un envoi : elle est tapée comme avant", async () => {
    reached.length = 0;
    const response = await post("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Brouillon 721",
      submit: false,
    });

    expect(response.status).toBe(200);
    expect(reached).toHaveLength(1);
    expect(reached[0]).toStartWith("/type ");
    expect(reached[0]).toContain("Brouillon 721");
  });

  test("qui cache un secret, elle est refusée avant la porte, avec ou sans Entrée : rien n'est tapé", async () => {
    for (const submit of [true, false]) {
      reached.length = 0;
      rows.length = 0;
      const response = await post("/type", {
        ref: "e1",
        snapshotId: SNAPSHOT.snapshotId,
        text: "Accès : password=zz721integration",
        submit,
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: SECRET_HIDDEN_ON_CARD,
      });
      expect(reached).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_type",
        refusal: "secret_hidden_on_card",
      });
      expect(JSON.stringify(rows)).not.toContain("zz721");
    }
    expect(await store.list(owner)).toEqual([]);
  });
});
