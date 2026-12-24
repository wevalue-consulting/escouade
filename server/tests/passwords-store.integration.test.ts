import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { AuditEventInput } from "../src/audit";
import { personSeat } from "../src/computer/computer-key";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { savedLogins, signInRequests } from "../src/db/schema/passwords";
import { createSignInService } from "../src/passwords/service";
import { createPasswordStore } from "../src/passwords/store";
import { attendre } from "./support/attendre";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The Postgres store behind the private sign-in form, against a real database: every read is the
 * owner's own, two submits racing end in one sign-in, and the stored password is the envelope.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `passwords-${randomUUID()}`;
const owner = `${prefix}-owner`;
const stranger = `${prefix}-stranger`;
const PASSWORD = "correct-horse-battery-staple-91";
const store = createPasswordStore(database);
const audit: AuditEventInput[] = [];
let releaseFill: (() => void) | undefined;
const service = createSignInService({
  store,
  encryptionKey: Buffer.alloc(32, 3).toString("base64"),
  auditStore: { insert: async (event) => void audit.push(event) },
  gateway: {
    seatFor: async (botId, personId) => personSeat(personId, botId),
    signIn: async () => {
      await new Promise<void>((resolve) => {
        releaseFill = resolve;
      });
      return {
        submitted: true,
        passwordFieldVisible: false,
        codeRequested: false,
        url: "https://example.com/",
      };
    },
    signInCode: async () => {
      throw new Error("not used");
    },
    requestHelp: async () => {
      throw new Error("not used");
    },
  },
});
const actor = { id: owner, userId: owner };

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: stranger, email: `${stranger}@example.test` },
  ]);
});
afterAll(async () => {
  await database.delete(users).where(inArray(users.id, [owner, stranger]));
  await database.$client.close();
});

test("a request and a saved login are their owner's alone, and only the envelope is stored", async () => {
  const request = await service.request({
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    site: "https://example.com/login",
    actor,
  });
  expect(await store.request(stranger, request.id)).toBeNull();
  expect((await service.pending(owner)).map((row) => row.id)).toEqual([
    request.id,
  ]);

  const first = service.submit(owner, request.id, actor, {
    username: "alice",
    password: PASSWORD,
    save: true,
  });
  // The second submit arrives while the first is still being typed, and is refused.
  await attendre(() => releaseFill !== undefined, "la première saisie");
  await expect(
    service.submit(owner, request.id, actor, {
      username: "alice",
      password: PASSWORD,
    }),
  ).rejects.toThrow(/already being entered/);
  releaseFill?.();
  expect((await first).status).toBe("signed_in");

  const rows = await database
    .select()
    .from(savedLogins)
    .where(inArray(savedLogins.ownerUserId, [owner, stranger]));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.encryptedPassword).not.toContain(PASSWORD);
  // Escouade (#363) : liée à sa place, en version 2.
  expect(JSON.parse(rows[0]?.encryptedPassword ?? "{}")).toMatchObject({
    version: 2,
  });
  const [stored] = await database
    .select()
    .from(signInRequests)
    .where(inArray(signInRequests.id, [request.id]));
  expect(JSON.stringify(stored)).not.toContain(PASSWORD);
  expect(JSON.stringify(audit)).not.toContain(PASSWORD);

  expect(await store.deleteLogin(stranger, rows[0]?.id ?? "")).toBe(false);
  expect(
    (await service.deleteLogin(owner, rows[0]?.id ?? "", actor)).deleted,
  ).toBe(true);
});

/**
 * A site that asks for a verification code after the password. `code_required` is a status the
 * table's check constraint must accept (migration 0056), and an open request the person still sees.
 */
