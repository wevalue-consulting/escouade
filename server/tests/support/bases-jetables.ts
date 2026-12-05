// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import postgres from "postgres";
import { testDatabaseUrl } from "./database";

/**
 * Des bases jetables, pour les tests qui ont besoin d'une base entière à eux : une base que rien
 * d'autre n'a écrite, ou arrêtée à une migration donnée.
 *
 * Chaque cas ouvre la sienne par `await using base = await bases.create()`. Elle est supprimée à la
 * sortie du bloc, après les clients que le cas a fermés lui-même, que le cas réussisse ou échoue.
 * `dropRemaining()`, dans l'`afterAll` du fichier, n'est qu'un filet : n'y arrive qu'une base dont la
 * suppression en fin de cas a échoué.
 *
 * Supprimées en fin de cas, et non toutes ensemble à la fin du fichier, à cause de ce que coûte
 * `DROP DATABASE` (#243). Depuis Postgres 15, `CREATE DATABASE` copie son modèle à travers les
 * tampons partagés (`STRATEGY = WAL_LOG`) : chaque base créée y laisse environ 950 pages sales, 7 à
 * 8 Mo, et bien plus une fois migrée. Et chaque `DROP DATABASE` force un checkpoint immédiat, qu'il
 * attend. La base supprimée perd ses pages sans qu'elles soient écrites, mais ce checkpoint écrit et
 * synchronise sur disque les pages sales de toutes les autres. Les douze bases de
 * `migration-reach.integration.test.ts`, supprimées ensemble dans un `afterAll`, faisaient écrire au
 * premier `DROP` les pages des onze autres, pour des bases supprimées dans la foulée : 10 847 pages
 * (85 Mo) et 1,3 s en CI sur un passage vert, plus que les 5 s du hook sur un runner plus lent.
 * Supprimée en fin de cas, aucune autre base jetable n'est en vie : le checkpoint n'écrit plus que ce
 * que le reste de la suite a laissé sale.
 */
export function throwawayDatabases(prefix: string) {
  const server = new URL(testDatabaseUrl());
  const administrative = new URL(server.href);
  administrative.pathname = "/postgres";
  const alive = new Set<string>();

  /**
   * Supprime chaque base nommée. Une suppression qui échoue n'arrête pas les suivantes : toutes sont
   * tentées, puis l'échec nomme chaque base restée en place.
   */
  async function drop(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const failures: { name: string; error: unknown }[] = [];
    const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
    try {
      for (const name of names) {
        try {
          await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
          alive.delete(name);
        } catch (error) {
          failures.push({ name, error });
        }
      }
    } finally {
      await admin.end({ timeout: 5 });
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((failure) => failure.error),
        `Bases jetables non supprimées : ${failures.map((failure) => failure.name).join(", ")}`,
      );
    }
  }

  async function create() {
    const name = `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
    const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
    try {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    alive.add(name);
    const url = new URL(server.href);
    url.pathname = `/${name}`;
    return {
      name,
      url: url.href,
      async [Symbol.asyncDispose]() {
        await drop([name]);
      },
    };
  }

  return {
    create,
    drop,
    /** Ce qui reste en vie : rien, d'ordinaire, une fois chaque cas sorti. */
    remaining: () => [...alive],
    dropRemaining: () => drop([...alive]),
  };
}
