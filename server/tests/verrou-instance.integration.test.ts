// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { INACTIVE_COMPUTERS_LOCK } from "../src/admin/controls";
import { SWEEP_LOCK } from "../src/audit-retention";
import {
  prendreVerrouInstance,
  VERROU_INSTANCE,
  type VerrouInstance,
} from "../src/verrou-instance";
import { throwawayDatabases } from "./support/bases-jetables";

/**
 * Escouade (#198) : le verrou d'instance, pris sur une base jetable à chaque cas (un verrou
 * consultatif vaut pour une base, pas pour tout le serveur Postgres). Le serveur complet, qui le
 * prend au démarrage, est testé dans `un-serveur-par-base.integration.test.ts`.
 */

const databases = throwawayDatabases("escouade_verrou");
afterAll(() => databases.dropRemaining());

const ouverts: VerrouInstance[] = [];
afterAll(async () => {
  for (const verrou of ouverts) await verrou.relacher();
});

async function prendre(
  url: string,
  surPerte: (raison: string) => void = () => {},
  options: { intervalleMs?: number; delaiReponseMs?: number } = {},
) {
  const verrou = await prendreVerrouInstance(url, { surPerte, ...options });
  if (verrou) ouverts.push(verrou);
  return verrou;
}

async function avec<T>(url: string, lire: (sql: postgres.Sql) => Promise<T>) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await lire(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * Un relais TCP vers le Postgres des tests, qu'on peut geler : il garde alors les connexions
 * ouvertes et ne transmet plus rien, comme une base qui ne répond plus sans couper la connexion.
 */
function relaisGelable(cible: string) {
  const adresse = new URL(cible);
  const hostname = adresse.hostname;
  const port = Number(adresse.port || 5432);
  let gele = false;
  type Bout = { amont?: Bun.Socket<undefined>; enAttente: Uint8Array[] };
  const relais = Bun.listen<Bout>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      async open(client) {
        client.data = { enAttente: [] };
        const amont = await Bun.connect({
          hostname,
          port,
          socket: {
            data(_amont, morceau) {
              if (!gele) client.write(morceau);
            },
            close() {
              client.end();
            },
          },
        });
        client.data.amont = amont;
        for (const morceau of client.data.enAttente) amont.write(morceau);
        client.data.enAttente = [];
      },
      data(client, morceau) {
        if (gele) return;
        if (client.data.amont) client.data.amont.write(morceau);
        else client.data.enAttente.push(new Uint8Array(morceau));
      },
      close(client) {
        client.data.amont?.end();
      },
    },
  });
  const via = new URL(cible);
  via.hostname = "127.0.0.1";
  via.port = String(relais.port);
  return {
    url: via.href,
    geler: () => {
      gele = true;
    },
    arreter: () => relais.stop(true),
  };
}

/** Attend que `condition` soit vraie, au plus `delaiMs`. */
async function attendre(condition: () => boolean, delaiMs = 10_000) {
  const limite = Date.now() + delaiMs;
  while (!condition() && Date.now() < limite) await Bun.sleep(50);
  return condition();
}

