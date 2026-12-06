// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : la vue « Sans suite » du registre montre ce que la page dit « Non abouti ».
 *
 * Elle filtrait par type seulement : une déconnexion dont la révocation chez le fournisseur a échoué
 * (`mcp.account_disconnected` avec `revocationFailure`) était dite « Non abouti » sur sa ligne, et
 * manquait à la vue. Elle y est maintenant par une variante
 * (`mcp.account_disconnected:revocation_failed`, `shared/audit-filters.ts`), que la requête de la vue
 * porte comme un type et que le serveur lit dans le payload.
 *
 * La requête est celle de la page (`DID_NOT_HAPPEN_VIEW`), importée et non recopiée, lue comme la
 * route la lit (`auditQueryFromUrl`), et envoyée au lecteur de la route, sur une vraie base.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rowIsAuditVariant } from "@openbot/shared/audit-filters";
import {
  DID_NOT_HAPPEN_EVENT_TYPES,
  DID_NOT_HAPPEN_VIEW,
  outcomeOf,
  REFUSED_EVENT_TYPES,
} from "../../app/src/lib/audit/outcome";
import {
  type AuditEventType,
  auditQueryFromUrl,
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const reader = createAuditReader(database);

afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

/** Un connecteur propre à chaque test, pour ne lire que ses lignes dans une base partagée. */
const connecteur = () => `sans-suite-${randomUUID().slice(0, 8)}`;

async function inscrire(
  server: string,
  eventType: AuditEventType,
  payload: Record<string, unknown>,
): Promise<string> {
  await recordAuditEvent(auditStore, {
    eventType,
    targetType: "mcp_server",
    targetId: server,
    payload: { server, ...payload },
  });
  const page = await reader.list(
    auditQueryFromUrl(
      new URL(
        `http://localhost/api/admin/audit-events?targetId=${server}&eventType=${eventType}&limit=100`,
      ),
    ),
  );
  // La plus récente de ce type pour ce connecteur : celle qu'on vient d'écrire.
  const row = page.events[0];
  if (!row) throw new Error(`${eventType} introuvable après son inscription`);
  return row.id;
}

/** Les identifiants que rend le lecteur pour cette requête, limitée à ce connecteur. */
async function lire(search: string, server: string): Promise<string[]> {
  const url = new URL(`http://localhost/api/admin/audit-events${search}`);
  url.searchParams.set("targetId", server);
  url.searchParams.set("limit", "100");
  const page = await reader.list(auditQueryFromUrl(url));
  return page.events.map((event) => event.id).sort();
}

describe("la vue « Sans suite » montre une déconnexion dont la révocation a échoué (#354)", () => {
  test("la requête de la page rend la déconnexion en échec, pas la réussie", async () => {
    const server = connecteur();
    const echec = await inscrire(server, "mcp.account_disconnected", {
      reason: "person_removed",
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
    const revoquee = await inscrire(server, "mcp.account_disconnected", {
      reason: "person_removed",
      vendorRevocationRequested: true,
    });
    // Sans point de révocation (Microsoft 365) : pas un échec, comme sur sa ligne.
    const sansPoint = await inscrire(server, "mcp.account_disconnected", {
      reason: "person_removed",
      vendorRevocationRequested: false,
    });
    const laisse = await inscrire(server, "mcp.refused_grant_left_live", {
      why: "timeout",
    });
    const connecte = await inscrire(server, "mcp.account_connected", {
      scope: "drive.readonly",
    });

    expect(await lire(DID_NOT_HAPPEN_VIEW, server)).toEqual(
      [echec, laisse].sort(),
    );

    // Le résultat « Autorisé » est tout sauf les deux autres familles : la déconnexion en échec n'y
    // est plus, les autres y restent (`withFilters`, `audit-filters.tsx`).
    const autorise = `?excludeEventType=${[...REFUSED_EVENT_TYPES, ...DID_NOT_HAPPEN_EVENT_TYPES].join(",")}`;
    expect(await lire(autorise, server)).toEqual(
      [revoquee, sansPoint, connecte].sort(),
    );
  });

  test("la vue et la page disent la même chose de chaque ligne", async () => {
    const server = connecteur();
    const lignes: {
      eventType: AuditEventType;
      payload: Record<string, unknown>;
    }[] = [
      {
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: "timeout" },
      },
      {
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: "" },
      },
      {
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: null },
      },
      {
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: 503 },
      },
      {
        eventType: "mcp.account_disconnected",
        payload: { revocationFailure: { why: "x" } },
      },
      { eventType: "mcp.account_disconnected", payload: {} },
      // Le même champ sur un autre type ne fait pas la variante.
      {
        eventType: "mcp.account_connected",
        payload: { revocationFailure: "timeout" },
      },
      { eventType: "mcp.unrecorded_grant_left_live", payload: {} },
    ];
    const attendus: string[] = [];
    for (const ligne of lignes) {
      const id = await inscrire(server, ligne.eventType, ligne.payload);
      const row = {
        eventType: ligne.eventType,
        payload: { server, ...ligne.payload },
      };
      if (outcomeOf(row) === "did-not-happen") attendus.push(id);
    }
    // Sans ce test, le critère du navigateur et celui du serveur pourraient diverger sans bruit.
    expect(attendus).toHaveLength(3);
    expect(await lire(DID_NOT_HAPPEN_VIEW, server)).toEqual(attendus.sort());

    const variante = "mcp.account_disconnected:revocation_failed";
    const seule = await lire(`?eventType=${variante}`, server);
    const parLeNavigateur: string[] = [];
    const page = await reader.list(
      auditQueryFromUrl(
        new URL(
          `http://localhost/api/admin/audit-events?targetId=${server}&limit=100`,
        ),
      ),
    );
    for (const event of page.events)
      if (rowIsAuditVariant(variante, event)) parLeNavigateur.push(event.id);
    expect(seule).toEqual(parLeNavigateur.sort());
    expect(seule).toHaveLength(2);
  });
});
