// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrationClient } from "../scripts/migrate";
import { createDatabase } from "../src/db/client";
import { throwawayDatabases } from "./support/bases-jetables";

const databases = throwawayDatabases("migration_tls");
afterAll(() => databases.dropRemaining());

function migrate(url: string) {
  const result = Bun.spawnSync(
    [process.execPath, "--no-env-file", "scripts/migrate.ts"],
    {
      cwd: join(import.meta.dir, ".."),
      env: { DATABASE_URL: url },
      timeout: 15000,
    },
  );
  return {
    code: result.exitCode,
    output: result.stdout.toString() + result.stderr.toString(),
  };
}

test("la racine privée et le nom vont au pilote TLS, pas à la session PostgreSQL", async () => {
  const directory = await mkdtemp(join(tmpdir(), "migration-tls-"));
  try {
    const file = join(directory, "autorité privée.pem");
    await writeFile(file, "racine de test");
    const client = migrationClient(
      `postgresql://test:p%40ss@127.0.0.1/test?sslmode=verify-full&sslrootcert=${encodeURIComponent(file)}&application_name=migration&connect_timeout=8`,
    );
    try {
      expect(client.options.ssl).toEqual({
        host: "127.0.0.1",
        ca: "racine de test",
        rejectUnauthorized: true,
      });
      expect(client.options.connection).toEqual({
        application_name: "migration",
      });
      expect(client.options.connect_timeout).toBe(8);
      expect(client.options.max).toBe(1);
    } finally {
      await client.end();
    }
  } finally {
    await rm(directory, { recursive: true });
  }
});

test.each([
  "postgres://test:secret@localhost:invalide/test",
  "postgres://test:secret@localhost/test?sslmode=verify-full&sslrootcert=/absent/secret",
  "postgres://test:secret@localhost/test?sslmode=require&sslrootcert=/secret",
  "postgres://test:secret@localhost/test?sslmode=secret",
])("une adresse refusée ne paraît pas dans les journaux", (url) => {
  const { code, output } = migrate(url);
  expect(code).toBe(1);
  expect(output).toContain("DATABASE_URL");
  expect(output).not.toMatch(/secret|postgres:\/\/|migrations-applied/);
});

test("la commande respecte le mode TLS demandé et ne rejoue aucune migration", async () => {
  await using base = await databases.create();
  const url = new URL(base.url);
  url.searchParams.set("application_name", "migration_locale");
  url.searchParams.set("sslmode", "disable");
  const client = migrationClient(url.href);
  try {
    const [session] = await client`
      select current_setting('application_name') as nom, current_setting('ssl') as tls
    `;
    expect(session.nom).toBe("migration_locale");
    const ca = process.env.TEST_MIGRATION_CA;
    if (ca) {
      // Instance locale à certificat pour localhost uniquement (docs/development.md).
      expect(url.hostname).toBe("localhost");
      expect(session.tls).toBe("on");
      url.searchParams.set("sslmode", "verify-full");
      const unknownCA = new URL(url);
      url.searchParams.set("sslrootcert", ca);
      const wrongHost = new URL(url);
      wrongHost.hostname = "127.0.0.1";
      for (const invalid of [unknownCA, wrongHost]) {
        const { code, output } = migrate(invalid.href);
        expect(code).toBe(1);
        expect(output).not.toContain(ca);
        expect(output).not.toMatch(/postgres(?:ql)?:\/\/|migrations-applied/);
        const server = createDatabase(invalid.href);
        try {
          await expect(async () => await server.$client`select 1`).toThrow();
        } finally {
          await server.$client.end();
        }
      }
      const server = createDatabase(url.href);
      try {
        const [row] =
          await server.$client`select ssl from pg_stat_ssl where pid = pg_backend_pid()`;
        expect(row.ssl).toBe(true);
      } finally {
        await server.$client.end();
      }
    } else if (session.tls === "off") {
      for (const mode of ["require", "verify-full"]) {
        const secure = new URL(url);
        secure.searchParams.set("sslmode", mode);
        const { code, output } = migrate(secure.href);
        expect(code).toBe(1);
        expect(output).not.toMatch(/postgres(?:ql)?:\/\/|migrations-applied/);
      }
    }
    const [before] =
      await client`select to_regclass('drizzle.__drizzle_migrations') as journal`;
    expect(before.journal).toBeNull();
    expect(migrate(url.href).code).toBe(0);
    const journal = () =>
      client`select * from drizzle.__drizzle_migrations order by id`;
    const applied = await journal();
    expect(applied.length).toBeGreaterThan(0);
    expect(migrate(ca ? url.href : base.url).code).toBe(0);
    expect([...(await journal())]).toEqual([...applied]);
  } finally {
    await client.end();
  }
}, 30000);
