// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le partage privé d'un envoi par application connectée, tel que le registre l'inscrit
 * (`mcp.call_rejected`, `refusal`). Le contrôle du partage de `calls.ts` ne tourne qu'en dehors du
 * plancher de la porte des validations : ici, un magasin d'applications sans porte.
 *
 * Escouade (#458) : un envoi que le contrôle dit déjà parti, sur un « Autoriser une fois » du
 * propriétaire, ne repart pas, et ce n'est pas un refus : aucune ligne `mcp.call_rejected`, qui se
 * lirait « refusé » pour un contenu parti.
 *
 * Escouade (#441) : `private_share_denied`, que la colonne « Décision » lit « L'agent a refusé… », ne
 * sert plus qu'au refus du propriétaire. Aucun tour où lui demander, une demande retirée avant sa
 * réponse, un accord qui n'a pas pu servir : chacun a son motif, et personne n'y a refusé.
 *
 * Réels : le magasin des applications (`callTool`), le registre, et pour #441 le contrôle du partage
 * privé sur le vrai magasin des validations. Simulés : pour #458, le verdict du contrôle ; le
 * transport vers l'application, qui compte ce qu'on lui confie.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { agents, auditEvents, mcpServers, mcpTools } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import type { ConnectedAppBroker } from "../src/plugins/broker";
import { useComposioClient } from "../src/plugins/composio";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import {
  type CheckPrivateShare,
  createPrivateShareCheck,
  PRIVATE_SHARE_SEND_AGAIN,
  type PrivateShareVerdict,
} from "../src/proactive/private-share";
import { recordedOf } from "../src/what-if";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const app = `slack-${suite}`;
const bot = `bot-${suite}`;
const owner = `owner-${suite}`;
const TOOL = "SLACK_SEND_MESSAGE";
const ref = `${app}/${TOOL}`;

const broker: ConnectedAppBroker = {
  authorizations: null,
  authProviderOf: async () => null,
  grantsFor: async () => [],
  listApps: async () => [],
  ensureAuthConfig: async () => "standing",
  deleteAuthConfig: async () => {},
  authorize: async () => ({
    redirectUrl: "https://vendor.example/consent",
    authorizationId: null,
  }),
  isConnected: async () => true,
  revoke: async () => true,
  connectionFields: async () => [],
  connectWithFields: async () => ({ accountId: "ca_1" }),
  revokeAccount: async () => {},
  accountName: async () => "owner",
  // Le compte est tenu chez le fournisseur : l'appel atteint le transport sans ligne de connexion.
  grantIsLocal: false,
};

/** Ce que le transport a reçu. */
const envoyes: unknown[] = [];
/** Pour #458 : les verdicts que rend le contrôle simulé, dans l'ordre. */
const verdicts: PrivateShareVerdict[] = [];

/** Un magasin d'applications sans porte des validations, avec ce contrôle du partage privé. */
function magasin(privateShareCheck: CheckPrivateShare) {
  return createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: {} as never,
    encryptionKey: "x".repeat(44),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    broker,
    deploymentId: `escouade-${suite}`,
    privateShareCheck,
  });
}
const simule = magasin(async () => {
  const verdict = verdicts.shift();
  if (!verdict) throw new Error("aucun verdict prévu");
  return verdict;
});
const validations = createApprovalStore(database);
const reel = magasin(createPrivateShareCheck({ approvals: validations }));

async function clean() {
  await database.delete(mcpServers).where(eq(mcpServers.id, app));
  await database.delete(agents).where(eq(agents.id, bot));
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});
afterAll(async () => {
  // Ses demandes de validation partent avec lui.
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});
beforeEach(async () => {
  await clean();
  envoyes.length = 0;
  verdicts.length = 0;
  useComposioClient({
    listActions: async () => [],
    execute: async (input) => {
      envoyes.push(input);
      return { successful: true, data: {}, error: null } as never;
    },
  });
  await database
    .insert(agents)
    .values({ id: bot, name: "Helper", type: "built_in", configuration: {} });
  await database.insert(mcpServers).values({
    id: app,
    title: "Slack",
    vendor: "Composio",
    url: `composio://${app}`,
    provenance: "composio",
    authScheme: "OAUTH2",
    accountMode: "personal",
  });
  await database.insert(mcpTools).values({
    serverId: app,
    name: TOOL,
    vendorName: TOOL,
    description: "Send a message.",
    effect: "write",
    version: "1",
  });
  await simule.grant("mcp", ref, bot, `${owner}@example.test`);
});
afterEach(async () => {
  useComposioClient(null);
  await clean();
});

const envoi = (store: ReturnType<typeof magasin>) =>
  store.callTool({
    ref,
    args: { channel: "C458", text: "Les notes privées." },
    botId: bot,
    actorId: owner,
  });

/** Les lignes `mcp.call_rejected` de cet envoi, toutes celles du fichier. */
async function refusInscrits() {
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_rejected"),
        eq(auditEvents.targetId, ref),
      ),
    );
}
const motif = (row: { payload: unknown }) =>
  (row.payload as { refusal?: string }).refusal;

