// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un `psql` de remplacement, pour lancer `docker/s6/scripts/registre-proteger.sh` dans les tests
 * (#549) sans dépendre d'un `psql` installé : il n'est pas sur le chemin de tous les postes.
 *
 * Il comprend ce que le script lui passe (`-h`, `-p`, `-U`, `-d`, `-f -`, le mot de passe dans
 * PGPASSWORD) et lit le SQL sur l'entrée standard. Les méta-commandes (`\set …`) sont ignorées ;
 * le reste part en une requête simple, qui s'arrête à la première erreur comme `ON_ERROR_STOP`.
 * Chaque appel est noté dans le fichier PSQL_FACTICE_JOURNAL, s'il est donné, pour que le test
 * vérifie qu'aucun mot de passe ne passe en argument.
 */
import { appendFileSync } from "node:fs";
import postgres from "postgres";

const args = process.argv.slice(2);
const journal = process.env.PSQL_FACTICE_JOURNAL;
if (journal) appendFileSync(journal, `${JSON.stringify(args)}\n`);

const options: Record<string, string> = {};
for (let index = 0; index < args.length; index += 1) {
  const flag = args[index] ?? "";
  if (["-h", "-p", "-U", "-d", "-v", "-f"].includes(flag)) {
    options[flag] = args[index + 1] ?? "";
    index += 1;
  }
}

const text = (await Bun.stdin.text())
  .split("\n")
  .filter((line) => !line.startsWith("\\"))
  .join("\n");

const sql = postgres({
  host: options["-h"] ?? "127.0.0.1",
  port: Number(options["-p"] ?? "5432"),
  user: options["-U"] ?? "",
  database: options["-d"] ?? "",
  password: process.env.PGPASSWORD ?? "",
  max: 1,
  onnotice: () => {},
});
try {
  await sql.unsafe(text).simple();
} catch (error) {
  console.error(
    `psql: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 3;
} finally {
  await sql.end({ timeout: 5 });
}
