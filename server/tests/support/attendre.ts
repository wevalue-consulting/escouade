// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { sql } from "drizzle-orm";
import { createDatabase } from "../../src/db/client";
import { testDatabaseUrl } from "./database";

/**
 * Escouade (#986) : attendre un effet, pas un délai. Rend la main dès que `condition` est vraie.
 *
 * La limite n'est là que pour dire ce qui n'est pas venu, au lieu de laisser le test dépasser le
 * délai de Bun sans un mot. Elle ne sert jamais à prouver une absence : pour cela, le test garde un
 * témoin.
 */
export async function attendre(
  condition: () => boolean | Promise<boolean>,
  quoi: string,
  limiteMs = 4_000,
): Promise<void> {
  const fin = performance.now() + limiteMs;
  while (!(await condition())) {
    if (performance.now() > fin) throw new Error(`Pas venu : ${quoi}.`);
    await Bun.sleep(5);
  }
}

/**
 * Attendre qu'une requête de la base de test bute sur un verrou qu'une autre tient. Un délai fixe ne
 * disait pas si elle y était arrivée : trop court, le test passait sans avoir rien vérifié. La sonde a
 * sa connexion : celles du test sont prises par le verrou et par la requête qui l'attend.
 */
export async function attendreUnVerrou(): Promise<void> {
  const sonde = createDatabase(testDatabaseUrl(), { max: 1 });
  try {
    await attendre(async () => {
      const [ligne] = await sonde.execute(sql`
        select count(*)::int as bloquees from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0
      `);
      return Number(ligne?.bloquees) > 0;
    }, "une requête arrêtée par le verrou");
  } finally {
    await sonde.$client.close();
  }
}
