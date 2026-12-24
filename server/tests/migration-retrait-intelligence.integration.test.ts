// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import {
  applyMigrations,
  MigrationsOutOfReachError,
} from "../src/db/apply-migrations";
import { throwawayDatabases } from "./support/bases-jetables";

/**
 * Les deux migrations de #32, passées pour de vrai, avec le migrateur que lance un déploiement
 * (`applyMigrations`, celui de `scripts/migrate.ts`) :
 * - `*_channel_threads` renomme `intelligence_channel_mappings`, sans toucher à ses lignes ;
 * - `*_retrait_intelligence` supprime les tables `learning_*`, `recorder_trajectory_bindings` et les
 *   colonnes `intelligence_*` de `personal_memories`.
 *
 * Chaque cas a sa base, créée puis supprimée, comme dans `migration-reach.integration.test.ts` : une
 * base arrêtée à la migration d'avant ne peut pas être la base de test partagée, migrée jusqu'au bout.
 * Les migrations sont retrouvées par la fin de leur nom dans `_journal.json` : leur numéro peut changer
 * au rebasage, et une migration absente du journal ne tourne jamais.
 */

const FOLDER = join(import.meta.dir, "..", "drizzle");

type JournalEntry = {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
};
type Journal = { version: string; dialect: string; entries: JournalEntry[] };

const journal = JSON.parse(
  await readFile(join(FOLDER, "meta", "_journal.json"), "utf8"),
) as Journal;
const renameAt = journal.entries.findIndex((entry) =>
  entry.tag.endsWith("_channel_threads"),
);
const dropAt = journal.entries.findIndex((entry) =>
  entry.tag.endsWith("_retrait_intelligence"),
);

/** Ce que la migration retire, objet par objet : la liste montrée pour le go de Félix. */
const DROPPED_TABLES = [
  "learning_settings",
  "learning_thread_bindings",
  "learning_person_spaces",
  "learning_skill_sharing",
  "learning_open_skills",
  "learning_skill_approvals",
  "recorder_trajectory_bindings",
];
const DROPPED_COLUMNS = ["intelligence_memory_id", "intelligence_digest"];
const DROPPED_INDEX = "personal_memories_intelligence_idx";

const databases = throwawayDatabases("openbot_retrait");

/**
 * Une base jetable et son client. À la sortie du bloc qui la tient, le client est fermé puis la base
 * supprimée, que le cas réussisse ou échoue : `await using database = await throwawayDatabase()`.
 * Une base par cas, supprimée en fin de cas et non toutes dans l'`afterAll` (#254) : voir
 * `support/bases-jetables.ts`.
 */
async function throwawayDatabase() {
  const base = await databases.create();
  const client = postgres(base.url, { max: 1, onnotice: () => {} });
  return {
    client,
    async [Symbol.asyncDispose]() {
      try {
        await client.end({ timeout: 5 });
      } finally {
        await base[Symbol.asyncDispose]();
      }
    },
  };
}

// Le filet : n'arrive ici qu'une base dont la suppression en fin de cas a échoué.
afterAll(() => databases.dropRemaining());

/** Le dossier des migrations tel qu'un déploiement l'avait : ces entrées du journal, leurs fichiers. */
async function folderWith(
  entries: JournalEntry[],
  extra: { tag: string; sql: string }[] = [],
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "migration-retrait-"));
  await mkdir(join(directory, "meta"), { recursive: true });
  const own = new Set(extra.map((migration) => migration.tag));
  for (const entry of entries) {
    if (!own.has(entry.tag))
      await copyFile(
        join(FOLDER, `${entry.tag}.sql`),
        join(directory, `${entry.tag}.sql`),
      );
  }
  for (const migration of extra)
    await writeFile(join(directory, `${migration.tag}.sql`), migration.sql);
  await writeFile(
    join(directory, "meta", "_journal.json"),
    JSON.stringify({
      ...journal,
      entries: entries.map((entry, idx) => ({ ...entry, idx })),
    }),
  );
  return directory;
}

