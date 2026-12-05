// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { NOT_OURS, throwawayDatabases } from "./support/bases-jetables";
import { testDatabaseUrl } from "./support/database";

/**
 * Les bases jetables de `support/bases-jetables.ts` (#243, #254) : chacune est supprimée à la sortie
 * du cas qui la tient, même quand il échoue. Quand une suppression résiste, les autres sont tentées
 * quand même. Et l'utilitaire ne supprime jamais une base qu'il n'a pas créée.
 */

const databases = throwawayDatabases("openbot_jetable");
afterAll(() => databases.dropRemaining());

const administrative = new URL(testDatabaseUrl());
administrative.pathname = "/postgres";

async function asAdministrator<T>(run: (admin: postgres.Sql) => Promise<T>) {
  const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
  try {
    return await run(admin);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

const exists = (name: string) =>
  asAdministrator(async (admin) => {
    const [row] = await admin<{ found: boolean }[]>`
      select exists (select 1 from pg_database where datname = ${name}) as found
    `;
    return row?.found === true;
  });

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error as Error,
  );

describe("une base jetable", () => {
  test("est supprimée à la sortie du bloc qui la tient", async () => {
    let name = "";
    {
      await using database = await databases.create();
      name = database.name;
      expect(await exists(name)).toBe(true);
    }
    expect(await exists(name)).toBe(false);
    expect(databases.remaining()).not.toContain(name);
  });

  test("est supprimée aussi quand le cas échoue, après la fermeture de son client", async () => {
    let name = "";
    const order: string[] = [];
    const failure = await failureOf(
      (async () => {
        const created = await databases.create();
        name = created.name;
        // La même base, dont la suppression note le moment où le bloc la déclenche.
        await using database = {
          ...created,
          async [Symbol.asyncDispose]() {
            order.push("base supprimée");
            await created[Symbol.asyncDispose]();
          },
        };
        const client = postgres(database.url, { max: 1, onnotice: () => {} });
        try {
          await client`create table "trace" ("id" text primary key)`;
          throw new Error("le cas échoue");
        } finally {
          await client.end({ timeout: 5 });
          order.push("client fermé");
        }
      })(),
    );

    expect(failure?.message).toBe("le cas échoue");
    // Fermé avant : `WITH (FORCE)` n'a coupé aucune connexion du cas.
    expect(order).toEqual(["client fermé", "base supprimée"]);
    expect(await exists(name)).toBe(false);
    expect(databases.remaining()).not.toContain(name);
  });

  test("qui résiste à sa suppression n'empêche pas celle des suivantes, et l'échec la nomme avec sa raison", async () => {
    const stuck = await databases.create();
    const database = await databases.create();
    // Postgres refuse de supprimer une base modèle : un vrai refus, sur une base créée ici.
    await asAdministrator((admin) =>
      admin.unsafe(`ALTER DATABASE "${stuck.name}" IS_TEMPLATE true`),
    );
    try {
      const failure = await failureOf(
        databases.drop([stuck.name, database.name]),
      );

      expect(failure?.message).toStartWith(
        `Bases jetables non supprimées : ${stuck.name} (`,
      );
      expect(failure?.message).toContain("template");
      expect(await exists(database.name)).toBe(false);
      expect(databases.remaining()).toContain(stuck.name);
      expect(databases.remaining()).not.toContain(database.name);
    } finally {
      // Redevenue une base ordinaire, même si le cas a échoué plus haut : sinon ni ce cas ni le filet
      // de l'`afterAll` ne pourraient la supprimer.
      await asAdministrator((admin) =>
        admin.unsafe(`ALTER DATABASE "${stuck.name}" IS_TEMPLATE false`),
      );
    }

    // Elle part alors comme les autres.
    await databases.drop([stuck.name]);
    expect(await exists(stuck.name)).toBe(false);
    expect(databases.remaining()).not.toContain(stuck.name);
  });

  test("ne peut pas être une base que l'utilitaire n'a pas créée, même sous un nom de sa forme", async () => {
    // Créée à côté de l'utilitaire, sous un nom qu'il aurait pu faire : elle doit rester en place.
    const foreign = `openbot_jetable_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const malformed = `${foreign}"`;
    await asAdministrator((admin) =>
      admin.unsafe(`CREATE DATABASE "${foreign}"`),
    );
    try {
      const database = await databases.create();

      const failure = await failureOf(
        databases.drop([foreign, malformed, database.name]),
      );

      expect(failure?.message).toBe(
        `Bases jetables non supprimées : ${foreign} (${NOT_OURS}), ${malformed} (${NOT_OURS})`,
      );
      expect(await exists(foreign)).toBe(true);
      // Les noms refusés n'arrêtent pas la suppression d'une base créée ici.
      expect(await exists(database.name)).toBe(false);
      expect(databases.remaining()).not.toContain(database.name);
    } finally {
      await asAdministrator((admin) =>
        admin.unsafe(`DROP DATABASE IF EXISTS "${foreign}" WITH (FORCE)`),
      );
    }
  });
});
