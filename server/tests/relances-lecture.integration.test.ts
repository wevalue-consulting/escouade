// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#350) : le magasin des connecteurs ne relance pas une lecture dont l'appel est arrêté.
 *
 * Le bouton Stop fait tomber le signal du tour, que l'outil passe au magasin (`store.callTool`,
 * #317).
 * Le magasin relance une lecture qui échoue de façon passagère (`withReadRetries`) : il doit lui
 * passer ce signal, faute de quoi une lecture arrêtée repartirait deux fois chez le fournisseur.
 *
 * Chemins réels : le vrai magasin de connecteurs, ses relances, la vraie table d'audit. Seul le
 * fournisseur est remplacé, par une fonction qui compte ses appels.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { ApprovalGate } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  mcpServers,
  mcpTools,
  pluginGrants,
} from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `relances-${randomUUID()}`;
const APP = `${prefix}-app`;
const BOT = `${prefix}-bot`;
const ACTOR = `${prefix}-person`;
const TOOL = "lire_document";
const ECRIRE = "ajouter_note";

/** Ce que le fournisseur fait pendant l'appel, avant de répondre. */
let chezLeFournisseur: () => void = () => {};
let appelsAuFournisseur = 0;
const magasin = (
  approvalGate?: ApprovalGate,
  callVendor: NonNullable<
    Parameters<typeof createPluginStore>[0]["callVendor"]
  > = async () => {
    appelsAuFournisseur++;
    chezLeFournisseur();
    return { text: "The request timed out.", isError: true };
  },
) =>
  createPluginStore({
    approvalGate,
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    callVendor,
  });

const plugins = magasin();

beforeAll(async () => {
  await database.insert(mcpServers).values({
    id: APP,
    title: "Documents",
    vendor: "Documents",
    url: "https://documents.example.test/mcp",
    provenance: "custom",
  });
  await database.insert(mcpTools).values({
    serverId: APP,
    name: TOOL,
    vendorName: TOOL,
    inputSchema: {},
    effect: "read",
  });
  await database.insert(mcpTools).values({
    serverId: APP,
    name: ECRIRE,
    vendorName: ECRIRE,
    inputSchema: {},
    effect: "write",
  });
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${ECRIRE}`, agentId: BOT });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${TOOL}`, agentId: BOT });
});

afterAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.delete(agents).where(eq(agents.id, BOT));
  await database.$client.close();
});

const lire = (signal?: AbortSignal) =>
  plugins.callTool({
    ref: `${APP}/${TOOL}`,
    args: { id: "note-du-comite" },
    botId: BOT,
    actorId: ACTOR,
    ...(signal ? { signal } : {}),
  });

/** Les lignes d'échec d'appel que le registre garde pour ce collègue IA. */
const echecsAuRegistre = async () =>
  (
    await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.call_failed"),
          sql`${auditEvents.payload} ->> 'bot' = ${BOT}`,
        ),
      )
  ).length;

describe("les relances d'une lecture, par le magasin (#350)", () => {
  test("sans arrêt : une panne passagère est relancée, trois essais en tout", async () => {
    appelsAuFournisseur = 0;
    chezLeFournisseur = () => {};
    const avant = await echecsAuRegistre();
    const lu = await lire(new AbortController().signal);
    expect(lu.isError).toBe(true);
    expect(appelsAuFournisseur).toBe(3);
    expect(await echecsAuRegistre()).toBe(avant + 1);
  });

  test("l'appel arrêté pendant la lecture : le magasin ne la relance pas, et le registre garde l'échec", async () => {
    appelsAuFournisseur = 0;
    const stop = new AbortController();
    chezLeFournisseur = () => stop.abort();
    const avant = await echecsAuRegistre();
    const lu = await lire(stop.signal);
    expect(lu).toEqual({ text: "The request timed out.", isError: true });
    // Un seul appel au fournisseur : l'attente abrégée, elle, est tenue par `relances-lecture.test.ts`.
    expect(appelsAuFournisseur).toBe(1);
    expect(await echecsAuRegistre()).toBe(avant + 1);
  });
});

describe("#1044 : arrêt avant l'envoi au connecteur", () => {
  for (const moment of [
    "avant l'accord",
    "pendant l'accord",
    "chez le fournisseur",
  ]) {
    test(moment, async () => {
      appelsAuFournisseur = 0;
      const stop = new AbortController();
      let accords = 0;
      const avant = await echecsAuRegistre();
      chezLeFournisseur = () => stop.abort();
      const clotures: unknown[] = [];
      const avecValidation = magasin(async () => {
        if (moment === "avant l'accord") stop.abort();
        return {
          complete: async (reponse) => {
            clotures.push(reponse);
          },
        };
      });
      const resultat = await avecValidation.callTool({
        ref: `${APP}/${ECRIRE}`,
        args: {},
        botId: BOT,
        actorId: ACTOR,
        signal: stop.signal,
        beforeVendorCall: async () => {
          accords++;
          if (moment === "pendant l'accord") stop.abort();
        },
      });
      const partie = moment === "chez le fournisseur";
      expect(appelsAuFournisseur).toBe(partie ? 1 : 0);
      expect(accords).toBe(moment === "avant l'accord" ? 0 : 1);
      expect(clotures).toEqual([resultat]);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toContain(partie ? "timed out" : "arrêté");
      expect(await echecsAuRegistre()).toBe(avant + 1);
    });
  }
});

test("#1044 : une écriture déjà faite et relue après arrêt garde sa réponse", async () => {
  appelsAuFournisseur = 0;
  const dejaFait = { text: "Note ajoutée.", isError: false };
  const avecRelecture = magasin(async () => ({
    replay: dejaFait,
    complete: async () => {
      throw new Error("validation déjà close");
    },
  }));
  const resultat = await avecRelecture.callTool({
    ref: `${APP}/${ECRIRE}`,
    args: {},
    botId: BOT,
    actorId: ACTOR,
    signal: AbortSignal.abort(),
  });
  expect(resultat).toEqual(dejaFait);
  expect(appelsAuFournisseur).toBe(0);
});

/*
 * #1974 : les connecteurs intégrés marquent une panne `transient`. Le magasin ne relance pour autant
 * que les lectures : une écriture a peut-être eu lieu.
 */
test("#1974 : une panne marquée passagère relance une lecture, jamais une écriture", async () => {
  const enPanne = magasin(undefined, async () => {
    appelsAuFournisseur++;
    return {
      text: "data.gouv.fr a répondu 503.",
      isError: true,
      transient: true,
    };
  });
  for (const [outil, essais] of [
    [TOOL, 3],
    [ECRIRE, 1],
  ] as const) {
    appelsAuFournisseur = 0;
    const resultat = await enPanne.callTool({
      ref: `${APP}/${outil}`,
      args: {},
      botId: BOT,
      actorId: ACTOR,
    });
    expect(resultat.isError).toBe(true);
    expect(appelsAuFournisseur).toBe(essais);
  }
});
