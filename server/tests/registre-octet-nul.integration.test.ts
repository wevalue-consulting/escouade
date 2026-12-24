// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#951) : un octet nul dans un paramètre du registre, par la vraie route de `createApp`, sur
 * la vraie base (`TEST_DATABASE_URL`).
 *
 * PostgreSQL refuse l'octet nul dans un texte comme dans un `jsonb`. La liste répondait 500, et
 * l'export s'arrêtait juste après l'en-tête, comme un export vide. Les deux doivent répondre 400, en
 * nommant le paramètre, sans rien écrire au registre.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { personError } from "@openbot/shared/person-messages";
import { createApp } from "../src/app";
import {
  type AuditEventInput,
  createAuditReader,
  createAuditStore,
} from "../src/audit";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

// Le pool fermé à la fin du fichier (`database-pool-closing.test.ts`).
afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

const ADMIN = "admin-951";
const auth = {
  handler: () => new Response(null, { status: 204 }),
  api: {
    getSession: async () => ({
      user: { id: ADMIN, name: ADMIN, email: `${ADMIN}@example.test` },
    }),
  },
} as never;

/** Ce que la route écrit au registre pendant le test. */
const ecrites: AuditEventInput[] = [];
const store = createAuditStore(database);
const app = createApp(
  loadConfig(testEnvironment()),
  auth,
  { rolesForUser: async () => ["admin"] } as never,
  createAuditReader(database),
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  {
    ...store,
    insert: async (ligne) => {
      ecrites.push(ligne);
      await store.insert(ligne);
    },
  },
);
const demander = (search: string) =>
  app.request(`http://openbot.test/api/admin/audit-events?${search}`);

/** Chaque filtre du registre (`auditQueryFromUrl`), avec une valeur qui se lirait sans l'octet nul. */
const FILTRES: Record<string, string> = {
  eventType: "mcp.call_succeeded",
  excludeEventType: "mcp.call_succeeded",
  excludeCalls: "grist/list_records",
  actorUserId: "camille",
  initiatorKind: "consultation",
  targetType: "agent",
  targetId: "accueil",
  bot: "accueil",
  app: "grist",
  tool: "list_records",
  effect: "read",
  intent: "navigate",
  rule: "deny-outside-hours",
  chaine: randomUUID(),
  from: "2026-01-01",
  to: "2026-01-01",
};

describe("un octet nul dans un paramètre du registre (#951)", () => {
  for (const format of ["json", "csv"])
    test.each(Object.entries(FILTRES))(
      `${format} : %s est refusé par une erreur 400 qui le nomme`,
      async (parameter, valeur) => {
        ecrites.length = 0;
        const response = await demander(
          `format=${format}&${parameter}=${encodeURIComponent(valeur)}%00`,
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(
          personError("audit.filter_null_character", { parameter }),
        );
        expect(ecrites).toEqual([]);
      },
    );

  test("un curseur dont la date porte un octet nul est refusé comme un curseur illisible", async () => {
    const curseur = Buffer.from(
      JSON.stringify({
        id: randomUUID(),
        createdAt: "2026-01-01T00:00:00Z\0",
      }),
    ).toString("base64url");
    const response = await demander(`cursor=${curseur}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "cursor must be a valid audit page cursor",
    });
  });

  test("témoin : les mêmes filtres sans octet nul répondent, en JSON comme en CSV", async () => {
    for (const format of ["json", "csv"])
      for (const [parameter, valeur] of Object.entries(FILTRES)) {
        const response = await demander(
          `format=${format}&limit=1&bot=absent-${randomUUID()}&${parameter}=${encodeURIComponent(valeur)}`,
        );
        expect([parameter, response.status]).toEqual([parameter, 200]);
        await response.text();
      }
  });
});
