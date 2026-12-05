// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  withApprovalContext,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import {
  approvalPreferences,
  approvalRequests,
} from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { setEdition } from "../src/edition";
import { createOnboardingStore } from "../src/people/onboarding";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#132, spec 03 §1) : ce que OPENBOT_ASK_BEFORE_CHANGES_DEFAULT change pour une personne,
 * par le vrai magasin, la vraie décision et la vraie base.
 *
 * - Elle vaut pour toute personne sans ligne dans `approval_preferences`, au moment de la lecture,
 *   aux deux lectures : l'interrupteur et la file des demandes (`enabled`), la décision
 *   (`preferences`), dans les deux éditions.
 * - Elle n'écrit jamais de ligne : ni la lecture, ni une décision, ni l'accueil qu'on passe.
 * - Une personne qui a sa ligne garde sa valeur quand la variable change.
 *
 * Deux magasins sur la même base jouent le déploiement avant et après un changement de la variable,
 * comme un redémarrage.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `vigilance-${randomUUID()}`;
const people: string[] = [];
/** Le déploiement qui pose OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true. */
const vigilant = createApprovalStore(database, {
  askBeforeChangesDefault: true,
});
/** Celui qui la pose à false. */
const relaxed = createApprovalStore(database, {
  askBeforeChangesDefault: false,
});
/** Celui qui ne la pose pas : un appel sans option, comme avant la variable. */
const unset = createApprovalStore(database);
const onboarding = createOnboardingStore(database);

async function person() {
  const id = `${prefix}-${people.length}`;
  await database.insert(users).values({ id, email: `${id}@example.test` });
  people.push(id);
  return id;
}

function policyOf(store: ReturnType<typeof createApprovalStore>) {
  if (!store.policy) throw new Error("the approval store has no policy");
  return store.policy;
}

/** La ligne de la personne dans `approval_preferences`, s'il y en a une. */
async function row(owner: string) {
  return database
    .select()
    .from(approvalPreferences)
    .where(eq(approvalPreferences.ownerUserId, owner));
}

/** Une modification ordinaire : ni envoi, ni suppression, ni partage, ni paiement. */
const ordinary = (
  effect: "write" | "read",
): Omit<ApprovalCandidate, "actorId"> => ({
  botId: `${prefix}-bot`,
  toolRef: "composio-gmail/GMAIL_CREATE_LABEL",
  effect,
  scope: "composio-gmail",
  args: { name: "Notes" },
  target: {
    serverId: "composio-gmail",
    toolName: "GMAIL_CREATE_LABEL",
    url: "composio://composio-gmail",
    effect,
  },
});

/** La porte, par ce magasin : undefined si l'action passe, la demande si elle attend la personne. */
async function gate(
  store: ReturnType<typeof createApprovalStore>,
  actorId: string,
  action: Omit<ApprovalCandidate, "actorId">,
) {
  const toolCallId = randomUUID();
  const service = createApprovalService(store);
  const outcome = await withApprovalContext(
    {
      runId: randomUUID(),
      threadId: `${prefix}-thread-${randomUUID()}`,
      toolCallId,
      toolName: action.toolRef,
      args: action.args as Record<string, unknown>,
      messages: [{ id: "u1", role: "user", content: "Range mes courriels." }],
      state: {},
      context: [],
      forwardedProps: {},
    },
    () => service.gate({ ...action, actorId }),
  ).then(
    () => undefined,
    (error: unknown) => {
      if (!(error instanceof HeadlessToolSuspension)) throw error;
      return error;
    },
  );
  if (!outcome) return undefined;
  const [request] = (await store.list(actorId)).filter(
    (candidate) => candidate.action.toolCallId === toolCallId,
  );
  if (!request) throw new Error("The gate suspended without a request.");
  return request;
}

beforeAll(() => setEdition("team"));
afterEach(() => setEdition("team"));
afterAll(async () => {
  if (people.length) {
    const asked = await database
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(inArray(approvalRequests.ownerUserId, people));
    if (asked.length)
      await database.delete(workItems).where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(
            workItems.key,
            asked.map((request) => request.id),
          ),
        ),
      );
    await database
      .delete(approvalRequests)
      .where(inArray(approvalRequests.ownerUserId, people));
    await database.delete(users).where(inArray(users.id, people));
  }
  await database.$client.close();
});

