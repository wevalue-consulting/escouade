// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { testDatabaseUrl } from "./database";

/** La raison d'un nom refusé par `drop()` : une base que `create()` n'a pas faite ici. */
export const NOT_OURS = "pas une base jetable créée ici, donc pas supprimée";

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

  /** Un nom que `create()` a fait ici, et qu'aucune suppression n'a encore emporté. */
  const ours = (name: string) =>
    alive.has(name) &&
    name.startsWith(`${prefix}_`) &&
    /^[a-z0-9]+$/.test(name.slice(prefix.length + 1));

  /**
   * Supprime chaque base nommée. Une suppression qui échoue n'arrête pas les suivantes : toutes sont
   * tentées, puis l'échec nomme chaque base restée en place, avec sa raison.
   *
   * Seulement une base que `create()` a faite ici. Tout autre nom est refusé avant d'atteindre
   * Postgres : `WITH (FORCE)` couperait aussi les connexions d'une base qui n'est pas à nous, la base
   * de test partagée par exemple.
   *
   * L'échec est une `Error` dont le message porte les noms et les raisons, et non une
   * `AggregateError` : Bun imprime les erreurs qu'une `AggregateError` contient, mais pas son propre
   * message, si bien que les noms n'apparaissaient que si Postgres les citait. Les erreurs d'origine
   * restent dans `cause`.
   */
  async function drop(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const failures: { name: string; error: unknown }[] = [];
    const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
    try {
      for (const name of names) {
        try {
          if (!ours(name)) throw new Error(NOT_OURS);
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
      const reasons = failures.map(
        ({ name, error }) =>
          `${name} (${error instanceof Error ? error.message : String(error)})`,
      );
      throw new Error(`Bases jetables non supprimées : ${reasons.join(", ")}`, {
        cause: new AggregateError(failures.map((failure) => failure.error)),
      });
    }
  }

  async function create() {
    const name = `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const admin = postgres(administrative.href, { max: 1, onnotice: () => {} });
    try {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      // Dans le filet dès qu'elle existe, même si la fermeture qui suit échouait.
      alive.add(name);
    } finally {
      await admin.end({ timeout: 5 });
    }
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
