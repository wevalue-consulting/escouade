import { afterAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { revokedAccess, sessions, users } from "../src/db/schema";
import { retireOwnedAccounts } from "../src/identity/retire";
import { createPeopleStore } from "../src/people/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

const suite = randomUUID().slice(0, 8);
const adminId = `offboarding-admin-${suite}`;
const memberId = `offboarding-member-${suite}`;
const memberEmail = `${memberId}@openbot.test`;
/** #522 : une seconde personne, pour que son test tienne seul. */
const unrecordedId = `offboarding-unrecorded-${suite}`;
const unrecordedEmail = `${unrecordedId}@openbot.test`;
/** #559 : une troisième, dont le retrait échoue en partie. */
const failingId = `offboarding-failing-${suite}`;
const failingEmail = `${failingId}@openbot.test`;

const ADMIN = {
  id: adminId,
  email: `${adminId}@openbot.test`,
  name: "An Administrator",
  image: null,
};

afterAll(async () => {
  await database
    .delete(revokedAccess)
    .where(
      inArray(revokedAccess.email, [
        memberEmail,
        unrecordedEmail,
        failingEmail,
      ]),
    );
  await database.delete(sessions).where(eq(sessions.userId, memberId));
  await database
    .delete(users)
    .where(inArray(users.id, [adminId, memberId, unrecordedId, failingId]));
});

function appFor(
  retire: () => Promise<{ retired: number; notRecorded?: number }>,
  member = memberId,
) {
  const events: string[] = [];
  const store = createPeopleStore(database, [], retire);
  const auditStore = {
    insert: async (event: { eventType: string }) => {
      events.push(event.eventType);
    },
  };

  const app = createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never,
    { rolesForUser: async () => ["admin"] },
    ...(Array.from({ length: 9 }) as never[]),
    auditStore as never,
    ...(Array.from({ length: 4 }) as never[]),
    store as never,
  );

  return {
    events,
    remove: () =>
      app.request(`http://openbot.test/api/admin/people/${member}/access`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revoked: true }),
      }),
  };
}

test("a broker that will not answer still leaves the removal on the trail, and asking again finishes it", async () => {
  await database
    .insert(users)
    .values([
      {
        id: adminId,
        email: ADMIN.email,
        name: "An Administrator",
        emailVerified: true,
      },
      {
        id: memberId,
        email: memberEmail,
        name: "A Member",
        emailVerified: true,
      },
    ])
    .onConflictDoNothing();
  await database.insert(sessions).values({
    id: `${memberId}-session`,
    userId: memberId,
    token: `${memberId}-token`,
    expiresAt: new Date(Date.now() + 86_400_000),
  });

  let attempts = 0;
  const { events, remove } = appFor(async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error("composio: 503 Service Unavailable");
    }
    return { retired: 0 };
  });

  expect((await remove()).status).toBe(500);

  const denied = await database
    .select({ email: revokedAccess.email })
    .from(revokedAccess)
    .where(eq(revokedAccess.email, memberEmail));
  expect(denied).toHaveLength(1);
  expect(
    await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, memberId)),
  ).toEqual([]);
  expect(events).toEqual(["person.access_revoked"]);

  expect((await remove()).status).toBe(200);
  expect(attempts).toBe(2);
  expect(events).toEqual(["person.access_revoked"]);
});

/*
 * Escouade (#522) : le retrait des connecteurs est allé au bout, mais le registre a manqué une de
 * ses lignes. La personne est retirée, la réponse le dit (200), et compte à part ce que le registre
 * n'a pas pu inscrire : le magasin des personnes le rend à la route.
 */
test("a retirement the audit log could not fully record answers 200, and counts what it missed", async () => {
  await database
    .insert(users)
    .values([
      {
        id: adminId,
        email: ADMIN.email,
        name: "An Administrator",
        emailVerified: true,
      },
      {
        id: unrecordedId,
        email: unrecordedEmail,
        name: "Another Member",
        emailVerified: true,
      },
    ])
    .onConflictDoNothing();

  const { events, remove } = appFor(
    async () => ({ retired: 2, notRecorded: 1 }),
    unrecordedId,
  );
  const response = await remove();

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    person: { id: unrecordedId, revoked: true },
    notRecorded: 1,
  });
  expect(events).toEqual(["person.access_revoked"]);
});

/*
 * Escouade (#559) : le même retrait des connecteurs, allé au bout avec une ligne manquée au
 * registre, mais les comptes reliés échouent. Par le vrai `retireOwnedAccounts` et le vrai magasin
 * des personnes, comme `index.ts` les branche : la personne est retirée, la réponse dit l'échec
 * (500), et compte quand même ce que le registre a manqué. Avant, ce nombre se perdait.
 */
test("a retirement that fails in another part still counts what the audit log missed", async () => {
  await database
    .insert(users)
    .values([
      {
        id: adminId,
        email: ADMIN.email,
        name: "An Administrator",
        emailVerified: true,
      },
      {
        id: failingId,
        email: failingEmail,
        name: "A Third Member",
        emailVerified: true,
      },
    ])
    .onConflictDoNothing();

  const ran: string[] = [];
  const { events, remove } = appFor(
    () =>
      retireOwnedAccounts({
        plugins: async () => {
          ran.push("plugins");
          return { retired: 2, notRecorded: 1 };
        },
        identities: async () => {
          ran.push("identities");
          throw new Error("vault down");
        },
      }),
    failingId,
  );
  const spy = spyOn(console, "error").mockImplementation(() => {});
  let response: Response;
  try {
    response = await remove();
  } finally {
    spy.mockRestore();
  }

  expect(ran).toEqual(["plugins", "identities"]);
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({
    code: "people.retire_failed",
    notRecorded: 1,
  });
  // L'accès est bien retiré : la personne ne revient pas.
  expect(
    await database
      .select({ email: revokedAccess.email })
      .from(revokedAccess)
      .where(eq(revokedAccess.email, failingEmail)),
  ).toHaveLength(1);
  expect(events).toEqual(["person.access_revoked"]);
});

afterAll(async () => {
  await database.$client.close();
});