describe("le verrou d'instance", () => {
  test("un second preneur sur la même base est refusé ; le premier relâché, un nouveau le prend", async () => {
    await using base = await databases.create();
    const premier = await prendre(base.url);
    expect(premier).not.toBeNull();
    expect(await prendre(base.url)).toBeNull();
    // Une autre base n'est pas gênée : le verrou vaut pour une base.
    await using autre = await databases.create();
    expect(await prendre(autre.url)).not.toBeNull();

    await premier?.relacher();
    expect(await prendre(base.url)).not.toBeNull();
  });

  test("sa clé est dans l'espace à deux clés, à part des verrous de audit-retention.ts et de admin/controls.ts", async () => {
    // Les deux verrous existants sont des `bigint` à une clé ; celui-ci est à deux clés.
    expect(typeof SWEEP_LOCK).toBe("number");
    expect(typeof INACTIVE_COMPUTERS_LOCK).toBe("number");
    expect(new Set([SWEEP_LOCK, INACTIVE_COMPUTERS_LOCK]).size).toBe(2);
    expect(Object.keys(VERROU_INSTANCE)).toEqual(["cle1", "cle2"]);

    await using base = await databases.create();
    const verrou = await prendre(base.url);
    expect(verrou).not.toBeNull();

    await avec(base.url, async (sql) => {
      const [tenu] = await sql<{ objsubid: number; classid: string }[]>`
        select objsubid, classid::text from pg_locks
        where locktype = 'advisory' and pid = ${verrou?.pid ?? -1} and granted
      `;
      expect(tenu?.objsubid).toBe(2);
      expect(Number(tenu?.classid)).toBe(VERROU_INSTANCE.cle1);

      // Verrou d'instance tenu, les deux autres se prennent encore, et inversement ils ne le
      // libèrent ni ne le prennent.
      for (const cle of [SWEEP_LOCK, INACTIVE_COMPUTERS_LOCK]) {
        const [pris] = await sql<{ held: boolean }[]>`
          select pg_try_advisory_lock(${cle}::bigint) as held
        `;
        expect(pris?.held).toBe(true);
      }
      expect(await prendre(base.url)).toBeNull();
      await sql`select pg_advisory_unlock_all()`;
    });
  });

  test("la connexion du verrou coupée, comme au redémarrage de Postgres : le preneur l'apprend aussitôt, et un nouveau peut le prendre", async () => {
    await using base = await databases.create();
    const raisons: string[] = [];
    const verrou = await prendre(base.url, (raison) => raisons.push(raison));
    expect(verrou).not.toBeNull();

    await avec(base.url, async (sql) => {
      await sql`select pg_terminate_backend(${verrou?.pid ?? -1})`;
    });
    expect(await attendre(() => raisons.length > 0)).toBe(true);
    expect(raisons).toEqual(["la connexion du verrou s'est fermée"]);

    expect(await prendre(base.url)).not.toBeNull();
  });

  test("relâché par le serveur lui-même, il ne signale aucune perte", async () => {
    await using base = await databases.create();
    const raisons: string[] = [];
    const verrou = await prendre(base.url, (raison) => raisons.push(raison), {
      intervalleMs: 50,
    });
    await verrou?.relacher();
    await Bun.sleep(300);
    expect(raisons).toEqual([]);
  });

  test("vérifié à intervalle tant qu'il est tenu, sans fausse alerte", async () => {
    await using base = await databases.create();
    const raisons: string[] = [];
    const verrou = await prendre(base.url, (raison) => raisons.push(raison), {
      intervalleMs: 50,
    });
    expect(verrou).not.toBeNull();
    await Bun.sleep(500);
    expect(raisons).toEqual([]);
    // La session qui tient le verrou porte un nom lisible pour l'exploitant.
    const [session] = await avec(
      base.url,
      (sql) => sql<{ application_name: string }[]>`
        select application_name from pg_stat_activity where pid = ${verrou?.pid ?? -1}
      `,
    );
    expect(session?.application_name).toBe("escouade-verrou-instance");
  });

  test("une base qui ne répond plus, sans couper la connexion, vaut perte au bout du délai de réponse", async () => {
    await using base = await databases.create();
    const relais = relaisGelable(base.url);
    try {
      const raisons: string[] = [];
      const verrou = await prendre(
        relais.url,
        (raison) => raisons.push(raison),
        { intervalleMs: 100, delaiReponseMs: 300 },
      );
      expect(verrou).not.toBeNull();
      await Bun.sleep(400);
      expect(raisons).toEqual([]);

      relais.geler();
      expect(await attendre(() => raisons.length > 0, 5_000)).toBe(true);
      expect(raisons[0]).toBe(
        "la base ne répond plus sur la connexion du verrou",
      );
    } finally {
      relais.arreter();
    }
  });
});
