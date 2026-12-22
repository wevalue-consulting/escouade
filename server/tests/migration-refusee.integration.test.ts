// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import {
  applyMigrations,
  MigrationDeniedError,
} from "../src/db/apply-migrations";
import { throwawayDatabases } from "./support/bases-jetables";

/**
 * Escouade (#1830) : une migration refusée faute de droits se dit comme telle, et n'envoie plus
 * chercher une panne de connexion.
 *
 * `scripts/migrate.ts` tourne pour de vrai, sur les migrations du dépôt, sous un compte ordinaire.
 * Les rôles sont globaux au serveur : un suffixe au hasard, et ils partent après leur base.
 */

const GENERIQUE =
  "Migration impossible. Vérifiez DATABASE_URL, le nom du serveur, le certificat TLS et les droits du rôle PostgreSQL.";
const RIEN_APPLIQUE =
  "Rien n'a été appliqué : la base est restée comme avant ce lancement. Que faire : docs/guide/rssi.md, « Une migration refusée faute de droits ».";

const bases = throwawayDatabases("refus1830");
afterAll(() => bases.dropRemaining());

/** Une base vide, et un compte ordinaire qui peut s'y connecter. */
async function site() {
  const base = await bases.create();
  const compte = `test1830_${randomBytes(5).toString("hex")}`;
  const motDePasse = randomBytes(16).toString("hex");
  const superutilisateur = postgres(base.url, { max: 1, onnotice: () => {} });
  await superutilisateur.unsafe(
    `CREATE ROLE "${compte}" LOGIN PASSWORD '${motDePasse}'`,
  );
  const url = new URL(base.url);
  url.username = compte;
  url.password = motDePasse;
  return {
    base,
    compte,
    motDePasse,
    superutilisateur,
    url: url.href,
    async [Symbol.asyncDispose]() {
      await superutilisateur.end({ timeout: 5 });
      await base[Symbol.asyncDispose]();
      const admin = new URL(base.url);
      admin.pathname = "/postgres";
      const client = postgres(admin.href, { max: 1, onnotice: () => {} });
      try {
        await client.unsafe(`DROP ROLE IF EXISTS "${compte}"`);
      } finally {
        await client.end({ timeout: 5 });
      }
    },
  };
}

function migrate(url: string) {
  const result = Bun.spawnSync(
    [process.execPath, "--no-env-file", "scripts/migrate.ts"],
    {
      cwd: join(import.meta.dir, ".."),
      env: { DATABASE_URL: url },
      timeout: 30_000,
    },
  );
  return {
    code: result.exitCode,
    sortie: (result.stdout.toString() + result.stderr.toString()).trim(),
  };
}

/** Ce que la base contient d'Escouade : les schémas du journal et les tables de `public`. */
async function contenu(client: postgres.Sql) {
  const lignes = await client<{ nom: string }[]>`
    select nspname as nom from pg_namespace where nspname = 'drizzle'
    union all
    select tablename from pg_tables where schemaname = 'public'
  `;
  return lignes.map((ligne) => ligne.nom);
}

describe("la connexion marche, PostgreSQL refuse un droit", () => {
  test("la migration refusée est nommée, et celles d'avant sont annulées avec elle", async () => {
    await using s = await site();
    // L'extension existe : `0000_schema` passe et crée ses tables. `0010` la retire, et seul son
    // propriétaire le peut. Le refus vient donc après des migrations réussies.
    await s.superutilisateur.unsafe(`
      CREATE EXTENSION vector;
      GRANT CREATE ON DATABASE "${s.base.name}" TO "${s.compte}";
      GRANT CREATE ON SCHEMA public TO "${s.compte}";
    `);

    const { code, sortie } = migrate(s.url);

    expect(code).toBe(1);
    // Au mot près : ni adresse, ni compte, ni mot de passe, ni texte du pilote.
    expect(sortie).toBe(
      `La connexion marche, mais PostgreSQL refuse au compte de DATABASE_URL, faute de droits (42501), la migration 0010_drop_the_document_index. ${RIEN_APPLIQUE}`,
    );
    expect(await contenu(s.superutilisateur)).toEqual([]);
  }, 30_000);

  test("un refus sur le journal des migrations n'accuse aucune migration", async () => {
    await using s = await site();
    // Sans `CREATE` sur la base, comme après une restauration qui ne reprend pas les droits de la base.
    const { code, sortie } = migrate(s.url);

    expect(code).toBe(1);
    expect(sortie).toBe(
      `La connexion marche, mais PostgreSQL refuse au compte de DATABASE_URL, faute de droits (42501), l'accès au journal des migrations (drizzle.__drizzle_migrations). ${RIEN_APPLIQUE}`,
    );
    expect(await contenu(s.superutilisateur)).toEqual([]);
  }, 30_000);

  test("un journal des migrations qui appartient à un autre compte se dit aussi, dès sa lecture", async () => {
    await using s = await site();
    // Une base migrée sous le superutilisateur, puis un compte ordinaire branché à sa place.
    expect(migrate(s.base.url).code).toBe(0);
    await s.superutilisateur.unsafe(
      `GRANT CREATE ON DATABASE "${s.base.name}" TO "${s.compte}"`,
    );

    expect(migrate(s.url)).toEqual({
      code: 1,
      sortie: `La connexion marche, mais PostgreSQL refuse au compte de DATABASE_URL, faute de droits (42501), l'accès au journal des migrations (drizzle.__drizzle_migrations). ${RIEN_APPLIQUE}`,
    });
  }, 30_000);
});