describe("variable à true", () => {
  test("une personne sans ligne voit l'interrupteur activé, et une modification ordinaire lui demande", async () => {
    const owner = await person();
    expect(await vigilant.enabled(owner)).toBe(true);
    expect((await policyOf(vigilant).preferences(owner)).enabled).toBe(true);
    const asked = await gate(vigilant, owner, ordinary("write"));
    expect(asked?.status).toBe("pending");
    expect(asked?.action.policy).toMatchObject({
      behaviour: "ask",
      source: "default",
    });
    // Une lecture ne demande toujours pas.
    expect(await gate(vigilant, owner, ordinary("read"))).toBeUndefined();
  });

  test("dans l'édition personnelle aussi", async () => {
    setEdition("personal");
    const owner = await person();
    expect(await vigilant.enabled(owner)).toBe(true);
    expect((await policyOf(vigilant).preferences(owner)).enabled).toBe(true);
    expect(
      (await gate(vigilant, owner, ordinary("write")))?.action.policy,
    ).toMatchObject({ behaviour: "ask", source: "default" });
  });
});

describe("variable absente ou à false", () => {
  test("une personne sans ligne voit l'interrupteur désactivé, et une modification ordinaire passe", async () => {
    const owner = await person();
    for (const store of [unset, relaxed]) {
      expect(await store.enabled(owner)).toBe(false);
      expect((await policyOf(store).preferences(owner)).enabled).toBe(false);
      expect(await gate(store, owner, ordinary("write"))).toBeUndefined();
    }
    setEdition("personal");
    expect(await unset.enabled(owner)).toBe(false);
    expect((await policyOf(unset).preferences(owner)).enabled).toBe(false);
  });
});

describe("une personne qui a sa ligne", () => {
  test("garde son choix quand la variable change, dans un sens comme dans l'autre", async () => {
    const off = await person();
    await vigilant.setEnabled(off, false);
    expect(await vigilant.enabled(off)).toBe(false);
    expect((await policyOf(vigilant).preferences(off)).enabled).toBe(false);
    expect(await gate(vigilant, off, ordinary("write"))).toBeUndefined();

    const on = await person();
    await relaxed.setEnabled(on, true);
    for (const store of [relaxed, unset]) {
      expect(await store.enabled(on)).toBe(true);
      expect((await policyOf(store).preferences(on)).enabled).toBe(true);
    }
    expect(
      (await gate(unset, on, ordinary("write")))?.action.policy,
    ).toMatchObject({ behaviour: "ask", source: "default" });
  });

  test("une ligne née d'un autre réglage reprend la valeur lue à ce moment, puis ne bouge plus", async () => {
    const owner = await person();
    await policyOf(vigilant).setPreferences(owner, { autoReview: true });
    expect(await row(owner)).toMatchObject([
      { enabled: true, autoReview: true },
    ]);
    expect(await relaxed.enabled(owner)).toBe(true);
    expect((await policyOf(unset).preferences(owner)).enabled).toBe(true);
  });
});

describe("la variable n'écrit jamais de ligne", () => {
  test("ni la lecture, ni une décision, ni l'accueil passé", async () => {
    for (const store of [vigilant, relaxed]) {
      const owner = await person();
      const service = createApprovalService(store);
      // Ce que lisent l'interrupteur de Bienvenue, Paramètres → Validations et la décision.
      await store.enabled(owner);
      await policyOf(store).preferences(owner);
      const inbox = await service.inbox(owner);
      expect(inbox.enabled).toBe(store === vigilant);
      expect(inbox.preferences?.enabled).toBe(store === vigilant);
      // Une lecture, puis une modification : elle demande sous true, passe sous false.
      await gate(store, owner, ordinary("read"));
      await gate(store, owner, ordinary("write"));
      // « Passer » sur Bienvenue, comme « Continuer » : l'étape avance, puis l'accueil se termine.
      await onboarding.setStep(owner, 1);
      await onboarding.setStep(owner, 3);
      await onboarding.complete(owner);
      expect((await onboarding.status(owner)).completedAt).not.toBeNull();
      expect(await row(owner)).toEqual([]);
    }
  });
});