const present = async (client: postgres.Sql, relation: string) => {
  const [row] = await client<{ found: string | null }[]>`
    select to_regclass(${`public.${relation}`})::text as found
  `;
  return row?.found !== null && row?.found !== undefined;
};

/** Ce que la base dit d'elle-même après les deux migrations : rien de ce qui part, tout ce qui reste. */
async function expectSchemaAtHead(client: postgres.Sql) {
  for (const table of DROPPED_TABLES)
    expect([table, await present(client, table)]).toEqual([table, false]);
  expect(await present(client, DROPPED_INDEX)).toBe(false);
  const columns = await client<{ column_name: string }[]>`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'personal_memories'
  `;
  const names = columns.map((column) => column.column_name);
  for (const column of DROPPED_COLUMNS) expect(names).not.toContain(column);
  expect(names).toContain("content");

  // Plus aucun objet de la base ne porte le nom d'Intelligence ou de Learning.
  const leftovers = await client<{ relname: string }[]>`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and (c.relname like 'intelligence%' or c.relname like 'learning%'
        or c.relname like 'recorder_trajectory%')
  `;
  expect(leftovers.map((row) => row.relname)).toEqual([]);
  const leftoverColumns = await client<{ column: string }[]>`
    select table_name || '.' || column_name as column from information_schema.columns
    where table_schema = 'public' and column_name like 'intelligence%'
  `;
  expect(leftoverColumns.map((row) => row.column)).toEqual([]);
  /*
   * Escouade (#756, #861) : sans les `NOT NULL`. Depuis la version 18, Postgres les range aussi dans
   * `pg_constraint` (`contype` « n »), sous un nom tiré de celui qu'avait la table à sa création.
   */
  const leftoverConstraints = await client<{ conname: string }[]>`
    select conname from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'public' and (conname like 'intelligence%' or conname like 'learning%')
      and contype <> 'n'
  `;
  expect(leftoverConstraints.map((row) => row.conname)).toEqual([]);

  // La table renommée garde ses clés, sous les noms que le schéma Drizzle leur donne.
  expect(await present(client, "channel_threads")).toBe(true);
  expect(await present(client, "channel_threads_thread_idx")).toBe(true);
  const constraints = await client<{ conname: string; contype: string }[]>`
    select conname, contype::text from pg_constraint
    where conrelid = 'public.channel_threads'::regclass and contype <> 'n'
    order by conname
  `;
  expect([...constraints]).toEqual([
    { conname: "channel_threads_channel_id_channels_id_fk", contype: "f" },
    { conname: "channel_threads_user_id_channel_id_pk", contype: "p" },
    { conname: "channel_threads_user_id_users_id_fk", contype: "f" },
  ]);
}

