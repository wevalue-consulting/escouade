// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createAuth, SIGN_IN_START_LIMIT } from "../src/auth";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#2026) : les agents d'un même bâtiment commencent leur connexion en même temps, derrière
 * une seule adresse IP. Better Auth ne limite qu'en production : la limite est allumée ici sur le
 * contexte de l'instance, comme `NODE_ENV=production` le fait.
 */

const BASE = "http://127.0.0.1:7492";
const APP = "http://127.0.0.1:7493";
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auth = createAuth(
  loadConfig(testEnvironment({ BETTER_AUTH_URL: BASE, TRUSTED_ORIGINS: APP })),
  database,
);

let address = "";
beforeEach(async () => {
  (await auth.$context).rateLimit.enabled = true;
  // Un compteur neuf par test : il est tenu en mémoire, par adresse et par chemin.
  address = `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}::1`;
});

function start(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = { "x-forwarded-for": address },
) {
  return auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP, ...headers },
      body: JSON.stringify({ callbackURL: APP, ...body }),
    }),
  );
}

async function statuses(count: number, ask: () => Promise<Response>) {
  const seen: number[] = [];
  for (let n = 0; n < count; n++) seen.push((await ask()).status);
  return seen;
}

describe("commencer une connexion à plusieurs derrière une même adresse", () => {
  test("dix personnes partent chez le fournisseur en moins de dix secondes", async () => {
    expect(
      await statuses(10, () =>
        start("/sign-in/social", { provider: "google" }),
      ),
    ).toEqual(Array(10).fill(200));
  });

  test("dix personnes cherchent la connexion de leur organisation sans être refusées pour leur nombre", async () => {
    // Aucun fournisseur n'est enregistré pour ce domaine : 404, et jamais 429.
    expect(
      await statuses(10, () =>
        start("/sign-in/sso", { email: `a@${randomUUID()}.test` }),
      ),
    ).toEqual(Array(10).fill(404));
  });

  test("une limite demeure : la demande qui la dépasse est refusée", async () => {
    const seen = await statuses(SIGN_IN_START_LIMIT.max + 1, () =>
      start("/sign-in/social", { provider: "google" }),
    );
    expect(seen.slice(0, -1)).toEqual(Array(SIGN_IN_START_LIMIT.max).fill(200));
    expect(seen.at(-1)).toBe(429);
  });

  test("un autre chemin sous /sign-in garde la règle stricte de Better Auth", async () => {
    const seen = await statuses(4, () =>
      start("/sign-in/email", { email: "a@b.test", password: "x" }),
    );
    expect(seen.slice(0, 3)).not.toContain(429);
    expect(seen[3]).toBe(429);
  });
});