test("la page du guide que cite le message existe", async () => {
  const guide = await readFile(
    join(import.meta.dir, "..", "..", "docs", "guide", "rssi.md"),
    "utf8",
  );
  expect(guide).toContain("\n### Une migration refusée faute de droits\n");
});

describe("la connexion ne marche pas : le message d'avant", () => {
  test("sans droit CONNECT, que PostgreSQL refuse avec le même code 42501", async () => {
    await using s = await site();
    await s.superutilisateur.unsafe(
      `REVOKE CONNECT ON DATABASE "${s.base.name}" FROM PUBLIC`,
    );
    expect(migrate(s.url)).toEqual({ code: 1, sortie: GENERIQUE });
  }, 30_000);

  test("un mauvais mot de passe", async () => {
    await using s = await site();
    const url = new URL(s.url);
    url.password = "mauvais";
    expect(migrate(url.href)).toEqual({ code: 1, sortie: GENERIQUE });
  }, 30_000);

  test("un serveur qui ne répond pas", async () => {
    // Un port que le système vient de donner, puis de reprendre : personne n'y écoute.
    const serveur = createServer();
    await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
    const adresse = serveur.address();
    const port = typeof adresse === "object" ? adresse?.port : undefined;
    await new Promise((ferme) => serveur.close(ferme));
    expect(
      migrate(
        `postgres://test:secret@127.0.0.1:${port}/test?connect_timeout=5`,
      ),
    ).toEqual({ code: 1, sortie: GENERIQUE });
  }, 30_000);
});

describe("sur un dossier de migrations d'essai", () => {
  async function dossier(migrations: Record<string, string>) {
    const chemin = await mkdtemp(join(tmpdir(), "refus1830-"));
    await mkdir(join(chemin, "meta"));
    const tags = Object.keys(migrations);
    for (const tag of tags)
      await writeFile(join(chemin, `${tag}.sql`), migrations[tag] ?? "");
    await writeFile(
      join(chemin, "meta", "_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: tags.map((tag, idx) => ({
          idx,
          version: "7",
          when: 1000 + idx,
          tag,
          breakpoints: true,
        })),
      }),
    );
    return {
      chemin,
      [Symbol.asyncDispose]: () => rm(chemin, { recursive: true }),
    };
  }

  async function echec(url: string, chemin: string) {
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      return await applyMigrations(client, chemin).then(
        () => undefined,
        (failure: unknown) => failure,
      );
    } finally {
      await client.end({ timeout: 5 });
    }
  }

  /** Deux fichiers différents, dont la seconde instruction est la même au caractère près. */
  const toucheAuRegistre = (n: number) =>
    `SELECT ${n};--> statement-breakpoint\nCOMMENT ON TABLE registre IS 'essai';`;

  test("la même instruction dans deux migrations en attente : les deux, pas une au hasard ; une migration déjà passée n'est pas citée", async () => {
    await using s = await site();
    await using passee = await dossier({ "0000_passee": toucheAuRegistre(0) });
    await using suite = await dossier({
      "0000_passee": toucheAuRegistre(0),
      "0001_une": toucheAuRegistre(1),
      "0002_autre": "SELECT 1;",
      "0003_deux": toucheAuRegistre(3),
    });
    await s.superutilisateur.unsafe("CREATE TABLE registre (id text)");
    await applyMigrations(s.superutilisateur, passee.chemin);
    await s.superutilisateur.unsafe(`
      GRANT CREATE ON DATABASE "${s.base.name}" TO "${s.compte}";
      GRANT ALL ON SCHEMA drizzle TO "${s.compte}";
      GRANT ALL ON ALL TABLES IN SCHEMA drizzle TO "${s.compte}";
      GRANT ALL ON ALL SEQUENCES IN SCHEMA drizzle TO "${s.compte}";
    `);

    const refus = await echec(s.url, suite.chemin);

    expect(refus).toBeInstanceOf(MigrationDeniedError);
    expect((refus as Error).message).toContain(
      "(42501), l'une de ces migrations : 0001_une, 0003_deux. Rien n'a été appliqué",
    );
    // Le texte du pilote ne voyage pas non plus à côté du message.
    expect((refus as Error).cause).toBeUndefined();
  }, 30_000);

  test("une migration fausse n'est pas un refus de droits", async () => {
    await using s = await site();
    await using fausse = await dossier({
      "0000_fausse": "COMMENT ON TABLE absente IS 'essai';",
    });
    const erreur = await echec(s.base.url, fausse.chemin);
    expect(erreur).toBeInstanceOf(Error);
    expect(erreur).not.toBeInstanceOf(MigrationDeniedError);
  }, 30_000);
});
