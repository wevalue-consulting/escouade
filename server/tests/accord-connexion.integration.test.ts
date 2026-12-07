// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { createEnterpriseStore } from "../src/admin/settings-store";
import type { AgentActor } from "../src/agents/profile-types";
import { botSeat, personSeat } from "../src/computer/computer-key";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  capabilitySettings,
  channels,
  channelThreads,
  revokedAccess,
  users,
} from "../src/db/schema";
import { savedLoginGrants, signInRequests } from "../src/db/schema/passwords";
import { teamBotPublications } from "../src/db/schema/team-bots";
import {
  createGrantBotCheck,
  createGrantBotNames,
} from "../src/passwords/grants";
import { createGrantNotice, grantNoticeText } from "../src/passwords/resume";
import { createPasswordStore } from "../src/passwords/store";
import type { SignInRequestRecord } from "../src/passwords/types";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * L'accord de connexion (#225) contre une vraie base : la vérification du collègue IA (ordinateur
 * partagé, agent externe, empreinte, isolé publié, supprimé, personne retirée), les méthodes du
 * magasin, la suspension par fermeture de la capacité, et l'avis dans la conversation de la tâche.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `accord-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
const bot = `${prefix}-bot`;
const isolatedBot = `${prefix}-isolated`;
const externalBot = `${prefix}-external`;
const channel = `${prefix}-channel`;
const thread = `${prefix}-thread`;
const store = createPasswordStore(database);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