test("#458 : un envoi déjà parti sur l'accord du propriétaire ne repart pas, et le registre n'y lit aucun refus", async () => {
  // Témoin : accordé, il part.
  verdicts.push({ status: "allowed", reason: "You allowed this share." });
  expect((await envoi(simule)).isError).toBe(false);
  expect(envoyes).toHaveLength(1);

  const deja = "This was already shared once, with the owner's permission.";
  const avant = (await refusInscrits()).length;
  verdicts.push({ status: "sent", message: deja });
  await expect(envoi(simule)).rejects.toThrow(deja);
  expect(envoyes).toHaveLength(1);
  expect((await refusInscrits()).length).toBe(avant);

  // Témoin : refusé, il ne part pas, et le registre l'inscrit.
  verdicts.push({
    status: "denied",
    message: "You declined sharing this with them. It was not sent.",
  });
  await expect(envoi(simule)).rejects.toThrow("You declined");
  expect(envoyes).toHaveLength(1);
  const rows = await refusInscrits();
  expect(rows.slice(avant).map(motif)).toEqual(["private_share_denied"]);
});

/* ------------------------------------------------------------------------------------------------
 * #441 : le vrai contrôle du partage privé, sur le vrai magasin des validations.
 * ---------------------------------------------------------------------------------------------- */

/** Ce que la simulation (`what-if.ts`) lit d'un refus du propriétaire. */
const REFUS_DU_PROPRIETAIRE =
  "The owner didn't let it share private information.";

/** Les lignes ajoutées depuis `avant`. */
async function nouvellesDepuis(avant: { id: string }[]) {
  return (await refusInscrits()).filter(
    (row) => !avant.some((vue) => vue.id === row.id),
  );
}

let rang = 0;
/** Un nouvel appel dans un run qui peut demander, chacun dans sa conversation. */
function appelDansUnRun(): ApprovalContinuation {
  rang += 1;
  return {
    runId: `${suite}-run-${rang}`,
    threadId: `${suite}-fil-${rang}`,
    toolCallId: `${suite}-appel-${rang}`,
    toolName: TOOL,
    args: {},
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

test("#441 : hors de tout run où demander, le motif ne prête aucun refus au propriétaire", async () => {
  const avant = await refusInscrits();
  await expect(envoi(reel)).rejects.toBeInstanceOf(PluginRefusedError);
  const nouvelles = await nouvellesDepuis(avant);
  expect(nouvelles.map(motif)).toEqual(["private_share_no_run"]);
  expect(recordedOf(nouvelles[0] as never).summary).not.toBe(
    REFUS_DU_PROPRIETAIRE,
  );
  expect(envoyes).toEqual([]);
});

/** Le contrôle sans `useOnce` : un « Autoriser une fois » ne peut pas servir (#458, fermé). */
const sansUsageUnique = magasin(
  createPrivateShareCheck({
    approvals: { ...validations, useOnce: undefined },
  }),
);

/** Chaque fin de la carte du partage, et le motif que le même appel rejoué inscrit. */
const FINS: {
  nom: string;
  store: ReturnType<typeof magasin>;
  fin: (appel: ApprovalContinuation, id: string) => Promise<unknown>;
  attendu: string;
}[] = [
  {
    nom: "refusée par le propriétaire (témoin)",
    store: reel,
    fin: (_appel, id) => validations.decide(owner, id, "deny"),
    attendu: "private_share_denied",
  },
  {
    nom: "retirée avant sa réponse",
    store: reel,
    fin: async (appel) => {
      const retirees = await validations.policy?.withdrawPending(
        owner,
        "Retirée.",
        (action) => action.runId === appel.runId,
        { resume: false },
      );
      expect(retirees).toHaveLength(1);
    },
    attendu: "private_share_withdrawn",
  },
  {
    nom: "autorisée une fois, dont la reprise a échoué",
    store: reel,
    fin: async (_appel, id) => {
      await validations.decide(owner, id, "allow_once");
      await validations.saveResult(owner, id, {
        content: "Échec.",
        error: "Échec.",
      });
    },
    attendu: "private_share_not_carried_out",
  },
  {
    nom: "autorisée une fois, dont l'accord ne peut pas servir",
    store: sansUsageUnique,
    fin: async (_appel, id) => {
      await validations.decide(owner, id, "allow_once");
      await validations.saveResult(owner, id, {
        content: PRIVATE_SHARE_SEND_AGAIN,
      });
    },
    attendu: "private_share_not_carried_out",
  },
];

for (const { nom, store, fin, attendu } of FINS)
  test(`#441 : la carte du partage ${nom} : le même appel rejoué inscrit « ${attendu} »`, async () => {
    const appel = appelDansUnRun();
    // Le premier envoi ouvre la carte, et le run attend.
    await expect(
      withApprovalContext(appel, () => envoi(store)),
    ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    const [demande, ...deTrop] = (await validations.list(owner)).filter(
      (row) => row.action.runId === appel.runId,
    );
    expect(deTrop).toEqual([]);
    if (!demande) throw new Error("la carte du partage ne s'est pas ouverte");
    await fin(appel, demande.id);

    const avant = await refusInscrits();
    await expect(
      withApprovalContext(appel, () => envoi(store)),
    ).rejects.toBeInstanceOf(PluginRefusedError);
    const nouvelles = await nouvellesDepuis(avant);
    expect(nouvelles.map(motif)).toEqual([attendu]);
    // La simulation des règles ne lit un refus du propriétaire que là où il a refusé.
    const lu = recordedOf(nouvelles[0] as never).summary;
    if (attendu === "private_share_denied")
      expect(lu).toBe(REFUS_DU_PROPRIETAIRE);
    else expect(lu).not.toBe(REFUS_DU_PROPRIETAIRE);
    expect(envoyes).toEqual([]);
  });
