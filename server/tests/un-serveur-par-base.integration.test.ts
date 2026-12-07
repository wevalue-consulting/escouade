// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import {
  CODE_SORTIE_SERVEUR_DEJA_LANCE,
  MESSAGE_SERVEUR_DEJA_LANCE,
} from "../src/verrou-instance";
import {
  type BootDatabase,
  createBootDatabase,
  type RunningServer,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#198) : un seul serveur par base. Le serveur complet (`src/index.ts`), lancé en
 * sous-processus sur une base créée pour ce test, prend au démarrage le verrou d'instance
 * (`src/verrou-instance.ts`). Un second serveur sur la même base refuse de démarrer, le premier
 * continue de répondre ; la connexion du verrou coupée, comme au redémarrage de Postgres, le serveur
 * sort en erreur (code 1, que s6 relance dans l'image) avant qu'un autre puisse prendre sa place.
 *
 * Les serveurs de ce fichier se suivent sur la même base, sauf celui qu'on attend refusé : c'est le
 * cas du test.
 */

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;
const lances: RunningServer[] = [];

beforeAll(async () => {
  model = startFakeModel();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  for (const server of lances) await server.stop();
  model?.stop(true);
  await database?.drop();
});

async function boot() {
  const server = await startServer({
    databaseUrl: database.url,
    modelPort: model.port as number,
  });
  lances.push(server);
  return server;
}

async function capabilities(server: RunningServer) {
  return (await fetch(`http://127.0.0.1:${server.port}/api/capabilities`))
    .status;
}

/** Le pid de la session Postgres qui tient le verrou d'instance de la base du test. */
async function sessionsDuVerrou(): Promise<number[]> {
  const sql = postgres(database.url, { max: 1, onnotice: () => {} });
  try {
    const rows = await sql<{ pid: number }[]>`
      select pid from pg_stat_activity
      where datname = current_database()
        and application_name = 'escouade-verrou-instance'
    `;
    return rows.map((row) => row.pid);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

describe("un seul serveur par base", () => {
  test("un second serveur refuse de démarrer, le premier continue de répondre ; le premier arrêté, un nouveau démarre", async () => {
    const premier = await boot();
    expect(await capabilities(premier)).toBe(200);
    expect(await sessionsDuVerrou()).toHaveLength(1);

    const refus = await boot().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refus).toBeInstanceOf(Error);
    const sortie = (refus as Error).message;
    // Son code de sortie à lui : c'est sur lui que l'image arrête le conteneur
    // (`docker/s6/s6-rc.d/api/finish`, `tests/s6-api-finish.test.ts`).
    expect(sortie).toContain(
      `Le serveur n'a pas démarré (code de sortie : ${CODE_SORTIE_SERVEUR_DEJA_LANCE})`,
    );
    expect(sortie).toContain('"type":"serveur-deja-lance"');
    expect(sortie).toContain(MESSAGE_SERVEUR_DEJA_LANCE);
    expect(sortie).not.toContain("Escouade server listening");

    expect(await capabilities(premier)).toBe(200);

    await premier.stop();
    const suivant = await boot();
    try {
      expect(await capabilities(suivant)).toBe(200);
      expect(await sessionsDuVerrou()).toHaveLength(1);
    } finally {
      await suivant.stop();
    }
  }, 240_000);

  test("Postgres coupe la connexion du verrou : le serveur s'arrête, et le suivant démarre sans qu'aucun moment n'en voie deux", async () => {
    const serveur = await boot();
    const [pid] = await sessionsDuVerrou();
    expect(pid).toBeNumber();

    const sql = postgres(database.url, { max: 1, onnotice: () => {} });
    try {
      // Ce que fait un redémarrage de Postgres à chaque session : il la coupe.
      await sql`select pg_terminate_backend(${pid ?? -1})`;
    } finally {
      await sql.end({ timeout: 5 });
    }

    // Le serveur sort de lui-même, en erreur, et dit pourquoi.
    const code = await Promise.race([
      serveur.exited,
      Bun.sleep(30_000).then(() => "toujours en vie"),
    ]);
    expect(code).toBe(1);
    expect(serveur.output()).toContain('"type":"verrou-instance-perdu"');
    expect(serveur.output()).toContain(
      "Ce serveur ne tient plus le verrou d'instance de sa base : il s'arrête",
    );

    // Le suivant ne démarre qu'une fois le premier sorti : il prend le verrou et répond.
    const suivant = await boot();
    try {
      expect(await capabilities(suivant)).toBe(200);
      expect(await sessionsDuVerrou()).toHaveLength(1);
    } finally {
      await suivant.stop();
    }
  }, 240_000);
});