describe("les migrations de #32", () => {
  test("sont au journal, le renommage avant les suppressions", () => {
    expect(renameAt).toBeGreaterThan(0);
    expect(dropAt).toBeGreaterThan(renameAt);
  });

  test("la migration qui supprime ne nomme que les objets montrés, sans CASCADE", async () => {
    const sql = await readFile(
      join(FOLDER, `${journal.entries[dropAt]?.tag}.sql`),
      "utf8",
    );
    const statements = sql
      .split("--> statement-breakpoint")
      .map((statement) =>
        statement
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim(),
      )
      .filter(Boolean);
    // Le code, hors commentaires : ni CASCADE (qui emporterait sans le dire ce qu'un fork y aurait accroché),
    // ni IF EXISTS (qui passerait sur une base dans un état inconnu).
    expect(statements.join(" ")).not.toMatch(/CASCADE|IF EXISTS/i);
    const dropped = statements.map((statement) => {
      const table = /^DROP TABLE "([a-z_]+)";$/.exec(statement);
      if (table) return `table ${table[1]}`;
      const column =
        /^ALTER TABLE "personal_memories" DROP COLUMN "([a-z_]+)";$/.exec(
          statement,
        );
      if (column) return `column personal_memories.${column[1]}`;
      const index = /^DROP INDEX "([a-z_]+)";$/.exec(statement);
      if (index) return `index ${index[1]}`;
      return `autre : ${statement}`;
    });
    expect(dropped.sort()).toEqual(
      [
        ...DROPPED_TABLES.map((table) => `table ${table}`),
        ...DROPPED_COLUMNS.map(
          (column) => `column personal_memories.${column}`,
        ),
        `index ${DROPPED_INDEX}`,
      ].sort(),
    );
  });

  test("passent sur une base vierge", async () => {
    await using database = await throwawayDatabase();
    const { client } = database;
    await applyMigrations(client, FOLDER);
    await expectSchemaAtHead(client);
  });

  test("passent sur une base arrêtée juste avant, avec des lignes partout, sans toucher aux mémoires ni aux fils", async () => {
    await using database = await throwawayDatabase();
    const { client } = database;
    await applyMigrations(
      client,
      await folderWith(journal.entries.slice(0, renameAt)),
    );
    expect(await present(client, "intelligence_channel_mappings")).toBe(true);

    await client.unsafe(`
      INSERT INTO users (id, email, name) VALUES
        ('u-ada', 'ada@example.test', 'Ada'),
        ('u-bob', 'bob@example.test', 'Bob');
      INSERT INTO agents (id, name, type, configuration) VALUES
        ('a-1', 'Collègue', 'built_in', '{"model": "x"}');
      INSERT INTO memory_sources (id, owner_user_id, agent_id, tool_ref, title) VALUES
        ('s-1', 'u-ada', 'a-1', 'notion.search', 'Notion');
      INSERT INTO channels (id, name, description) VALUES
        ('c-1', 'Conversation', ''),
        ('c-2', 'Autre', '');
      INSERT INTO intelligence_channel_mappings (user_id, channel_id, thread_id, model_selection) VALUES
        ('u-ada', 'c-1', 't-ada-1', '{"provider": "mistral", "model": "mistral-large", "effort": "high"}'),
        ('u-bob', 'c-1', 't-bob-1', NULL),
        ('u-ada', 'c-2', 't-ada-2', '{"provider": "albert", "effort": "low"}');
      INSERT INTO personal_memories
        (id, owner_user_id, source_id, external_id, import_digest, content, provenance, enabled,
         review_state, deleted_at, formed_by, formed_by_agent_id, source_app, source_ref, source_link,
         observed_at, intelligence_memory_id, intelligence_digest, created_at, updated_at)
      VALUES
        ('m-1', 'u-ada', NULL, NULL, NULL, 'Préfère le vouvoiement', 'person', true,
         'confirmed', NULL, 'person', NULL, NULL, NULL, NULL,
         NULL, 'mem-intel-1', 'digest-1', '2026-11-01T10:00:00Z', '2026-11-02T10:00:00Z'),
        ('m-2', 'u-ada', 's-1', 'page-42', 'sha-42', 'Le budget 2027 est validé', 'import', false,
         'edited', '2026-11-20T08:00:00Z', 'import', NULL, 'notion', 'page-42', 'https://notion.example.test/42',
         '2026-11-03T09:00:00Z', NULL, NULL, '2026-11-03T09:00:00Z', '2026-11-04T09:00:00Z'),
        ('m-3', 'u-bob', NULL, NULL, 'sha-bot', 'Bob relit les contrats le lundi', 'bot', true,
         'unreviewed', NULL, 'bot', 'a-1', 'outlook', 'msg-7', NULL,
         '2026-11-05T07:30:00Z', 'mem-intel-3', NULL, '2026-11-05T07:30:00Z', '2026-11-05T07:30:00Z');
      INSERT INTO learning_settings (id, settings) VALUES ('default', '{"container": "openbot"}');
      INSERT INTO learning_thread_bindings (user_id, thread_id, agent_id, container_id) VALUES
        ('u-ada', 't-ada-1', 'a-1', 'space-ada');
      INSERT INTO learning_person_spaces (user_id, container_id) VALUES ('u-ada', 'space-ada');
      INSERT INTO learning_skill_sharing (user_id, mode) VALUES ('u-ada', 'choose');
      INSERT INTO learning_open_skills (user_id, skill_name) VALUES ('u-ada', 'refund-order');
      INSERT INTO learning_skill_approvals (user_id, skill_name, approved_by, sharing) VALUES
        ('u-ada', 'refund-order', 'person', 'requested');
      INSERT INTO recorder_trajectory_bindings (trajectory_id, user_id) VALUES
        ('3f0c7a52-6f43-4a51-9d9a-8a1f0e2b7c11', 'u-ada');
    `);

    const memoriesBefore = await client`
      select * from personal_memories order by id
    `;
    const threadsBefore = await client`
      select user_id, channel_id, thread_id, model_selection, created_at, updated_at
      from intelligence_channel_mappings order by user_id, channel_id
    `;
    expect(memoriesBefore).toHaveLength(3);
    expect(threadsBefore).toHaveLength(3);

    await applyMigrations(client, FOLDER);
    await expectSchemaAtHead(client);

    // Les données conservées restent identiques. Une ancienne mémoire ne reçoit aucune preuve Grist,
    // ni les services d'un tour (#629) : elle n'en a jamais eu. Ni vecteur (#8) : la migration n'en
    // calcule aucun, le rattrapage du serveur les calcule ensuite.
    const memoriesAfter = await client`
      select * from personal_memories order by id
    `;
    expect(memoriesAfter.map((row) => ({ ...row }))).toEqual(
      memoriesBefore.map(
        ({ intelligence_memory_id, intelligence_digest, ...kept }) => ({
          ...kept,
          grist_organizations: null,
          turn_services: null,
          embedding: null,
          embedding_model: null,
        }),
      ),
    );
    // Chaque fil de conversation est là, avec le modèle choisi, sous le nouveau nom.
    const threadsAfter = await client`
      select user_id, channel_id, thread_id, model_selection, created_at, updated_at
      from channel_threads order by user_id, channel_id
    `;
    expect(threadsAfter.map((row) => ({ ...row }))).toEqual(
      threadsBefore.map((row) => ({ ...row })),
    );
    // Les clés tiennent toujours : un second fil pour la même personne et la même conversation est refusé,
    // et une personne supprimée emporte ses fils.
    const duplicate = await client`
      insert into channel_threads (user_id, channel_id, thread_id) values ('u-ada', 'c-1', 't-autre')
    `.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(duplicate)).toMatch(/channel_threads_user_id_channel_id_pk/);
    await client`delete from users where id = 'u-bob'`;
    expect(
      (
        await client`select thread_id from channel_threads order by thread_id`
      ).map((row) => row.thread_id),
    ).toEqual(["t-ada-1", "t-ada-2"]);
  });

  test("le migrateur refuse toujours une base plus récente que les migrations qu'il sauterait", async () => {
    await using database = await throwawayDatabase();
    const { client } = database;
    await applyMigrations(client, FOLDER);

    /*
     * Ce que produirait une autre branche fusionnée avec une migration datée d'avant celles de #32, sur
     * une base qui les a déjà passées : le migrateur sauterait cette migration en se disant à jour.
     */
    const before = journal.entries[renameAt];
    if (!before)
      throw new Error("La migration de renommage manque au journal.");
    const fromMain = {
      tag: "0092_autre_branche",
      when: before.when - 1,
      sql: 'CREATE TABLE "autre_branche" ("id" text PRIMARY KEY);\n',
    };
    const merged = [
      ...journal.entries.slice(0, renameAt),
      {
        idx: 0,
        version: before.version,
        when: fromMain.when,
        tag: fromMain.tag,
        breakpoints: true,
      },
      ...journal.entries.slice(renameAt),
    ];
    const refusal = await applyMigrations(
      client,
      await folderWith(merged, [fromMain]),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(MigrationsOutOfReachError);
    expect((refusal as Error).message).toContain(fromMain.tag);
    // Refusée avant de rien toucher : la base est telle que les migrations de #32 l'ont laissée.
    expect(await present(client, "autre_branche")).toBe(false);
    await expectSchemaAtHead(client);
  });
});
