import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import {
  type AuditEventInput,
  type AuditStore,
  createAuditStore,
} from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  credentials,
  identityLinkChallenges,
  identityLinks,
} from "../src/db/schema";
import {
  retireIdentityLinks,
  retireOwnedAccounts,
} from "../src/identity/retire";
import { createIdentityStore, identityUserLock } from "../src/identity/store";
import { IdentityLinkError } from "../src/identity/types";
import { attendreUnVerrou } from "./support/attendre";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const vault = createCredentialStore(database);
const realm = `test-${randomUUID()}`;
const createdCredentials: string[] = [];
const users: string[] = [];
const ADMIN = "admin-remover";

afterAll(async () => {
  await database
    .delete(identityLinks)
    .where(like(identityLinks.realm, `${realm}%`));
  if (users.length)
    await database
      .delete(identityLinkChallenges)
      .where(inArray(identityLinkChallenges.userId, users));
  if (createdCredentials.length)
    await database
      .delete(credentials)
      .where(inArray(credentials.id, createdCredentials));
  await database.$client.close();
});

const user = () => {
  const id = randomUUID();
  users.push(id);
  return id;
};

function recorder() {
  const rows: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (event) => {
      rows.push(event);
    },
  };
  return { rows, store };
}

const statusOf = async (linkId: string) =>
  (
    await database
      .select()
      .from(identityLinks)
      .where(eq(identityLinks.id, linkId))
  )[0];

test("retiring a removed person's links revokes their tokens and keeps the rows", async () => {
  const userId = user();
  const credential = await vault.create({
    kind: "connector",
    provider: "github-user-token",
    keyId: randomUUID(),
    metadata: {},
    encryptedValue: "x",
  });
  createdCredentials.push(credential.id);
  const linkId = randomUUID();
  await database.insert(identityLinks).values({
    id: linkId,
    provider: "github",
    realm,
    subject: randomUUID(),
    userId,
    verifiedBy: "oauth",
    credentialId: credential.id,
    status: "active",
  });
  expect(await vault.isLive(credential.id)).toBe(true);
  const audit = recorder();

  expect(
    await retireIdentityLinks(
      database,
      vault,
      () => audit.store,
      userId,
      ADMIN,
    ),
  ).toEqual({ retired: 1 });

  expect(await vault.isLive(credential.id)).toBe(false);
  const row = await statusOf(linkId);
  expect(row?.userId).toBe(userId);
  expect(row?.credentialId).toBeNull();
  expect(row?.status).toBe("needs_reconnect");

  expect(audit.rows).toHaveLength(1);
  expect(audit.rows[0]).toMatchObject({
    eventType: "identity.link_retired",
    targetType: "identity_link",
    targetId: linkId,
    payload: {
      actor: ADMIN,
      owner: userId,
      provider: "github",
      reason: "person_removed",
      credentialRevoked: true,
    },
  });
  expect(audit.rows[0]?.actorUserId).toBeUndefined();
  const payload = JSON.stringify(audit.rows[0]?.payload);
  expect(payload).not.toContain(realm);
  expect(payload).not.toContain(credential.id);

  // A second pass changes nothing and records nothing.
  expect(
    await retireIdentityLinks(
      database,
      vault,
      () => audit.store,
      userId,
      ADMIN,
    ),
  ).toEqual({ retired: 0 });
  expect(audit.rows).toHaveLength(1);
});

test("a link without a credential is also marked needs_reconnect, and audited without its subject", async () => {
  const userId = user();
  const linkId = randomUUID();
  const subject = `U-${randomUUID()}`;
  await database.insert(identityLinks).values({
    id: linkId,
    provider: "slack",
    realm,
    subject,
    userId,
    verifiedBy: "challenge",
    status: "active",
  });
  const audit = recorder();

  expect(
    await retireIdentityLinks(
      database,
      vault,
      () => audit.store,
      userId,
      ADMIN,
    ),
  ).toEqual({ retired: 1 });

  const row = await statusOf(linkId);
  expect(row?.userId).toBe(userId);
  expect(row?.status).toBe("needs_reconnect");
  expect(audit.rows).toHaveLength(1);
  expect(audit.rows[0]).toMatchObject({
    eventType: "identity.link_retired",
    targetId: linkId,
    payload: {
      actor: ADMIN,
      owner: userId,
      provider: "slack",
      reason: "person_removed",
      credentialRevoked: false,
    },
  });
  const payload = JSON.stringify(audit.rows[0]?.payload);
  expect(payload).not.toContain(subject);
  expect(payload).not.toContain(realm);
});

