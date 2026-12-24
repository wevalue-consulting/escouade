import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { seal, unseal } from "../src/auth/signed-value";
import { loadConfig } from "../src/config";
import {
  createCredential,
  createCredentialAdminService,
  createCredentialStore,
  credentialPlace,
  decryptCredentialForUse,
  decryptSecret,
  ENVELOPE_WRITE_VERSION,
  encryptSecret,
  resolveModelApiKey,
  revokeCredential,
  rotateCredential,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { credentials } from "../src/db/schema";
import type { Inscription } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { legacyEnvelope, legacyOpen, legacySeal } from "./support/enveloppe-v1";
import { testEnvironment } from "./support/environment";

const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const config = loadConfig(testEnvironment({ KEY_ENCRYPTION_KEY: key }));
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const credentialIds: string[] = [];

afterEach(async () => {
  for (const credentialId of credentialIds.splice(0)) {
    await database.delete(credentials).where(eq(credentials.id, credentialId));
  }
});

describe("credential encryption", () => {
  test("stores a versioned AES-GCM envelope and restores it only server-side", async () => {
    const place = credentialPlace("credential-1");
    const envelope = await encryptSecret(key, "openai-secret-value", place);

    // Escouade (#363) : la version 2, liée à sa place, depuis le second temps de #357.
    expect(JSON.parse(envelope)).toEqual({
      version: 2,
      iv: expect.any(String),
      ciphertext: expect.any(String),
    });
    await expect(decryptSecret(key, envelope, place)).resolves.toBe(
      "openai-secret-value",
    );
  });

  test("creates a write-only credential and audits safe metadata", async () => {
    const stored: unknown[] = [];
    const audited: unknown[] = [];

    const credential = await createCredential(
      {
        encryptionKey: key,
        store: {
          // Escouade (#909) : le coffre écrit la ligne du registre sur la transaction de la clé.
          create: async (value, _executor, inscrire) => {
            stored.push(value);
            const credential = { id: "credential-1", revokedAt: null };
            await inscrire?.({} as never, credential);
            return credential;
          },
          // An administrator's credential is replaced by a new row, never edited in place, so a
          // call here would mean this path had changed shape.
          updateSecret: async () => {
            throw new Error(
              "administrator credentials are not updated in place",
            );
          },
          rotate: async () => {
            throw new Error("nothing live to replace, so create is the path");
          },
          revoke: async () => new Date(),
          isLive: async () => false,
          findLiveByKey: async () => null,
        },
        auditStore: {
          insert: async (event) => {
            audited.push(event);
          },
        },
      },
      {
        kind: "model",
        provider: "openai",
        keyId: "primary",
        metadata: { label: "Production OpenAI" },
        plaintext: "openai-secret-value",
        actorUserId: "admin",
      },
    );

    expect(credential).toEqual({
      id: "credential-1",
      kind: "model",
      provider: "openai",
      keyId: "primary",
      metadata: { label: "Production OpenAI" },
      revokedAt: null,
    });
    expect(JSON.stringify(stored)).not.toContain("openai-secret-value");
    expect(audited).toEqual([
      {
        eventType: "credential.created",
        targetType: "credential",
        targetId: "credential-1",
        actorUserId: "admin",
        payload: {
          kind: "model",
          provider: "openai",
          keyId: "primary",
        },
      },
    ]);
  });

  test("rotates then revokes credentials without returning plaintext", async () => {
    const rotated: { previousCredentialId: string }[] = [];
    const revoked: string[] = [];
    const audited: unknown[] = [];
    const service = {
      encryptionKey: key,
      store: {
        create: async () => ({ id: "credential-unused", revokedAt: null }),
        updateSecret: async () => {
          throw new Error("administrator credentials are not updated in place");
        },
        // Escouade (#909) : le coffre écrit la ligne du remplacement sur sa transaction.
        rotate: async (
          input: { previousCredentialId: string },
          _executor?: unknown,
          inscrire?: Inscription<{ id: string; revokedAt: Date | null }>,
        ) => {
          rotated.push(input);
          const credential = { id: "credential-new", revokedAt: null };
          await inscrire?.({} as never, credential);
          return credential;
        },
        revoke: async (id: string) => {
          revoked.push(id);
          return new Date("2026-08-13T12:00:00.000Z");
        },
        isLive: async () => true,
        findLiveByKey: async () => null,
      },
      auditStore: {
        insert: async (event: unknown) => {
          audited.push(event);
        },
      },
    };

    await rotateCredential(service, {
      previousCredentialId: "credential-old",
      kind: "model",
      provider: "openai",
      keyId: "secondary",
      metadata: { label: "Rotated OpenAI" },
      plaintext: "new-openai-secret",
      actorUserId: "admin",
    });
    await revokeCredential(service, "credential-new", "admin");

    // The rotation retires the previous credential inside the store's own
    // transaction, so the service makes no separate revoke call of its own.
    expect(rotated.map((call) => call.previousCredentialId)).toEqual([
      "credential-old",
    ]);
    expect(revoked).toEqual(["credential-new"]);
    expect(JSON.stringify(rotated)).not.toContain("new-openai-secret");
    expect(JSON.stringify(audited)).not.toContain("new-openai-secret");
    expect(
      audited.map((event) => (event as { eventType: string }).eventType),
    ).toEqual(["credential.rotated", "credential.revoked"]);
  });

  test("records the refusal when the rotation fails, and never a success", async () => {
    // The store's rotate is one transaction, so a failure commits nothing and
    // no row may say a rotation happened. The refusal itself is recorded
    // though: a rotation aimed at a revoked credential, at one that does not
    // exist, or at a key other than the credential's own is either a caller
    // with a bug or an attempt to retire somebody else's key, and it used to
    // leave nothing behind. The caller still sees the original cause.
    const audited: unknown[] = [];
    const service = {
      encryptionKey: key,
      store: {
        create: async () => {
          throw new Error("create is not part of a rotation");
        },
        rotate: async () => {
          throw new Error("Previous credential is already revoked");
        },
        revoke: async () => {
          throw new Error("revoke is not part of a failed rotation");
        },
      },
      auditStore: {
        insert: async (event: unknown) => {
          audited.push(event);
        },
      },
    };

    await expect(
      rotateCredential(service, {
        previousCredentialId: "credential-old",
        kind: "model",
        provider: "openai",
        keyId: "primary",
        metadata: {},
        plaintext: "new-openai-secret",
        actorUserId: "admin",
      }),
    ).rejects.toThrow("Previous credential is already revoked");

    expect(audited).toEqual([
      {
        eventType: "credential.rotation_refused",
        targetType: "credential",
        targetId: "credential-old",
        actorUserId: "admin",
        payload: {
          kind: "model",
          provider: "openai",
          keyId: "primary",
          reason: "Previous credential is already revoked",
        },
      },
    ]);
  });

  test("decrypts only an active credential for server-side use", async () => {
    const encryptedValue = await encryptSecret(
      key,
      "connector-secret",
      credentialPlace("credential-1"),
    );

    await expect(
      decryptCredentialForUse(
        key,
        { readSecret: async () => ({ encryptedValue, revokedAt: null }) },
        "credential-1",
      ),
    ).resolves.toBe("connector-secret");
    await expect(
      decryptCredentialForUse(
        key,
        { readSecret: async () => ({ encryptedValue, revokedAt: new Date() }) },
        "credential-1",
      ),
    ).rejects.toThrow("Credential is revoked");
  });
});

describe("model credential resolution", () => {
  test("prefers a stored model credential over the environment", async () => {
    const encryptedValue = await encryptSecret(
      key,
      "stored-openai-key",
      credentialPlace("model-credential"),
    );

    await expect(
      resolveModelApiKey({
        encryptionKey: key,
        reader: {
          readModelSecret: async () => ({
            id: "model-credential",
            encryptedValue,
          }),
        },
        provider: "openai",
        keyId: "openai-api-key",
        environment: {
          OPENAI_BASE_URL: "https://albert.test/v1",
          OPENAI_API_KEY: "environment-openai-key",
        },
      }),
    ).resolves.toBe("stored-openai-key");
  });

  test("uses OPENAI_API_KEY when no stored credential exists", async () => {
    await expect(
      resolveModelApiKey({
        encryptionKey: key,
        reader: { readModelSecret: async () => null },
        provider: "openai",
        keyId: "openai-api-key",
        environment: {
          OPENAI_BASE_URL: "https://albert.test/v1",
          OPENAI_API_KEY: " environment-openai-key ",
        },
      }),
    ).resolves.toBe("environment-openai-key");
  });

  test("returns null when neither credential source is configured", async () => {
    await expect(
      resolveModelApiKey({
        encryptionKey: key,
        reader: { readModelSecret: async () => null },
        provider: "openai",
        keyId: "openai-api-key",
        environment: {},
      }),
    ).resolves.toBeNull();
  });

  test("rejects corrupt stored ciphertext instead of falling back to the environment", async () => {
    await expect(
      resolveModelApiKey({
        encryptionKey: key,
        reader: {
          readModelSecret: async () => ({
            id: "model-credential",
            encryptedValue: "corrupt",
          }),
        },
        provider: "openai",
        keyId: "openai-api-key",
        environment: {
          OPENAI_BASE_URL: "https://albert.test/v1",
          OPENAI_API_KEY: "environment-openai-key",
        },
      }),
    ).rejects.toThrow("Credential envelope is invalid");
  });
});

describe("model credential store lookup", () => {
  test("selects the live matching model credential and ignores the rest", async () => {
    // A key holds one live credential, which `credentials_active_key_idx`
    // enforces, so the lookup never has more than one candidate to choose
    // between. What is under test is the filter: the rows that do not match on
    // kind, provider or keyId, and the revoked row for this very key, all have
    // to be passed over.
    const activeId = randomUUID();
    const ignoredIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    credentialIds.push(activeId, ...ignoredIds);

    await database.insert(credentials).values([
      {
        id: activeId,
        kind: "model",
        provider: "openai",
        keyId: "openai-api-key",
        encryptedValue: "active-value",
        metadata: {},
        createdAt: new Date("2026-02-01T00:00:00.000Z"),
      },
      {
        id: ignoredIds[0]!,
        kind: "connector",
        provider: "openai",
        keyId: "openai-api-key",
        encryptedValue: "wrong-kind-value",
        metadata: {},
        createdAt: new Date("2026-03-01T00:00:00.000Z"),
      },
      {
        id: ignoredIds[1]!,
        kind: "model",
        provider: "other",
        keyId: "openai-api-key",
        encryptedValue: "wrong-provider-value",
        metadata: {},
        createdAt: new Date("2026-03-01T00:00:00.000Z"),
      },
      {
        id: ignoredIds[2]!,
        kind: "model",
        provider: "openai",
        keyId: "other-api-key",
        encryptedValue: "wrong-key-value",
        metadata: {},
        createdAt: new Date("2026-03-01T00:00:00.000Z"),
      },
      {
        id: ignoredIds[3]!,
        kind: "model",
        provider: "openai",
        keyId: "openai-api-key",
        encryptedValue: "revoked-value",
        metadata: {},
        revokedAt: new Date("2026-03-01T00:00:00.000Z"),
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    await expect(
      createCredentialStore(database).readModelSecret({
        provider: "openai",
        keyId: "openai-api-key",
      }),
    ).resolves.toEqual({ id: activeId, encryptedValue: "active-value" });
  });
});

describe("credential store rotation", () => {
  test("retires the previous credential and stores the new one together", async () => {
    const store = createCredentialStore(database);
    const previousId = randomUUID();
    const keyId = `rotation-atomic-${previousId}`;
    credentialIds.push(previousId);
    await database.insert(credentials).values({
      id: previousId,
      kind: "model",
      provider: "openai",
      keyId,
      encryptedValue: "initial",
      metadata: {},
    });

    const rotated = await store.rotate({
      previousCredentialId: previousId,
      kind: "model",
      provider: "openai",
      keyId,
      metadata: {},
      encryptedValue: "rotated",
    });
    credentialIds.push(rotated.id);

    const rows = await database
      .select({
        id: credentials.id,
        encryptedValue: credentials.encryptedValue,
        revokedAt: credentials.revokedAt,
      })
      .from(credentials)
      .where(eq(credentials.keyId, keyId));
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));

    expect(byId[previousId]?.revokedAt).not.toBeNull();
    expect(byId[rotated.id]?.revokedAt).toBeNull();
    expect(byId[rotated.id]?.encryptedValue).toBe("rotated");
  });

  test("refuses a previous credential that is already revoked, and stores nothing", async () => {
    const store = createCredentialStore(database);
    const previousId = randomUUID();
    const keyId = `rotation-revoked-${previousId}`;
    credentialIds.push(previousId);
    await database.insert(credentials).values({
      id: previousId,
      kind: "model",
      provider: "openai",
      keyId,
      encryptedValue: "initial",
      metadata: {},
      revokedAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    await expect(
      store.rotate({
        previousCredentialId: previousId,
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        encryptedValue: "rotated",
      }),
    ).rejects.toThrow("already revoked");

    const rows = await database
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.keyId, keyId));
    expect(rows.map((row) => row.id)).toEqual([previousId]);
  });

  test("refuses a previous credential that does not exist, and stores nothing", async () => {
    const store = createCredentialStore(database);
    const missing = randomUUID();
    const keyId = `rotation-missing-${missing}`;

    await expect(
      store.rotate({
        previousCredentialId: missing,
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        encryptedValue: "orphan-if-broken",
      }),
    ).rejects.toThrow("not found");

    // Nothing was written, so the failed rotation left no credential behind
    // for this key at all.
    const rows = await database
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.keyId, keyId));
    expect(rows).toEqual([]);
  });

  test("refuses a rotation aimed at a different kind, provider or keyId", async () => {
    // Rotating one credential with another's identity would retire a secret
    // the caller never named and leave its key with nothing live, which is a
    // worse outcome than a raised error.
    const store = createCredentialStore(database);
    const previousId = randomUUID();
    const previousKey = `mismatch-previous-${previousId}`;
    credentialIds.push(previousId);
    await database.insert(credentials).values({
      id: previousId,
      kind: "model",
      provider: "openai",
      keyId: previousKey,
      encryptedValue: "previous",
      metadata: {},
    });

    await expect(
      store.rotate({
        previousCredentialId: previousId,
        kind: "model",
        provider: "openai",
        keyId: `mismatch-input-${previousId}`,
        metadata: {},
        encryptedValue: "would-retire-the-wrong-secret",
      }),
    ).rejects.toThrow("does not match");

    const [after] = await database
      .select({ revokedAt: credentials.revokedAt })
      .from(credentials)
      .where(eq(credentials.id, previousId));
    expect(after?.revokedAt).toBeNull();
  });

  test("refuses to revoke a credential that is already revoked", async () => {
    const store = createCredentialStore(database);
    const id = randomUUID();
    credentialIds.push(id);
    await database.insert(credentials).values({
      id,
      kind: "model",
      provider: "openai",
      keyId: `revoke-guard-${id}`,
      encryptedValue: "one",
      metadata: {},
      revokedAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    await expect(store.revoke(id)).rejects.toThrow("already revoked");
    // As a refusal the route can answer with a status, not an error it can only pass on as a 500.
    await expect(store.revoke(id)).rejects.toMatchObject({
      name: "CredentialRefusedError",
      status: 404,
    });
  });
});

describe("one live credential per key", () => {
  test("the index refuses a second live credential for the same key", async () => {
    const first = randomUUID();
    const second = randomUUID();
    credentialIds.push(first, second);
    const keyId = `unique-active-${first}`;
    await database.insert(credentials).values({
      id: first,
      kind: "model",
      provider: "openai",
      keyId,
      encryptedValue: "first",
      metadata: {},
    });

    await expect(
      (async () =>
        database.insert(credentials).values({
          id: second,
          kind: "model",
          provider: "openai",
          keyId,
          encryptedValue: "second",
          metadata: {},
        }))(),
    ).rejects.toThrow();
  });

  test("storing a credential for a key that has one replaces it", async () => {
    // The Credentials page offers Add and Revoke and no rotate control, so
    // replacing a key is done by adding one for the same provider and keyId.
    // That has to retire what is there rather than raise a unique violation.
    const audited: { eventType: string; targetId?: string }[] = [];
    const service = {
      encryptionKey: key,
      store: createCredentialStore(database),
      auditStore: {
        insert: async (event: { eventType: string; targetId?: string }) => {
          audited.push(event);
        },
      },
    };
    const keyId = `replace-on-add-${randomUUID()}`;

    const first = await createCredential(service, {
      kind: "model",
      provider: "openai",
      keyId,
      metadata: {},
      plaintext: "first-secret",
      actorUserId: "admin",
    });
    credentialIds.push(first.id);

    const second = await createCredential(service, {
      kind: "model",
      provider: "openai",
      keyId,
      metadata: {},
      plaintext: "second-secret",
      actorUserId: "admin",
    });
    credentialIds.push(second.id);

    expect(second.id).not.toBe(first.id);
    const rows = await database
      .select({ id: credentials.id, revokedAt: credentials.revokedAt })
      .from(credentials)
      .where(eq(credentials.keyId, keyId));
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId[first.id]?.revokedAt).not.toBeNull();
    expect(byId[second.id]?.revokedAt).toBeNull();

    // The trail says what happened: an addition, then a replacement naming it.
    expect(audited.map((event) => event.eventType)).toEqual([
      "credential.created",
      "credential.rotated",
    ]);
  });
});

/**
 * The in-place write, which exists for one caller: a connector whose vendor rotates its refresh
 * token on every exchange. Everything else replaces a credential by writing a new row and revoking
 * the old one, because that is the act that has an old grant to withdraw.
 */
describe("credential secret update", () => {
  /** A live `mcp_user_token` row, which is the only kind of row this write is for. */
  async function liveCredential(plaintext: string, revoked = false) {
    const id = randomUUID();
    credentialIds.push(id);
    await database.insert(credentials).values({
      id,
      kind: "mcp_user_token",
      provider: "notion",
      keyId: `user-${id}`,
      encryptedValue: await encryptSecret(key, plaintext, credentialPlace(id)),
      metadata: {},
      revokedAt: revoked ? new Date("2026-03-01T00:00:00.000Z") : null,
    });
    return id;
  }

  test("re-encrypts a live row without moving it", async () => {
    const store = createCredentialStore(database);
    const id = await liveCredential("rt-1");

    await store.updateSecret(
      id,
      await encryptSecret(key, "rt-2", credentialPlace(id)),
    );

    // The same row, addressed by the same id everything else already holds, now carrying the new
    // token — and still live, because nothing about the grant changed.
    const stored = await store.readSecret(id);
    expect(stored?.revokedAt).toBeNull();
    await expect(
      decryptSecret(key, stored?.encryptedValue ?? "", credentialPlace(id)),
    ).resolves.toBe("rt-2");
  });

  test("refuses a revoked row rather than bringing it back to life", async () => {
    const store = createCredentialStore(database);
    const id = await liveCredential("rt-1", true);

    await expect(
      store.updateSecret(
        id,
        await encryptSecret(key, "rt-2", credentialPlace(id)),
      ),
    ).rejects.toThrow("Credential was not found or is revoked");
    // Untouched: a withdrawn grant must not become usable again by being written through.
    const stored = await store.readSecret(id);
    await expect(
      decryptSecret(key, stored?.encryptedValue ?? "", credentialPlace(id)),
    ).resolves.toBe("rt-1");
  });

  test("refuses a row that is not there", async () => {
    await expect(
      createCredentialStore(database).updateSecret(
        randomUUID(),
        await encryptSecret(key, "rt-2", credentialPlace(randomUUID())),
      ),
    ).rejects.toThrow("Credential was not found or is revoked");
  });

  /**
   * The write joins the caller's transaction when it is handed one.
   *
   * A rotating vendor is spent under a row lock the caller took, and the re-encryption has to be
   * part of that transaction: on its own connection it would commit whether or not the caller's
   * transaction did, and — with every pooled connection inside such a transaction — would wait for a
   * connection that only the caller could release.
   */
  test("joins a caller's transaction, so a rollback takes the new secret with it", async () => {
    const store = createCredentialStore(database);
    const id = await liveCredential("rt-1");

    await expect(
      database.transaction(async (transaction) => {
        await store.updateSecret(
          id,
          await encryptSecret(key, "rt-2", credentialPlace(id)),
          transaction,
        );
        throw new Error("the caller changed its mind");
      }),
    ).rejects.toThrow("the caller changed its mind");

    const stored = await store.readSecret(id);
    await expect(
      decryptSecret(key, stored?.encryptedValue ?? "", credentialPlace(id)),
    ).resolves.toBe("rt-1");
  });
});

describe("admin credential API", () => {
  test("returns only credential status and metadata", async () => {
    const app = createApp(
      config,
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: { id: "admin", email: "admin@openbot.test" },
          }),
        },
      },
      { rolesForUser: async () => ["admin"] },
      undefined,
      {
        list: async () => [
          {
            id: "credential-1",
            kind: "model",
            provider: "openai",
            keyId: "primary",
            metadata: { label: "Production OpenAI" },
            revokedAt: null,
          },
        ],
      },
    );

    const response = await app.request(
      "http://openbot.local/api/admin/credentials",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      credentials: [
        {
          id: "credential-1",
          kind: "model",
          provider: "openai",
          keyId: "primary",
          metadata: { label: "Production OpenAI" },
          revokedAt: null,
        },
      ],
    });
  });

  test("accepts plaintext only on credential creation and returns safe status", async () => {
    const created: unknown[] = [];
    const app = createApp(
      config,
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: { id: "admin", email: "admin@openbot.test" },
          }),
        },
      },
      { rolesForUser: async () => ["admin"] },
      undefined,
      {
        list: async () => [],
        create: async (input) => {
          created.push(input);
          return {
            id: "credential-1",
            kind: input.kind,
            provider: input.provider,
            keyId: input.keyId,
            metadata: input.metadata,
            revokedAt: null,
          };
        },
        rotate: async () => {
          throw new Error("unused");
        },
        revoke: async () => {
          throw new Error("unused");
        },
      },
    );

    const response = await app.request(
      "http://openbot.local/api/admin/credentials",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "model",
          provider: "openai",
          keyId: "primary",
          metadata: { label: "Production OpenAI" },
          plaintext: "openai-secret-value",
        }),
      },
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      credential: {
        id: "credential-1",
        kind: "model",
        provider: "openai",
        keyId: "primary",
        metadata: { label: "Production OpenAI" },
        revokedAt: null,
      },
    });
    expect(created).toEqual([
      {
        kind: "model",
        provider: "openai",
        keyId: "primary",
        metadata: { label: "Production OpenAI" },
        plaintext: "openai-secret-value",
        actorUserId: "admin",
      },
    ]);
  });

  test("rotates and revokes through write-only administrator operations", async () => {
    const calls: string[] = [];
    const app = createApp(
      config,
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: { id: "admin", email: "admin@openbot.test" },
          }),
        },
      },
      { rolesForUser: async () => ["admin"] },
      undefined,
      {
        list: async () => [],
        create: async () => {
          throw new Error("not used");
        },
        rotate: async (input) => {
          calls.push(`rotate:${input.previousCredentialId}`);
          return {
            id: "credential-new",
            kind: input.kind,
            provider: input.provider,
            keyId: input.keyId,
            metadata: input.metadata,
            revokedAt: null,
          };
        },
        revoke: async (id) => {
          calls.push(`revoke:${id}`);
          return { id, revokedAt: new Date("2026-08-13T12:00:00.000Z") };
        },
      },
    );

    const rotate = await app.request(
      "http://openbot.local/api/admin/credentials/credential-old/rotate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "model",
          provider: "openai",
          keyId: "secondary",
          metadata: {},
          plaintext: "rotated-secret",
        }),
      },
    );
    const revoke = await app.request(
      "http://openbot.local/api/admin/credentials/credential-new/revoke",
      { method: "POST" },
    );

    expect(rotate.status).toBe(200);
    expect(revoke.status).toBe(200);
    expect(calls).toEqual(["rotate:credential-old", "revoke:credential-new"]);
    expect(await rotate.text()).not.toContain("rotated-secret");
  });

  /*
   * Escouade (#175) : Administration > Identifiants refuse une clé de genre « Modèle » tant que
   * l'adresse du fournisseur du paquet n'est pas écrite. Sans elle, la clé ne servirait jamais
   * (`resolveModelApiKey`), et l'enregistrer ferait croire le contraire. Le coffre n'est pas touché.
   */
  test("refuses a model key while its provider's address is not written", async () => {
    const reached: string[] = [];
    const store = new Proxy(
      {},
      {
        get: (_target, name) => async () => {
          reached.push(String(name));
          throw new Error("the vault was reached");
        },
      },
    ) as Parameters<typeof createCredentialAdminService>[1];
    const audit = {} as Parameters<typeof createCredentialAdminService>[2];
    const refusalFor = (variable: string) =>
      `Aucune adresse de modèle n'est écrite pour ce déploiement : la clé n'a pas été enregistrée. L'exploitant écrit ${variable} dans la configuration du serveur, puis redémarre Escouade.`;
    const app = createApp(
      config,
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: { id: "admin", email: "admin@openbot.test" },
          }),
        },
      },
      { rolesForUser: async () => ["admin"] },
      undefined,
      createCredentialAdminService(key, store, audit, {
        provider: "openai",
        environment: { OPENAI_BASE_URL: "  " },
      }),
    );
    const body = JSON.stringify({
      kind: "model",
      provider: "Albert",
      keyId: "openai-api-key",
      metadata: {},
      plaintext: "albert-secret-value",
    });

    for (const path of ["", "/credential-old/rotate"]) {
      const response = await app.request(
        `http://openbot.local/api/admin/credentials${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        },
      );
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: refusalFor("OPENAI_BASE_URL"),
      });
    }
    expect(reached).toEqual([]);

    // The provider is the package's: on Anthropic, its own variable is named.
    await expect(
      createCredentialAdminService(key, store, audit, {
        provider: "anthropic",
        environment: { OPENAI_BASE_URL: "https://albert.test/v1" },
      }).create(JSON.parse(body)),
    ).rejects.toThrow(refusalFor("ANTHROPIC_BASE_URL"));
    expect(reached).toEqual([]);

    // Written, the key goes to the vault; a connector never needed a model address.
    await expect(
      createCredentialAdminService(key, store, audit, {
        provider: "openai",
        environment: { OPENAI_BASE_URL: "https://albert.test/v1" },
      }).create(JSON.parse(body)),
    ).rejects.toThrow("the vault was reached");
    await expect(
      createCredentialAdminService(key, store, audit, {
        provider: "openai",
        environment: {},
      }).create({ ...JSON.parse(body), kind: "connector" }),
    ).rejects.toThrow("the vault was reached");
  });
});

/**
 * Escouade (#357) : une valeur chiffrée par `KEY_ENCRYPTION_KEY` ne se lit qu'à sa place.
 *
 * Avant, une enveloppe ne disait ni sa ligne ni son champ : quelqu'un qui peut écrire en base, sans
 * connaître la clé, pouvait recopier celle d'un secret dans une autre ligne et la faire déchiffrer
 * là. La place entre maintenant dans les données associées d'AES-GCM.
 */
describe("Escouade (#357) : chaque enveloppe liée à sa place", () => {
  const plain = "secret-de-test-357";
  const here = credentialPlace("ligne-a");
  // Escouade (#363) : la version 2 s'écrit sans réglage (ENVELOPE_WRITE_VERSION), comme en service.

  test("une enveloppe liée se lit à sa place", async () => {
    const envelope = await encryptSecret(key, plain, here);
    expect(JSON.parse(envelope).version).toBe(2);
    await expect(decryptSecret(key, envelope, here)).resolves.toBe(plain);
  });

  test("une enveloppe d'avant #357, sans place, se lit toujours", async () => {
    // L'ancien format, écrit par l'ancien code (recopié dans tests/support) : ce que garde une
    // installation en service.
    const envelope = await legacyEnvelope(key, plain);
    expect(JSON.parse(envelope).version).toBe(1);
    await expect(decryptSecret(key, envelope, here)).resolves.toBe(plain);
  });

  test("déplacée vers une autre ligne de la même table, elle est refusée", async () => {
    const envelope = await encryptSecret(key, plain, here);
    await expect(
      decryptSecret(key, envelope, credentialPlace("ligne-b")),
    ).rejects.toThrow();
  });

  test("déplacée vers un autre champ ou une autre table, elle est refusée", async () => {
    const envelope = await encryptSecret(key, plain, here);
    for (const elsewhere of [
      { table: "credentials", field: "metadata", row: ["ligne-a"] },
      { table: "sso_providers", field: "oidc_config", row: ["ligne-a"] },
      { table: "sso_providers", field: "saml_config", row: ["ligne-a"] },
    ]) {
      await expect(decryptSecret(key, envelope, elsewhere)).rejects.toThrow();
    }
  });

  test("sa version réécrite en 1 ne la fait pas lire sans place", async () => {
    const downgraded = JSON.stringify({
      ...JSON.parse(await encryptSecret(key, plain, here)),
      version: 1,
    });
    await expect(decryptSecret(key, downgraded, here)).rejects.toThrow();
  });

  test("deux places dont les morceaux se recollent pareil restent deux places", async () => {
    // Les clés du coffre contiennent des deux-points (`<personne>:<compte>:<id>`).
    const envelope = await encryptSecret(key, plain, {
      table: "t",
      field: "f",
      row: ["a:b", "c"],
    });
    await expect(
      decryptSecret(key, envelope, {
        table: "t",
        field: "f",
        row: ["a", "b:c"],
      }),
    ).rejects.toThrow();
  });

  describe("dans le coffre (`credentials`)", () => {
    const service = (audited: unknown[] = []) => ({
      encryptionKey: key,
      store: createCredentialStore(database),
      auditStore: {
        insert: async (event: unknown) => {
          audited.push(event);
        },
      },
    });

    test("une clé posée par l'administrateur est chiffrée pour l'id de sa ligne", async () => {
      const keyId = `lie-${randomUUID()}`;
      const created = await createCredential(service(), {
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        plaintext: plain,
      });
      credentialIds.push(created.id);
      const [row] = await database
        .select({ encryptedValue: credentials.encryptedValue })
        .from(credentials)
        .where(eq(credentials.id, created.id));
      expect(JSON.parse(row?.encryptedValue ?? "{}").version).toBe(2);
      await expect(
        decryptSecret(
          key,
          row?.encryptedValue ?? "",
          credentialPlace(created.id),
        ),
      ).resolves.toBe(plain);
      await expect(
        resolveModelApiKey({
          encryptionKey: key,
          reader: createCredentialStore(database),
          provider: "openai",
          keyId,
          environment: { OPENAI_BASE_URL: "https://albert.test/v1" },
        }),
      ).resolves.toBe(plain);
    });

    test("l'enveloppe de la ligne révoquée, recopiée dans la ligne vivante de la même clé, est refusée", async () => {
      // La même clé (kind, provider, keyId) pour les deux lignes : seule la ligne les distingue.
      const keyId = `rejeu-${randomUUID()}`;
      const first = await createCredential(service(), {
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        plaintext: "ancienne-cle-357",
      });
      const second = await rotateCredential(service(), {
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        plaintext: "nouvelle-cle-357",
        previousCredentialId: first.id,
      });
      credentialIds.push(first.id, second.id);
      const [old] = await database
        .select({ encryptedValue: credentials.encryptedValue })
        .from(credentials)
        .where(eq(credentials.id, first.id));

      // Une écriture directe en base, sans la clé : l'ancienne enveloppe dans la ligne vivante.
      await database
        .update(credentials)
        .set({ encryptedValue: old?.encryptedValue ?? "" })
        .where(eq(credentials.id, second.id));

      const store = createCredentialStore(database);
      await expect(
        decryptCredentialForUse(key, store, second.id),
      ).rejects.toThrow();
      await expect(
        resolveModelApiKey({
          encryptionKey: key,
          reader: store,
          provider: "openai",
          keyId,
          environment: {},
        }),
      ).rejects.toThrow();
    });

    test("l'enveloppe d'une autre ligne du coffre, recopiée ici, est refusée", async () => {
      const store = createCredentialStore(database);
      const a = await createCredential(service(), {
        kind: "connector",
        provider: "test-357",
        keyId: `a-${randomUUID()}`,
        metadata: {},
        plaintext: "jeton-de-a-357",
      });
      const b = await createCredential(service(), {
        kind: "connector",
        provider: "test-357",
        keyId: `b-${randomUUID()}`,
        metadata: {},
        plaintext: "jeton-de-b-357",
      });
      credentialIds.push(a.id, b.id);
      const [ofA] = await database
        .select({ encryptedValue: credentials.encryptedValue })
        .from(credentials)
        .where(eq(credentials.id, a.id));
      await database
        .update(credentials)
        .set({ encryptedValue: ofA?.encryptedValue ?? "" })
        .where(eq(credentials.id, b.id));

      await expect(decryptCredentialForUse(key, store, b.id)).rejects.toThrow();
      await expect(decryptCredentialForUse(key, store, a.id)).resolves.toBe(
        "jeton-de-a-357",
      );
    });

    test("une ligne d'avant #357 se lit, et sa rotation l'écrit liée à sa nouvelle ligne", async () => {
      const id = randomUUID();
      const keyId = `ancienne-${id}`;
      credentialIds.push(id);
      await database.insert(credentials).values({
        id,
        kind: "model",
        provider: "openai",
        keyId,
        encryptedValue: await legacyEnvelope(key, "cle-v1-357"),
        metadata: {},
      });
      const store = createCredentialStore(database);
      await expect(decryptCredentialForUse(key, store, id)).resolves.toBe(
        "cle-v1-357",
      );

      const rotated = await rotateCredential(service(), {
        kind: "model",
        provider: "openai",
        keyId,
        metadata: {},
        plaintext: "cle-v2-357",
        previousCredentialId: id,
      });
      credentialIds.push(rotated.id);
      const [row] = await database
        .select({ encryptedValue: credentials.encryptedValue })
        .from(credentials)
        .where(eq(credentials.id, rotated.id));
      expect(JSON.parse(row?.encryptedValue ?? "{}").version).toBe(2);
      await expect(
        decryptCredentialForUse(key, store, rotated.id),
      ).resolves.toBe("cle-v2-357");
    });

    test("la base refuse une enveloppe liée sans l'id pour lequel elle a été chiffrée", async () => {
      await expect(
        createCredentialStore(database).create({
          kind: "connector",
          provider: "test-357",
          keyId: `sans-id-${randomUUID()}`,
          metadata: {},
          encryptedValue: await encryptSecret(key, plain, here),
        }),
      ).rejects.toThrow("needs the id it was bound to");
    });
  });
});

/**
 * Escouade (#363) : le second temps de #357. Toute écriture est en version 2, liée à sa place, et
 * une valeur de version 1 passe en version 2 à sa prochaine écriture. Sans réglage : ce que ces
 * tests voient est ce qu'écrit le serveur. La version 1 qu'ils lisent est écrite par l'ancien code,
 * recopié dans tests/support (`legacyEnvelope`, `legacySeal`).
 */
describe("Escouade (#363) : cette version écrit la version 2", () => {
  const plain = "secret-de-test-363";
  const here = credentialPlace("ligne-363");
  const service = () => ({
    encryptionKey: key,
    store: createCredentialStore(database),
    auditStore: { insert: async () => {} },
  });

  test("ce qu'écrit encryptSecret est de version 2, lié à sa place ; l'image d'avant #357 ne le lit pas", async () => {
    expect(ENVELOPE_WRITE_VERSION).toBe(2);
    const envelope = await encryptSecret(key, plain, here);
    expect(JSON.parse(envelope).version).toBe(2);
    // v0.2.11 lit la version 2 à sa place, avec ce même `decryptSecret` : y revenir est sûr.
    await expect(decryptSecret(key, envelope, here)).resolves.toBe(plain);
    await expect(
      decryptSecret(key, envelope, credentialPlace("ligne-autre")),
    ).rejects.toThrow();
    // La lecture de `main` avant #357 (tests/support) ne la lit pas : revenir plus loin que v0.2.11
    // demande de restaurer une sauvegarde.
    await expect(legacyOpen(key, envelope)).rejects.toThrow(
      "Credential envelope is invalid",
    );
  });

  test("dans le coffre, une clé posée et la rotation d'une ligne de version 1 sont en version 2, liées à leur ligne", async () => {
    const store = createCredentialStore(database);
    const created = await createCredential(service(), {
      kind: "model",
      provider: "openai",
      keyId: `v2-${randomUUID()}`,
      metadata: {},
      plaintext: "cle-posee-363",
    });
    credentialIds.push(created.id);

    // Une ligne écrite avant #363 (jusqu'à v0.2.11) : version 1, sans place.
    const id = randomUUID();
    const keyId = `ancienne-v1-${id}`;
    credentialIds.push(id);
    await database.insert(credentials).values({
      id,
      kind: "model",
      provider: "openai",
      keyId,
      encryptedValue: await legacyEnvelope(key, "cle-ancienne-363"),
      metadata: {},
    });
    await expect(decryptCredentialForUse(key, store, id)).resolves.toBe(
      "cle-ancienne-363",
    );
    const rotated = await rotateCredential(service(), {
      kind: "model",
      provider: "openai",
      keyId,
      metadata: {},
      plaintext: "cle-tournee-363",
      previousCredentialId: id,
    });
    credentialIds.push(rotated.id);

    for (const [rowId, value] of [
      [created.id, "cle-posee-363"],
      [rotated.id, "cle-tournee-363"],
    ] as const) {
      const [row] = await database
        .select({ encryptedValue: credentials.encryptedValue })
        .from(credentials)
        .where(eq(credentials.id, rowId));
      const envelope = row?.encryptedValue ?? "";
      expect({ rowId, version: JSON.parse(envelope).version }).toEqual({
        rowId,
        version: 2,
      });
      await expect(decryptCredentialForUse(key, store, rowId)).resolves.toBe(
        value,
      );
      await expect(
        decryptSecret(key, envelope, credentialPlace(randomUUID())),
      ).rejects.toThrow();
      await expect(legacyOpen(key, envelope)).rejects.toThrow(
        "Credential envelope is invalid",
      );
    }
  });

  test("une valeur scellée est de version 2, liée à son usage ; celle que v0.2.11 a scellée en version 1 s'ouvre encore", async () => {
    const label = "identity-github-connect";
    const sealed = await seal(plain, key, label);
    expect(
      JSON.parse(Buffer.from(sealed, "base64url").toString("utf8")).version,
    ).toBe(2);
    expect(await unseal(sealed, key, label)).toBe(plain);
    expect(await unseal(sealed, key, "mcp-oauth-connect")).toBeNull();

    // Scellée avant le déploiement, en route dans une adresse pendant qu'il se fait.
    const before = await legacySeal(plain, key, label);
    expect(
      JSON.parse(Buffer.from(before, "base64url").toString("utf8")).version,
    ).toBe(1);
    expect(await unseal(before, key, label)).toBe(plain);
  });
});

afterAll(async () => {
  await database.$client.close();
});