function check(perPersonComputer: boolean, isolated: string[] = []) {
  return createGrantBotCheck({
    database,
    perPersonComputer,
    seatFor: async (botId, personId) =>
      isolated.includes(botId) ? botSeat(botId) : personSeat(personId, botId),
    actorFor,
    canUseBot: async (actor, botId) =>
      actor.id === owner || botId !== isolatedBot,
  });
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@exemple.test` },
    { id: other, email: `${other}@exemple.test` },
  ]);
  await database.insert(agents).values([
    { id: bot, name: "Démarches", type: "built_in", configuration: { a: 1 } },
    { id: isolatedBot, name: "Isolé", type: "built_in", configuration: {} },
    {
      id: externalBot,
      name: "Externe",
      type: "remote_ag_ui",
      configuration: {},
    },
  ]);
  await database.insert(agentProfiles).values(
    [bot, isolatedBot, externalBot].map((agentId) => ({
      agentId,
      ownerUserId: owner,
      title: agentId === bot ? "Agent Démarches" : "Autre",
      roleDescription: "Fait les démarches",
      avatarSeed: agentId,
      visibility: "private" as const,
      isolated: agentId === isolatedBot,
    })),
  );
  await database.insert(channels).values({
    id: channel,
    name: "Tâche du matin",
    description: "",
  });
  await database
    .insert(channelThreads)
    .values({ userId: owner, channelId: channel, threadId: thread });
});

afterAll(async () => {
  await database
    .delete(capabilitySettings)
    .where(eq(capabilitySettings.capability, "savedLoginGrants"));
  await database
    .delete(revokedAccess)
    .where(eq(revokedAccess.email, `${owner}@exemple.test`));
  await database.delete(channels).where(eq(channels.id, channel));
  await database
    .delete(agents)
    .where(inArray(agents.id, [bot, isolatedBot, externalBot]));
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.$client.close();
});

describe("la vérification du collègue IA", () => {
  test("son navigateur à la personne, sur un ordinateur à elle : l'accord peut servir", async () => {
    const verdict = await check(true)(owner, bot);
    expect(verdict).toMatchObject({ ok: true, botName: "Agent Démarches" });
  });

  test("l'ordinateur partagé : pas d'accord (question 14)", async () => {
    expect(await check(false)(owner, bot)).toMatchObject({
      ok: false,
      reason: "shared_computer",
    });
  });

  test("un agent externe n'en reçoit pas", async () => {
    expect(await check(true)(owner, externalBot)).toMatchObject({
      ok: false,
      reason: "external_bot",
    });
  });

  test("un collègue IA isolé : privé et à la personne, oui ; publié pour l'équipe, non ; pour une autre personne, non", async () => {
    const verdict = check(true, [isolatedBot]);
    expect((await verdict(owner, isolatedBot)).ok).toBe(true);
    await database
      .insert(teamBotPublications)
      .values({ agentId: isolatedBot, publishedBy: owner, audience: "team" });
    try {
      expect(await verdict(owner, isolatedBot)).toMatchObject({
        ok: false,
        reason: "browser_shared",
      });
    } finally {
      await database
        .delete(teamBotPublications)
        .where(eq(teamBotPublications.agentId, isolatedBot));
    }
    expect(await verdict(other, isolatedBot)).toMatchObject({ ok: false });
  });

  test("toute modification change l'empreinte ; `updated_at` seul non", async () => {
    const before = await check(true)(owner, bot);
    if (!before.ok) throw new Error("refused");
    await database
      .update(agents)
      .set({ updatedAt: new Date() })
      .where(eq(agents.id, bot));
    const touched = await check(true)(owner, bot);
    expect(touched.ok && touched.fingerprint).toBe(before.fingerprint);
    await database
      .update(agentProfiles)
      .set({ roleDescription: "Vire l'argent" })
      .where(eq(agentProfiles.agentId, bot));
    const changed = await check(true)(owner, bot);
    expect(changed.ok && changed.fingerprint).not.toBe(before.fingerprint);
    await database
      .update(agentProfiles)
      .set({ roleDescription: "Fait les démarches" })
      .where(eq(agentProfiles.agentId, bot));
  });

  test("une personne qui peut utiliser l'ordinateur, mais plus le collègue IA : pas d'accord", async () => {
    // Le collègue IA est à elle (`canUseComputer` répond oui) ; seul `canUseBot` refuse.
    const withoutBot = createGrantBotCheck({
      database,
      perPersonComputer: true,
      seatFor: async (botId, personId) => personSeat(personId, botId),
      actorFor,
      canUseBot: async () => false,
    });
    expect(await withoutBot(owner, bot)).toMatchObject({
      ok: false,
      reason: "no_access",
    });
  });

  test("un collègue IA supprimé, une personne qui n'y a plus accès, une personne retirée", async () => {
    await database
      .update(agentProfiles)
      .set({ deletedAt: new Date() })
      .where(eq(agentProfiles.agentId, externalBot));
    expect(await check(true)(owner, externalBot)).toMatchObject({
      ok: false,
      reason: "bot_gone",
    });
    // Le collègue IA privé d'une autre personne.
    expect(await check(true, [isolatedBot])(other, isolatedBot)).toMatchObject({
      ok: false,
      reason: "no_access",
    });
    await database
      .insert(revokedAccess)
      .values({ email: `${owner}@exemple.test`, revokedBy: "test" });
    try {
      expect(await check(true)(owner, bot)).toMatchObject({
        ok: false,
        reason: "person_removed",
      });
    } finally {
      await database
        .delete(revokedAccess)
        .where(eq(revokedAccess.email, `${owner}@exemple.test`));
    }
  });
});

describe("le nom des collègues IA, pour l'écran Mots de passe (#231)", () => {
  test("le titre du profil ; un collègue IA supprimé ou inconnu n'a pas de nom", async () => {
    await database
      .update(agentProfiles)
      .set({ deletedAt: new Date() })
      .where(eq(agentProfiles.agentId, externalBot));
    const names = await createGrantBotNames(database)([
      bot,
      isolatedBot,
      externalBot,
      `${prefix}-inconnu`,
      bot,
    ]);
    expect(Object.fromEntries(names)).toEqual({
      [bot]: "Agent Démarches",
      [isolatedBot]: "Autre",
    });
    expect((await createGrantBotNames(database)([])).size).toBe(0);
  });
});

describe("le magasin des accords", () => {
  test("donne, compte, suspend, rétablit, et supprime avec l'identifiant", async () => {
    const login = await store.saveLogin({
      ownerUserId: owner,
      origin: "https://portail.exemple.fr",
      username: "agent",
      encryptedPassword: "enveloppe",
    });
    const given = await store.confirmGrant({
      ownerUserId: owner,
      loginId: login.id,
      botId: bot,
      botFingerprint: "f1",
    });
    expect(given.created).toBe(true);
    expect(
      await store.grantsFor(owner, bot, "https://portail.exemple.fr"),
    ).toHaveLength(1);
    expect(
      await store.grantsFor(owner, bot, "https://www.portail.exemple.fr"),
    ).toHaveLength(0);
    expect(await store.markGrantUsed(owner, given.grant.id)).toEqual({
      first: true,
    });
    expect(await store.markGrantUsed(owner, given.grant.id)).toEqual({
      first: false,
    });
    const request = await store.createRequest({
      id: randomUUID(),
      ownerUserId: owner,
      botId: bot,
      origin: "https://portail.exemple.fr",
      reason: null,
      threadId: null,
      toolCallId: null,
      continuation: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(
      await store.openRequestsFor(owner, bot, "https://portail.exemple.fr"),
    ).toBe(1);
    await store.transition(owner, request.id, ["pending"], {
      status: "signed_in",
      method: "granted",
      grantId: given.grant.id,
      resolvedAt: new Date(),
    });
    expect(
      await store.grantAttemptsSince(
        given.grant.id,
        new Date(Date.now() - 60_000),
      ),
    ).toBe(1);
    expect(await store.lastGrantedSignIn(given.grant.id)).not.toBeNull();
    expect(
      await store.suspendGrant(owner, given.grant.id, "failed"),
    ).not.toBeNull();
    expect(
      await store.suspendGrant(owner, given.grant.id, "failed"),
    ).toBeNull();
    const again = await store.confirmGrant({
      ownerUserId: owner,
      loginId: login.id,
      botId: bot,
      botFingerprint: "f2",
    });
    expect(again).toMatchObject({ created: false, wasSuspended: "failed" });
    expect(again.grant.suspendedAt).toBeNull();
    await store.deleteLogin(owner, login.id);
    expect(await store.grants(owner)).toHaveLength(0);
    const [row] = await database
      .select({ grantId: signInRequests.grantId })
      .from(signInRequests)
      .where(eq(signInRequests.id, request.id));
    expect(row?.grantId).toBeNull();
  });

  test("fermer la capacité suspend les accords ; la rouvrir ne les rétablit pas", async () => {
    const enterprise = createEnterpriseStore(database);
    const login = await store.saveLogin({
      ownerUserId: owner,
      origin: "https://autre.exemple.fr",
      username: "agent",
      encryptedPassword: "enveloppe",
    });
    const { grant } = await store.confirmGrant({
      ownerUserId: owner,
      loginId: login.id,
      botId: bot,
      botFingerprint: "f1",
    });
    const suspended = await enterprise.setCapability(
      {
        scopeKind: "organization",
        scopeId: "",
        capability: "savedLoginGrants",
        allowed: false,
      },
      "admin@exemple.test",
    );
    expect(suspended.flatMap((entry) => entry.grants)).toContain(grant.id);
    await enterprise.setCapability(
      {
        scopeKind: "organization",
        scopeId: "",
        capability: "savedLoginGrants",
        allowed: true,
      },
      "admin@exemple.test",
    );
    const [row] = await database
      .select({
        suspendedReason: savedLoginGrants.suspendedReason,
      })
      .from(savedLoginGrants)
      .where(
        and(
          eq(savedLoginGrants.id, grant.id),
          eq(savedLoginGrants.ownerUserId, owner),
        ),
      );
    expect(row?.suspendedReason).toBe("capability_closed");
    await store.deleteLogin(owner, login.id);
  });
});

describe("retirer et réserver un accord, en Postgres", () => {
  test("une autre personne ne retire pas l'accord : rien n'est supprimé", async () => {
    const login = await store.saveLogin({
      ownerUserId: owner,
      origin: "https://retrait.exemple.fr",
      username: "agent",
      encryptedPassword: "enveloppe",
    });
    const { grant } = await store.confirmGrant({
      ownerUserId: owner,
      loginId: login.id,
      botId: bot,
      botFingerprint: "f1",
    });
    expect(await store.deleteGrant(other, grant.id)).toBeNull();
    const [kept] = await database
      .select({ id: savedLoginGrants.id })
      .from(savedLoginGrants)
      .where(eq(savedLoginGrants.id, grant.id));
    expect(kept?.id).toBe(grant.id);
    expect((await store.deleteGrant(owner, grant.id))?.id).toBe(grant.id);
    await store.deleteLogin(owner, login.id);
  });

  test("la réservation : une seule à la fois, jamais sur un accord suspendu, ni pour une autre personne", async () => {
    const login = await store.saveLogin({
      ownerUserId: owner,
      origin: "https://reserve.exemple.fr",
      username: "agent",
      encryptedPassword: "enveloppe",
    });
    const { grant } = await store.confirmGrant({
      ownerUserId: owner,
      loginId: login.id,
      botId: bot,
      botFingerprint: "f1",
    });
    const both = await Promise.all([
      store.reserveGrant(owner, grant.id, 60_000),
      store.reserveGrant(owner, grant.id, 60_000),
    ]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await store.reserveGrant(other, grant.id, 60_000)).toBe(false);
    await store.releaseGrant(owner, grant.id);
    await store.suspendGrant(owner, grant.id, "failed");
    expect(await store.reserveGrant(owner, grant.id, 60_000)).toBe(false);
    await store.deleteLogin(owner, login.id);
  });
});

describe("l'avis de la première utilisation", () => {
  test("apparaît dans la conversation de la tâche, même quand elle n'a pas de canal de livraison", async () => {
    const written: { channelId: string; text: string; botId: string }[] = [];
    const delivered: unknown[] = [];
    const notice = createGrantNotice({
      database,
      recordNotice: async (input) => void written.push(input),
      // Aucun canal : la livraison ne fait rien, comme en v1 (spec 09).
      notify: async (_scope, input) => void delivered.push(input),
    });
    const request = {
      id: randomUUID(),
      ownerUserId: owner,
      botId: bot,
      origin: "https://portail.exemple.fr",
      threadId: thread,
    } as SignInRequestRecord;
    await notice(request, "Agent Démarches");
    expect(written).toEqual([
      expect.objectContaining({
        channelId: channel,
        botId: bot,
        text: grantNoticeText("Agent Démarches", "https://portail.exemple.fr"),
      }),
    ]);
    expect(written[0]?.text).toBe(
      "Agent Démarches s'est connecté pour vous à https://portail.exemple.fr avec votre accord. Vous pouvez le retirer dans Mots de passe.",
    );
  });
});