test("a request waiting on its verification code is stored, listed, and then signed in", async () => {
  const codes: string[] = [];
  const mfa = createSignInService({
    store,
    encryptionKey: Buffer.alloc(32, 3).toString("base64"),
    gateway: {
      seatFor: async (botId, personId) => personSeat(personId, botId),
      signIn: async () => ({
        submitted: true,
        passwordFieldVisible: false,
        codeRequested: true,
        url: "https://example.com/mfa",
      }),
      signInCode: async (_botId, input) => {
        codes.push(input.code);
        return {
          submitted: true,
          codeFieldVisible: false,
          passwordFieldVisible: false,
          url: "https://example.com/",
        };
      },
      requestHelp: async () => {
        throw new Error("not used");
      },
    },
  });
  const request = await mfa.request({
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    site: "https://example.com/login",
    actor,
  });
  const waiting = await mfa.submit(owner, request.id, actor, {
    username: "alice",
    password: PASSWORD,
  });
  expect(waiting.status).toBe("code_required");
  expect((await mfa.pending(owner)).map((row) => row.status)).toContain(
    "code_required",
  );
  const done = await mfa.submitCode(owner, request.id, actor, {
    code: "551234",
  });
  expect(done.status).toBe("signed_in");
  expect(codes).toEqual(["551234"]);
  const [stored] = await database
    .select()
    .from(signInRequests)
    .where(inArray(signInRequests.id, [request.id]));
  expect(JSON.stringify(stored)).not.toContain("551234");
  expect(JSON.stringify(stored)).not.toContain(PASSWORD);
});

/**
 * Escouade (#224) : une demande échue est fermée par le balayage sans que personne la relise, et
 * deux réplicas qui balaient en même temps contre la même base ne reprennent son tour qu'une fois :
 * la fermeture est la mise à jour conditionnelle depuis les états ouverts.
 */
test("Escouade (#224) : deux réplicas balaient les demandes échues, et chaque tour est repris une fois", async () => {
  const resolved: string[] = [];
  const replica = () =>
    createSignInService({
      store: createPasswordStore(database),
      encryptionKey: Buffer.alloc(32, 3).toString("base64"),
      gateway: {
        seatFor: async (botId, personId) => personSeat(personId, botId),
        signIn: async () => {
          throw new Error("not used");
        },
        signInCode: async () => {
          throw new Error("not used");
        },
        requestHelp: async () => {
          throw new Error("not used");
        },
      },
      onResolved: async (request) => void resolved.push(request.id),
    });
  const [premier, second] = [replica(), replica()];
  const demandes = await Promise.all(
    Array.from({ length: 6 }, () =>
      premier.request({
        ownerUserId: owner,
        botId: `${prefix}-bot`,
        site: "https://example.com/login",
        actor,
      }),
    ),
  );
  const ouverte = await premier.request({
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    site: "https://example.com/login",
    actor,
  });
  const echues = demandes.map((row) => row.id);
  // Échues depuis longtemps : les plus anciennes de la table, donc en tête de la liste sans filtre.
  await database
    .update(signInRequests)
    .set({ expiresAt: new Date(0) })
    .where(inArray(signInRequests.id, echues));

  const dues = await store.dueRequests({ limit: 1_000 });
  expect(dues.map((row) => row.id)).toEqual(expect.arrayContaining(echues));
  expect(dues.map((row) => row.id)).not.toContain(ouverte.id);

  const fermees = await Promise.all([
    premier.sweepExpired({ ownerUserId: owner }),
    second.sweepExpired({ ownerUserId: owner }),
    second.sweepExpired({ ownerUserId: owner }),
  ]);
  expect(fermees.reduce((a, b) => a + b, 0)).toBe(echues.length);
  expect([...resolved].sort()).toEqual([...echues].sort());

  const rows = await database
    .select()
    .from(signInRequests)
    .where(inArray(signInRequests.id, [...echues, ouverte.id]));
  for (const row of rows)
    expect(row.status).toBe(row.id === ouverte.id ? "pending" : "expired");
  expect(await store.dueRequests({ limit: 10, ownerUserId: owner })).toEqual(
    [],
  );
});
