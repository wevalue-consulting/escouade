// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#364) : les actions sur un dossier de l'ordinateur de la personne inscrites avant d'être
 * celles d'un ordinateur sont dans les vues du registre.
 *
 * Ce sont des lignes `configuration.changed` dont le payload dit l'opération et son issue (`change:
 * host_access_tool_call`, `outcome`). La page les disait « Refusé » ou « Non abouti » sur leur ligne,
 * mais les vues filtraient par type : aucune ne les montrait, pas même « Actions sur ordinateur ». Le
 * registre ne se réécrit pas ; trois variantes (`shared/audit-filters.ts`) les y mettent.
 *
 * Les requêtes sont celles de la page (`REFUSED_VIEW`, `DID_NOT_HAPPEN_VIEW`, `COMPUTER_ACTIONS_VIEW`),
 * importées et non recopiées, lues comme la route les lit, et envoyées au lecteur de la route, sur une
 * vraie base.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  COMPUTER_ACTIONS_VIEW,
  DID_NOT_HAPPEN_EVENT_TYPES,
  DID_NOT_HAPPEN_VIEW,
  outcomeOf,
  REFUSED_EVENT_TYPES,
  REFUSED_VIEW,
} from "../../app/src/lib/audit/outcome";
import {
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

/** Un accès propre à chaque test, pour ne lire que ses lignes dans une base partagée. */
const acces = () => `anciennes-actions-${randomUUID().slice(0, 8)}`;

/** Une ligne `configuration.changed` sur cet accès ; son identifiant. */
async function inscrire(
  grant: string,
  payload: Record<string, unknown>,
): Promise<{ id: string; payload: Record<string, unknown> }> {
  const marque = randomUUID();
  await recordAuditEvent(auditStore, {
    eventType: "configuration.changed",
    targetType: "host_access",
    targetId: grant,
    payload: { ...payload, marque },
  });
  const page = await reader.list(
    auditQueryFromUrl(
      new URL(
        `http://localhost/api/admin/audit-events?targetId=${grant}&limit=100`,
      ),
    ),
  );
  const row = page.events.find((event) => event.payload?.marque === marque);
  if (!row) throw new Error("ligne introuvable après son inscription");
  return { id: row.id, payload: row.payload ?? {} };
}

/** Les identifiants que rend le lecteur pour cette requête, limitée à cet accès. */
async function lire(search: string, grant: string): Promise<string[]> {
  const url = new URL(`http://localhost/api/admin/audit-events${search}`);
  url.searchParams.set("targetId", grant);
  url.searchParams.set("limit", "100");
  const page = await reader.list(auditQueryFromUrl(url));
  return page.events.map((event) => event.id).sort();
}

const ancienne = (operation: string, outcome: unknown) => ({
  change: "host_access_tool_call",
  operation,
  outcome,
});

describe("les anciennes actions sur un dossier sont dans les vues du registre (#364)", () => {
  test("« Refusés », « Sans suite », « Actions sur ordinateur » et « Autorisé »", async () => {
    const grant = acces();
    const refusee = await inscrire(grant, ancienne("write_file", "refused"));
    const echouee = await inscrire(grant, ancienne("read_file", "failed"));
    const arretee = await inscrire(grant, ancienne("run_command", "stopped"));
    const faite = await inscrire(grant, ancienne("read_file", "succeeded"));
    const demandee = await inscrire(grant, ancienne("write_file", "requested"));
    // Un autre réglage qui dit « refused » n'est pas une action sur un dossier.
    const reglage = await inscrire(grant, {
      change: "approval_mode",
      outcome: "refused",
    });

    expect(await lire(REFUSED_VIEW, grant)).toEqual([refusee.id]);
    expect(await lire(DID_NOT_HAPPEN_VIEW, grant)).toEqual(
      [echouee.id, arretee.id].sort(),
    );
    expect(await lire(COMPUTER_ACTIONS_VIEW, grant)).toEqual(
      [refusee.id, echouee.id, arretee.id, faite.id, demandee.id].sort(),
    );
    // « Autorisé » : tout sauf les deux autres familles (`withFilters`, `audit-filters.tsx`).
    const autorise = `?excludeEventType=${[...REFUSED_EVENT_TYPES, ...DID_NOT_HAPPEN_EVENT_TYPES].join(",")}`;
    expect(await lire(autorise, grant)).toEqual(
      [faite.id, demandee.id, reglage.id].sort(),
    );
  });

  test("la vue et la page disent la même chose de chaque ligne", async () => {
    const grant = acces();
    const lignes = [
      ancienne("write_file", "refused"),
      ancienne("read_file", "failed"),
      ancienne("run_command", "stopped"),
      ancienne("read_file", "succeeded"),
      // Une issue qui n'est pas une chaîne, ou absente : ni refusée ni sans suite.
      ancienne("read_file", ["refused"]),
      ancienne("read_file", null),
      { change: "host_access_tool_call", operation: "read_file" },
      { change: "approval_mode", outcome: "failed" },
    ];
    const refusees: string[] = [];
    const sansSuite: string[] = [];
    for (const payload of lignes) {
      const row = await inscrire(grant, payload);
      const outcome = outcomeOf({
        eventType: "configuration.changed",
        payload: row.payload,
      });
      if (outcome === "refused") refusees.push(row.id);
      if (outcome === "did-not-happen") sansSuite.push(row.id);
    }
    // Sans ce test, le critère du navigateur et celui du serveur pourraient diverger sans bruit.
    expect(refusees).toHaveLength(1);
    expect(sansSuite).toHaveLength(2);
    expect(await lire(REFUSED_VIEW, grant)).toEqual(refusees.sort());
    expect(await lire(DID_NOT_HAPPEN_VIEW, grant)).toEqual(sansSuite.sort());
  });
});
