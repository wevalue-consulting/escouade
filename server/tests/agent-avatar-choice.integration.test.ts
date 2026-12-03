// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { parseAgentInput } from "../src/agents/routes";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * La tête d'un collègue IA se choisit à la création et se change ensuite. Sans choix, la graine
 * reste l'identifiant, comme avant.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createAgentProfileStore(database, undefined);
const userIds: string[] = [];
const agentIds: string[] = [];

afterEach(async () => {
  for (const agentId of agentIds.splice(0)) {
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of userIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});
afterAll(async () => {
  await database.$client.close();
});

const form = {
  name: "Courrier test",
  title: "Réponses aux courriers",
  roleDescription: "Prépare les réponses aux courriers.",
  visibility: "private",
};

test("le formulaire accepte une tête choisie et refuse une graine qui n'en est pas une", () => {
  const chosen = parseAgentInput({ ...form, avatarSeed: "tete-07" });
  expect(chosen.ok && chosen.value.avatarSeed).toBe("tete-07");
  const none = parseAgentInput(form);
  expect(none.ok && "avatarSeed" in none.value).toBe(false);
  for (const bad of ["<svg>", "a".repeat(65), 7]) {
    expect(parseAgentInput({ ...form, avatarSeed: bad }).ok).toBe(false);
  }
});

test("la tête choisie est gardée à la création, puis changée à la modification", async () => {
  const userId = `avatar-${randomUUID()}`;
  await database.insert(users).values({
    id: userId,
    email: `${userId}@example.test`,
    name: "Agent test",
  });
  userIds.push(userId);
  const owner = { id: userId, role: "user" as const };
  const input = {
    ...form,
    visibility: "private" as const,
    systemPrompt: form.roleDescription,
  };

  const created = await store.create(owner, {
    ...input,
    avatarSeed: "tete-03",
  });
  agentIds.push(created.id);
  expect(created.avatarSeed).toBe("tete-03");

  const kept = await store.update(owner, created.id, input);
  expect(kept.avatarSeed).toBe("tete-03");

  const changed = await store.update(owner, created.id, {
    ...input,
    avatarSeed: "tete-18",
  });
  expect(changed.avatarSeed).toBe("tete-18");

  const plain = await store.create(owner, input);
  agentIds.push(plain.id);
  expect(plain.avatarSeed).toBe(plain.id);
});
