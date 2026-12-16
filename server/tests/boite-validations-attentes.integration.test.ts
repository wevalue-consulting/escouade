// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import {
  createApprovalStore,
  INBOX_PENDING_LIMIT,
  INBOX_RECENT_LIMIT,
} from "../src/approvals/store";
import { type ApprovalCandidate, approvalAction } from "../src/approvals/types";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { approvalRequests, users } from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * #1692. Une carte de validation laissée en attente dans une conversation, puis retrouvée quand la
 * personne y revient, même après cent autres demandes ouvertes et traitées ailleurs. La boîte des
 * validations ne rendait que les cent dernières demandes : la carte disparaissait du fil et de la
 * page Validations, et le tour restait suspendu sans que personne puisse répondre.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const owner = `boite-attentes-${randomUUID()}`;
const store = createApprovalStore(database);
const ouvertes: string[] = [];

beforeAll(async () => {
  await database.insert(users).values({ id: owner, email: `${owner}@x.test` });
  await store.setEnabled(owner, true);
});

afterAll(async () => {
  if (ouvertes.length)
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, ouvertes),
        ),
      );
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

function demande(threadId: string, path: string): ApprovalCandidate {
  const toolCallId = randomUUID();
  const args = { path, contents: "compte rendu" };
  return {
    actorId: owner,
    botId: "assistant-general",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "project",
    args,
    target: { filePath: `project/${path}` },
    continuation: {
      runId: randomUUID(),
      threadId,
      toolCallId,
      toolName: "computer_write_file",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
}

const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", { id: owner, email: `${owner}@x.test`, role: "user" });
  await next();
};

test("#1692 : la carte laissée en attente la veille reste dans la boîte après cent autres demandes traitées", async () => {
  const filDeLaVeille = `fil-${randomUUID()}`;
  // La veille, dans la même conversation : une demande refusée, puis une laissée en attente.
  const refusee = await store.open(
    approvalAction(demande(filDeLaVeille, "brouillon.txt")),
  );
  ouvertes.push(refusee.id);
  await store.decide(owner, refusee.id, "deny");
  const enAttente = await store.open(
    approvalAction(demande(filDeLaVeille, "compte-rendu.txt")),
  );
  ouvertes.push(enAttente.id);
  await database
    .update(approvalRequests)
    .set({ createdAt: sql`now() - interval '1 day 1 minute'` })
    .where(eq(approvalRequests.id, refusee.id));
  await database
    .update(approvalRequests)
    .set({ createdAt: sql`now() - interval '1 day'` })
    .where(eq(approvalRequests.id, enAttente.id));
  // Le lendemain, cent autres demandes, ouvertes et refusées dans d'autres conversations.
  for (let index = 0; index < 100; index += 1) {
    const autre = await store.open(
      approvalAction(demande(`fil-${randomUUID()}`, `note-${index}.txt`)),
    );
    ouvertes.push(autre.id);
    await store.decide(owner, autre.id, "deny");
  }
  const routes = createApprovalRoutes(
    createApprovalService(createApprovalStore(database)),
    asOwner,
  );
  const response = await routes.request("/");
  expect(response.status).toBe(200);
  const boite = (await response.json()) as {
    requests: { id: string; status: string; action: { threadId: string } }[];
  };
  const retrouvee = boite.requests.find(({ id }) => id === enAttente.id);
  expect(retrouvee?.status).toBe("pending");
  expect(retrouvee?.action.threadId).toBe(filDeLaVeille);
  // Les cent plus récentes restent rendues, sans doublon ; une demande déjà traitée au-delà
  // n'y revient pas.
  expect(boite.requests.some(({ id }) => id === refusee.id)).toBe(false);
  expect(boite.requests).toHaveLength(101);
  expect(new Set(boite.requests.map(({ id }) => id)).size).toBe(101);
  // Toujours de la plus récente à la plus ancienne : la carte de la veille vient en dernier.
  expect(boite.requests.at(-1)?.id).toBe(enAttente.id);
});

test("#1692 : les attentes au-delà des cent dernières restent bornées", async () => {
  const autreOwner = `${owner}-borne`;
  await database
    .insert(users)
    .values({ id: autreOwner, email: `${autreOwner}@x.test` });
  try {
    const ouvrir = async (path: string) => {
      const candidat = demande(`fil-${randomUUID()}`, path);
      const ouverte = await store.open(
        approvalAction({ ...candidat, actorId: autreOwner }),
      );
      ouvertes.push(ouverte.id);
      return ouverte;
    };
    // Une attente de plus que la limite, toutes plus anciennes que les cent dernières.
    const anciennes = [];
    for (let index = 0; index <= INBOX_PENDING_LIMIT; index += 1)
      anciennes.push(await ouvrir(`attente-${index}.txt`));
    await database
      .update(approvalRequests)
      .set({ createdAt: sql`created_at - interval '1 day'` })
      .where(eq(approvalRequests.ownerUserId, autreOwner));
    for (let index = 0; index < INBOX_RECENT_LIMIT; index += 1)
      await store.decide(
        autreOwner,
        (await ouvrir(`recente-${index}.txt`)).id,
        "deny",
      );
    const ids = (await store.list(autreOwner)).map(({ id }) => id);
    expect(ids).toHaveLength(INBOX_RECENT_LIMIT + INBOX_PENDING_LIMIT);
    // La plus ancienne attente est la seule laissée de côté.
    expect(ids).not.toContain(anciennes[0]?.id);
    expect(ids).toContain(anciennes[1]?.id);
  } finally {
    await database.delete(users).where(eq(users.id, autreOwner));
  }
});
