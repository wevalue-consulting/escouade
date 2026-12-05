// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { throwawayDatabases } from "./support/bases-jetables";
import { testDatabaseUrl } from "./support/database";

/**
 * Les bases jetables de `support/bases-jetables.ts` (#243, #254) : chacune est supprimée à la sortie
 * du cas qui la tient, même quand il échoue. Quand une suppression résiste, les autres sont tentées
 * quand même.
 */

const databases = throwawayDatabases("openbot_jetable");
afterAll(() => databases.dropRemaining());

const administrative = new URL(testDatabaseUrl());
administrative.pathname = "/postgres";

async function exists(name: string) {
  const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
  try {
    const [row] = await admin<{ found: boolean }[]>`
      select exists (select 1 from pg_database where datname = ${name}) as found
    `;
    return row?.found === true;
  } finally {
    await admin.end({ timeout: 5 });
  }
}

describe("une base jetable", () => {
  test("est supprimée à la sortie du bloc qui la tient", async () => {
    let name = "";
    {
      await using database = await databases.create();
      name = database.name;
      expect(await exists(name)).toBe(true);
    }
    expect(await exists(name)).toBe(false);
    expect(databases.remaining()).toEqual([]);
  });

  test("est supprimée aussi quand le cas échoue, après la fermeture de son client", async () => {
    let name = "";
    const failure = await (async () => {
      await using database = await databases.create();
      name = database.name;
      const client = postgres(database.url, { max: 1, onnotice: () => {} });
      try {
        await client`create table "trace" ("id" text primary key)`;
        throw new Error("le cas échoue");
      } finally {
        await client.end({ timeout: 5 });
      }
    })().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect((failure as Error).message).toBe("le cas échoue");
    expect(name).not.toBe("");
    expect(await exists(name)).toBe(false);
    expect(databases.remaining()).toEqual([]);
  });

  test("qui résiste à sa suppression n'empêche pas celle des suivantes, et l'échec la nomme", async () => {
    const database = await databases.create();
    // Un nom que Postgres refuse : le guillemet ouvre un identifiant que rien ne ferme.
    const refused = `${database.name}"`;

    const failure = await databases.drop([refused, database.name]).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as Error).message).toBe(
      `Bases jetables non supprimées : ${refused}`,
    );
    expect(await exists(database.name)).toBe(false);
    expect(databases.remaining()).toEqual([]);
  });
});