test("a credential revoked before the removal is not reported as revoked by it", async () => {
  const userId = user();
  const credential = await vault.create({
    kind: "connector",
    provider: "github-user-token",
    keyId: randomUUID(),
    metadata: {},
    encryptedValue: "x",
  });
  createdCredentials.push(credential.id);
  await vault.revoke(credential.id);
  const linkId = randomUUID();
  await database.insert(identityLinks).values({
    id: linkId,
    provider: "github",
    realm,
    subject: randomUUID(),
    userId,
    verifiedBy: "oauth",
    credentialId: credential.id,
    status: "active",
  });
  const audit = recorder();

  expect(
    await retireIdentityLinks(
      database,
      vault,
      () => audit.store,
      userId,
      ADMIN,
    ),
  ).toEqual({ retired: 1 });

  expect((await statusOf(linkId))?.credentialId).toBeNull();
  expect(audit.rows[0]?.payload).toMatchObject({ credentialRevoked: false });
});

test("a directory remover is recorded in the payload only, never as the acting user", async () => {
  const userId = user();
  await database.insert(identityLinks).values({
    id: randomUUID(),
    provider: "slack",
    realm,
    subject: randomUUID(),
    userId,
    verifiedBy: "challenge",
    status: "active",
  });
  const audit = recorder();

  await retireIdentityLinks(
    database,
    vault,
    () => audit.store,
    userId,
    "scim:directory",
  );

  expect(audit.rows).toHaveLength(1);
  expect(audit.rows[0]?.actorUserId).toBeUndefined();
  expect(audit.rows[0]?.payload).toMatchObject({
    actor: "scim:directory",
    owner: userId,
  });
});

/*
 * Escouade (#909) : retirer les comptes reliés d'une personne retirée est un geste d'arrêt (#549). Il
 * se fait même quand le registre refuse une ligne : chaque lien est retiré, les autres lignes
 * s'écrivent, et la ligne refusée part au journal du serveur, sans la requête. Avant, une ligne
 * refusée défaisait tout le retrait, et les jetons de la personne retirée restaient vivants.
 */
test("an audit row that fails to write does not stop the retirement: every link is retired, the other row is written, and the missed one is logged", async () => {
  const userId = user();
  const linkIds = [randomUUID(), randomUUID()].sort();
  for (const id of linkIds)
    await database.insert(identityLinks).values({
      id,
      provider: "slack",
      realm: `${realm}-${id}`,
      subject: randomUUID(),
      userId,
      verifiedBy: "challenge",
      status: "active",
    });
  const written: AuditEventInput[] = [];
  let attempts = 0;
  const failing: AuditStore = {
    insert: async (event) => {
      attempts += 1;
      // Shaped as drizzle shapes a failed query: the statement and its values in the message.
      if (attempts === 1)
        throw Object.assign(
          new Error('Failed query: insert into "audit_events" values ($1)', {
            cause: new Error("the audit trail is unavailable"),
          }),
          { query: 'insert into "audit_events" values ($1)', params: [userId] },
        );
      // Written after the commit: the link it names is already retired.
      expect((await statusOf(event.targetId ?? ""))?.status).toBe(
        "needs_reconnect",
      );
      written.push(event);
    },
  };
  const logged: string[] = [];
  const before = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  try {
    expect(
      await retireIdentityLinks(database, vault, () => failing, userId, ADMIN),
    ).toEqual({ retired: 2, notRecorded: 1 });
  } finally {
    console.error = before;
  }

  for (const id of linkIds)
    expect((await statusOf(id))?.status).toBe("needs_reconnect");
  expect(attempts).toBe(2);
  expect(written.map((row) => row.targetId)).toEqual([linkIds[1]]);
  expect(logged).toHaveLength(1);
  expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({
    type: "identity-audit-write-failed",
    eventType: "identity.link_retired",
    targetId: linkIds[0],
  });
  expect(logged[0]).toContain("the audit trail is unavailable");
  expect(logged[0]).not.toContain("insert into");
  expect(logged[0]).not.toContain(userId);

  // Nothing left to retire, and nothing written twice.
  expect(
    await retireIdentityLinks(database, vault, () => failing, userId, ADMIN),
  ).toEqual({ retired: 0 });
  expect(attempts).toBe(2);
});

