// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type BootDatabase,
  createBootDatabase,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#54) : la liste des modèles que le démarrage fixe, lue sur le serveur complet.
 *
 * `index.ts` passe à `fixSettings` ce que décide `modelSettingsFixedBy` (testé à part dans
 * `model-allowlist-wiring.test.ts`). Aucun test ne chargeait `index.ts` : retirer cet appel ne
 * faisait rien échouer. Ici, le serveur est lancé en sous-processus (`support/serveur-complet.ts`),
 * puis lu comme l'écran d'administration le lit, par `GET /api/admin/enterprise` : c'est aussi ce
 * qu'on vérifie sur une instance après un déploiement.
 *
 * En équipe (#308), le serveur démarre derrière une autorité d'organisation jouée par le test, et
 * la liste de `MODEL_ALLOWLIST` est active. En mode une personne, il fixe lui aussi la liste, coupée,
 * même quand `MODEL_ALLOWLIST` est posée : la variable y est sans effet.
 */

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;

beforeAll(async () => {
  model = startFakeModel();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  await database?.drop();
});

type Enterprise = {
  fixedSettings: string[];
  settings: { modelAllowlist: { enabled: boolean; models: string[] } };
};

/**
 * Escouade (#308) : une autorité d'organisation jouée par le test, sur la boucle locale.
 *
 * Elle met le serveur en équipe sans fournisseur d'identité externe (`OPENBOT_ORGANIZATION_AUTH_URL`,
 * `auth/organization.ts`), et répond à `/api/me` qu'un cookie précis est celui d'un administrateur.
 */
const COOKIE_AUTORITE = "better-auth.session_token=liste-modeles-equipe";
function startAuthority(): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (
        new URL(request.url).pathname !== "/api/me" ||
        request.headers.get("cookie") !== COOKIE_AUTORITE
      )
        return new Response(null, { status: 401 });
      return Response.json({
        user: {
          id: "liste-modeles-admin",
          email: "liste-modeles-admin@example.test",
          name: "Administratrice",
          role: "admin",
        },
      });
    },
  });
}

/** La session d'organisation du serveur, par la passe que fait l'app : cookie de l'autorité, puis ticket. */
async function organizationSession(base: string): Promise<string> {
  const start = await fetch(`${base}/api/auth/organization/session`, {
    method: "POST",
    headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ cookie: COOKIE_AUTORITE }),
  });
  expect(start.status).toBe(200);
  const { ticket } = (await start.json()) as { ticket: string };
  const consumed = await fetch(
    `${base}/api/auth/organization/session?ticket=${ticket}`,
    { redirect: "manual" },
  );
  expect(consumed.status).toBe(303);
  const cookie = consumed.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toStartWith("openbot.organization-session=");
  return cookie as string;
}

describe("la liste des modèles fixée au démarrage", () => {
  /*
   * Escouade (#308) : en équipe, `index.ts` passe toute la configuration à `modelSettingsFixedBy`.
   * Lui passer `{ singleUser: config.singleUser }` seul perdait `MODEL_ALLOWLIST` sans rien faire
   * échouer : le test d'une personne seule, plus bas, voit la même liste coupée dans les deux cas.
   */
  test("en équipe, le serveur complet active la liste de MODEL_ALLOWLIST, et l'écran ne peut plus l'écrire", async () => {
    const authority = startAuthority();
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      extraEnv: {
        OPENBOT_SINGLE_USER: "false",
        OPENBOT_SERVICES: "instance",
        OPENBOT_ORGANIZATION_AUTH_URL: `http://127.0.0.1:${authority.port}`,
        // #308 : `albert-distant`, sans fournisseur, le nom que donne la réponse d'un collègue IA distant.
        MODEL_ALLOWLIST: "openai/albert-test,albert-distant",
      },
    });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const cookie = await organizationSession(origin);
      const base = `${origin}/api/admin/enterprise`;
      const read = await fetch(base, { headers: { cookie } });
      expect(read.status).toBe(200);
      const enterprise = (await read.json()) as Enterprise;
      expect(enterprise.fixedSettings).toContain("modelAllowlist");
      expect(enterprise.settings.modelAllowlist).toEqual({
        enabled: true,
        models: ["openai/albert-test", "albert-distant"],
      });
      // Gardé tel quel, et dit à part au démarrage, pour qu'une faute de frappe s'y lise.
      const dit = server
        .output()
        .split("\n")
        .find((ligne) => ligne.includes('"model-allowlist-without-provider"'));
      expect(JSON.parse(dit ?? "{}")).toMatchObject({
        entries: ["albert-distant"],
      });
      expect(server.output()).not.toContain("model-allowlist-foreign-provider");

      const written = await fetch(`${base}/settings/modelAllowlist`, {
        method: "PUT",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({
          value: { enabled: false, models: [] },
        }),
      });
      expect(written.status).toBe(409);
    } finally {
      await server.stop();
      authority.stop(true);
    }
  }, 120_000);

  test("le serveur complet la fixe, et l'écran ne peut plus l'écrire", async () => {
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      extraEnv: { MODEL_ALLOWLIST: "openai/albert-test" },
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/admin/enterprise`;
      const read = await fetch(base);
      expect(read.status).toBe(200);
      const enterprise = (await read.json()) as Enterprise;
      expect(enterprise.fixedSettings).toContain("modelAllowlist");
      // Une personne seule voit tous les modèles : la variable ne restreint rien.
      expect(enterprise.settings.modelAllowlist).toEqual({
        enabled: false,
        models: [],
      });

      const written = await fetch(`${base}/settings/modelAllowlist`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          value: { enabled: true, models: ["openai/albert-test"] },
        }),
      });
      expect(written.status).toBe(409);
    } finally {
      await server.stop();
    }
  }, 120_000);
});
