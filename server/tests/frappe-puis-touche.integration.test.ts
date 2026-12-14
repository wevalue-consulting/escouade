// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createComputerGateway } from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";
import type { SnapshotResult } from "../src/computer/schema";
import { createSnapshotStore } from "../src/computer/snapshot-store";
import { createDatabase } from "../src/db/client";
import { computerSnapshot } from "../src/db/schema";
import { approvalRequests } from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#834, relevé par la revue de la PR 833) : une frappe par ref dans la zone « Message »,
 * puis Entrée sans ref, sur deux réplicas qui ne partagent que Postgres, devant la vraie porte des
 * validations et ses réglages par défaut.
 *
 * L'instantané marquait « Rechercher » au focus. Le réplica A tape dans « Message » par sa ref ; le
 * réplica B reçoit Entrée sans ref. B jugeait la touche sur « Rechercher » : ni catégorie ni carte, et
 * le message partait. La frappe note maintenant le focus sur la ligne de l'instantané, que B lit : la
 * touche est un envoi, la porte demande, et rien ne part sans la conversation où demander. Une
 * frappe dans « Objet » suivie d'Entrée reste une touche ordinaire.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `frappe-touche-${randomUUID()}`;
const owner = `${prefix}-personne`;
const botId = `${prefix}-bot`;
const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
const reached: string[] = [];
const rows: AuditEventInput[] = [];

const SNAPSHOT: SnapshotResult = {
  snapshotId: 7,
  url: "https://chat.example.org/room/equipe",
  title: "Équipe",
  truncated: false,
  elements: [
    { ref: "e1", role: "textbox", name: "Message" },
    { ref: "e2", role: "textbox", name: "Objet" },
    {
      ref: "e7",
      role: "textbox",
      name: "Rechercher un message",
      focused: true,
    },
  ],
};

/** Un réplica : sa passerelle et ses routes, qui ne partagent avec l'autre que la base. */
function replica() {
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
    snapshots: createSnapshotStore(database),
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/snapshot") return Response.json(SNAPSHOT);
      reached.push(
        `${path} ${typeof init?.body === "string" ? init.body : ""}`.trim(),
      );
      return Response.json({
        action: path.slice(1),
        url: SNAPSHOT.url,
        elapsedMs: 1,
      });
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
  return (path: string, body?: unknown) =>
    app.request(`http://openbot.test/${botId}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

const a = replica();
const b = replica();

const forget = () =>
  database
    .delete(computerSnapshot)
    .where(like(computerSnapshot.computerId, `%${prefix}%`));

beforeEach(async () => {
  if (
    (await database.select().from(users).where(eq(users.id, owner))).length ===
    0
  )
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@x.test` });
  await forget();
  // Le réplica A prend l'instantané : « Rechercher » a le focus.
  expect((await a("/snapshot")).status).toBe(200);
  reached.length = 0;
  rows.length = 0;
});

afterAll(async () => {
  await forget();
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.$client.close();
});

describe("une frappe sur un réplica, Entrée sans ref sur l'autre (#834)", () => {
  test("frappe dans « Message » : Entrée sans ref est un envoi, la porte demande, et rien ne part", async () => {
    const typed = await a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 834 est en ligne.",
    });
    expect(typed.status).toBe(200);
    expect(reached).toHaveLength(1);
    expect(reached[0]).toStartWith("/type ");

    const pressed = await b("/key", { key: "Enter" });
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({
      needsConversation: true,
      notPerformed: true,
    });
    expect(reached).toHaveLength(1);
    expect(await approvals.list(owner)).toEqual([]);
  });

  test("frappe dans « Objet » : Entrée sans ref reste une touche ordinaire, et part sans vérification", async () => {
    const typed = await a("/type", {
      ref: "e2",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Compte rendu",
    });
    expect(typed.status).toBe(200);

    const pressed = await b("/key", { key: "Enter" });
    expect(pressed.status).toBe(200);
    expect(reached.at(-1)).toBe('/key {"key":"Enter"}');
    expect(rows.at(-1)?.payload).toMatchObject({
      action: "computer_key",
      ref: null,
    });
  });

  test("sans frappe, Entrée sans ref se juge sur « Rechercher », comme avant : elle part sans carte", async () => {
    const pressed = await b("/key", { key: "Enter" });
    expect(pressed.status).toBe(200);
    expect(reached).toEqual(['/key {"key":"Enter"}']);
  });
});