test("the audit trail's own store writes one row for each link retired", async () => {
  const userId = user();
  const linkId = randomUUID();
  await database.insert(identityLinks).values({
    id: linkId,
    provider: "slack",
    realm,
    subject: randomUUID(),
    userId,
    verifiedBy: "challenge",
    status: "active",
  });

  expect(
    await retireIdentityLinks(
      database,
      vault,
      (executor) => createAuditStore(executor),
      userId,
      ADMIN,
    ),
  ).toEqual({ retired: 1 });

  const rows = await database
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.targetId, linkId));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.eventType).toBe("identity.link_retired");
});

test("a pending challenge cannot be redeemed after the person is removed", async () => {
  const userId = user();
  const identities = createIdentityStore(database, vault);
  const { code } = await identities.issueChallenge(userId, "slack");

  await retireIdentityLinks(
    database,
    vault,
    () => recorder().store,
    userId,
    ADMIN,
  );

  const pending = await database
    .select()
    .from(identityLinkChallenges)
    .where(eq(identityLinkChallenges.userId, userId));
  expect(pending).toHaveLength(0);
  await expect(
    identities.redeemChallenge(code, {
      provider: "slack",
      realm,
      subject: randomUUID(),
    }),
  ).rejects.toBeInstanceOf(IdentityLinkError);
});

test("retirement waits on the per-person identity lock that issuing a code takes", async () => {
  const userId = user();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked = () => {};
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = database.transaction(async (transaction) => {
    await identityUserLock(transaction, userId);
    locked();
    await released;
  });
  await isLocked;
  let finished = false;
  const retiring = retireIdentityLinks(
    database,
    vault,
    () => recorder().store,
    userId,
    ADMIN,
  ).then((count) => {
    finished = true;
    return count;
  });
  await attendreUnVerrou();
  expect(finished).toBe(false);
  release();
  await holder;
  expect(await retiring).toEqual({ retired: 0 });
});

test("a plugin refusal still retires identity links, and is rethrown", async () => {
  const refusal = new Error("composio refused");
  const ran: string[] = [];
  await expect(
    retireOwnedAccounts({
      plugins: async () => {
        ran.push("plugins");
        throw refusal;
      },
      identities: async () => {
        ran.push("identities");
        return { retired: 2 };
      },
    }),
  ).rejects.toBe(refusal);
  expect(ran).toEqual(["plugins", "identities"]);
});

test("an identity failure still retires plugin connections, and is rethrown", async () => {
  const failure = new Error("vault down");
  const ran: string[] = [];
  await expect(
    retireOwnedAccounts({
      plugins: async () => {
        ran.push("plugins");
        return { retired: 1 };
      },
      identities: async () => {
        ran.push("identities");
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(ran).toEqual(["plugins", "identities"]);
});

test("both failing surfaces both", async () => {
  const first = new Error("plugins");
  const second = new Error("identities");
  const error = await retireOwnedAccounts({
    plugins: async () => {
      throw first;
    },
    identities: async () => {
      throw second;
    },
  }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors).toEqual([first, second]);
  // Callers log String(error), which must name both causes.
  expect(String(error)).toContain("plugins");
  expect(String(error)).toContain("identities");
});

test("both succeeding counts both", async () => {
  expect(
    await retireOwnedAccounts({
      plugins: async () => ({ retired: 2 }),
      identities: async () => ({ retired: 3 }),
    }),
  ).toEqual({ retired: 5 });
});

// Escouade (#522) : ce que le registre n'a pas pu inscrire pendant le retrait des connecteurs, qui
// est allé au bout, remonte avec le compte ; un retrait entièrement inscrit n'en dit rien.
test("the audit lines the plugin half could not write are counted beside what it retired", async () => {
  expect(
    await retireOwnedAccounts({
      plugins: async () => ({ retired: 2, notRecorded: 1 }),
      identities: async () => ({ retired: 3 }),
    }),
  ).toEqual({ retired: 5, notRecorded: 1 });
});

// Escouade (#909) : les lignes `identity.link_retired` refusées s'ajoutent à celles des connecteurs.
test("the audit lines the linked-account half could not write are counted with the plugin half's", async () => {
  expect(
    await retireOwnedAccounts({
      plugins: async () => ({ retired: 2, notRecorded: 1 }),
      identities: async () => ({ retired: 3, notRecorded: 2 }),
    }),
  ).toEqual({ retired: 5, notRecorded: 3 });
});
