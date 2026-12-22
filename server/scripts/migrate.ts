/**
 * Apply the migrations, using only what a running deployment already has.
 *
 * NOT `drizzle-kit migrate`, and that is the whole point of this file. The CLI is a development
 * dependency: it reads `drizzle.config.ts`, which means compiling TypeScript, which means the esbuild
 * that `bun install --production` correctly leaves out of a runtime image. Asked to migrate there it
 * prints "Reading config file", exits 1, and says nothing at all, so a deployment looks like it
 * migrated and comes up against an empty database complaining that `users` does not exist.
 *
 * The migrator underneath it is part of `drizzle-orm`, which is a runtime dependency because the
 * server imports it anyway. It needs a connection and the folder of SQL files, both of which are in
 * the image, and it keeps its journal where `MIGRATIONS_JOURNAL` in `src/db/apply-migrations` says.
 * That is drizzle's default table, the one the CLI uses when `drizzle.config.ts` names none, so a
 * database migrated by the CLI before this script existed is read here without translation, and
 * the two were interchangeable — for exactly as long as those two names stay in step.
 *
 * It is now what every path runs — the image, the Helm Job, the compose stack, CI, and `db:migrate`
 * — because the two stopped being interchangeable in the direction that matters: only this one
 * refuses a database holding a stamp newer than a migration it is about to walk past. See
 * `src/db/migration-reach`.
 */
import { join } from "node:path";
import postgres, { type Sql } from "postgres";
import {
  applyMigrations,
  MigrationDeniedError,
  MigrationsOutOfReachError,
} from "../src/db/apply-migrations";
import { addressOf } from "../src/db/client";

// #1166 : le paquet de l'image et le catalogue d'un ancien volume peuvent
// différer. Le démarrage ne vaut pas validation du rappel par sens.
export function supportsFilteredRecall(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const parts = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.[0-9]+$/u.exec(version);
  return !!parts && (Number(parts[1]) > 0 || Number(parts[2]) >= 8);
}

async function checkEmbeddedVector(client: Sql) {
  try {
    const [vector] = await client`
      select extversion from pg_catalog.pg_extension where extname = 'vector'
    `;
    if (supportsFilteredRecall(vector?.extversion)) return;
  } catch {
    // Diagnostic après migration. Ne pas exposer l'erreur brute de connexion.
  }
  console.warn(
    JSON.stringify({
      type: "pgvector-verification-required",
      message:
        "Rappel des mémoires potentiellement dégradé. Vérifiez la version active de pgvector (0.8 minimum) dans la base embarquée avant ouverture, voir docs/deployment.md.",
    }),
  );
}

/**
 * The whole run against one connection, and the connection released afterwards.
 *
 * Exported, and the work injectable, so that what happens when the release itself fails can be
 * tested without a database that refuses to close. `tests/migrate-teardown.test.ts`.
 */
export async function runMigrations(
  client: Sql,
  migrationsFolder: string,
  apply: typeof applyMigrations = applyMigrations,
): Promise<void> {
  try {
    /*
     * Guarded, because the migrator's own idea of "applied" is one number.
     *
     * It runs a migration when the journal stamps it later than the newest stamp the database holds,
     * and it has nothing to say about a migration stamped earlier that it has never run. See
     * `src/db/migration-reach`: a database that ran a branch's migrations before that branch was
     * merged and renumbered holds a stamp newer than the migrations the merge brought in, and the
     * unguarded migrator walks past them and prints the line below anyway.
     */
    await apply(client, migrationsFolder);
    if (process.env.EMBEDDED_POSTGRES === "on")
      await checkEmbeddedVector(client);
    console.info(JSON.stringify({ type: "migrations-applied", status: "ok" }));
  } catch (failure) {
    /*
     * Released whatever happened, so a failure exits rather than hanging on an open socket — but
     * NOT with an awaited `end()` in a `finally`. A rejection there replaces the error in flight,
     * and the error in flight is the one this script exists to deliver: the refusal naming the
     * migrations a database walked past would leave as a bare socket error. The release's own
     * failure is reported beside it, and the run's failure is the one that propagates.
     */
    await client.end({ timeout: 5 }).catch(() => {
      console.error(
        JSON.stringify({
          type: "migrations-connection-release-failed",
        }),
      );
    });
    throw failure;
  }
  // After a clean run a failed release has nothing to hide, so it is the run's outcome.
  await client.end({ timeout: 5 });
}

// Le verrou et les transactions de applyMigrations utilisent postgres.js.
// Partager la lecture de DATABASE_URL avec le serveur, sans envoyer les
// réglages TLS à PostgreSQL comme paramètres de session (#1141).
export function migrationClient(databaseUrl: string) {
  const { hostname, database, tls } = addressOf(databaseUrl);
  const url = new URL(databaseUrl);
  if (!/^postgres(ql)?:$/u.test(url.protocol)) {
    throw new TypeError("DATABASE_URL must use postgres:// or postgresql://.");
  }
  // Conserver les options propres au pilote (connect_timeout, etc.) ainsi
  // que les paramètres de session, comme application_name.
  url.searchParams.delete("sslmode");
  url.searchParams.delete("sslrootcert");
  return postgres(url.href, {
    database,
    // postgres.js omet le SNI pour une IP. La vérification doit quand même
    // comparer le certificat à cette IP, sans se rabattre sur localhost.
    ...(tls === undefined ? {} : { ssl: tls && { ...tls, host: hostname } }),
    max: 1,
    onnotice: () => {},
  });
}

if (import.meta.main) {
  try {
    const client = migrationClient(process.env.DATABASE_URL ?? "");
    await runMigrations(client, join(import.meta.dir, "..", "drizzle"));
  } catch (failure) {
    // Conserver le diagnostic du journal. Les erreurs brutes du pilote et
    // du parseur d'URL peuvent exposer les identifiants ou le certificat.
    console.error(
      failure instanceof MigrationsOutOfReachError ||
        failure instanceof MigrationDeniedError
        ? failure.message
        : "Migration impossible. Vérifiez DATABASE_URL, le nom du serveur, le certificat TLS et les droits du rôle PostgreSQL.",
    );
    process.exitCode = 1;
  }
}
