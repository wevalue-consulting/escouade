// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import { createAuth, SIGN_IN_START_LIMIT } from "../src/auth";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { verifications } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#2026) : les agents d'un même bâtiment commencent leur connexion en même temps, derrière
 * une seule adresse IP. Better Auth ne limite qu'en production : la limite est allumée ici sur le
 * contexte de l'instance, comme `NODE_ENV=production` le fait.
 */

const BASE = "http://127.0.0.1:7498";
const APP = "http://127.0.0.1:7499";
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auth = createAuth(
  loadConfig(testEnvironment({ BETTER_AUTH_URL: BASE, TRUSTED_ORIGINS: APP })),
  database,
);

// Chaque connexion commencée écrit une ligne, qui porte l'adresse de retour de ce fichier.
afterAll(async () => {
  await database
    .delete(verifications)
    .where(like(verifications.value, `%${APP}%`));
  await database.$client.end();
});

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

  /*
   * Les chemins qui reçoivent un mot de passe, ou envoient un code, gardent la règle de Better Auth :
   * trois demandes, la quatrième refusée. Escouade n'en ouvre aucun aujourd'hui ; ils répondent une
   * erreur, et restent comptés.
   */
  test.each([
    "/sign-in/email",
    "/sign-in/username",
    "/sign-up/email",
    "/change-password",
    "/request-password-reset",
    "/email-otp/send-verification-otp",
  ])("%s garde la règle stricte de Better Auth", async (path) => {
    const seen = await statuses(4, () =>
      start(path, { email: "a@b.test", password: "x" }),
    );
    expect(seen.slice(0, 3)).not.toContain(429);
    expect(seen[3]).toBe(429);
  });

  /*
   * Ce que dit le guide de l'administrateur : une seule adresse dans l'en-tête, elle compte ; sans
   * en-tête, ou avec plusieurs adresses, tout le monde partage un compte.
   */
  test("deux adresses ont chacune leur compte ; illisibles, elles en partagent un", async () => {
    const ask = (headers: Record<string, string>) =>
      start("/sign-in/social", { provider: "google" }, headers);
    // Un autre réseau : Better Auth compte un /64 d'IPv6 comme une seule adresse.
    const other = address.replace("2001:db8:", "2001:db9:");
    await statuses(SIGN_IN_START_LIMIT.max, () =>
      ask({ "x-forwarded-for": address }),
    );
    expect((await ask({ "x-forwarded-for": address })).status).toBe(429);
    expect((await ask({ "x-forwarded-for": other })).status).toBe(200);

    const chain = (ip: string) => ({ "x-forwarded-for": `${ip}, 10.0.0.1` });
    await statuses(SIGN_IN_START_LIMIT.max, () => ask(chain(address)));
    expect((await ask(chain(other))).status).toBe(429);
    expect((await ask({})).status).toBe(429);
  });
});
