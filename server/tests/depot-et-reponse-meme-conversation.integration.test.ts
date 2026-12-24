// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
  workItems,
} from "../src/db/schema";
import {
  COFFRE_MESSAGERIE,
  installerCoffreMessagerie,
  poserAccesMessagerie,
} from "../src/plugins/messagerie-coffre";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/**
 * #1980 et #2169 réunis : le dépôt à la racine de Fichiers et la réponse à un courriel relisent tous
 * deux, dans `plugin-store/calls.ts`, ce que la personne a déjà fait de l'appel. Dans une même
 * conversation, chacun retrouve sa carte et son reçu, et rien ne part deux fois.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const botId = `reuni_bot_${suite}`;
const aliceId = `reuni_alice_${suite}`;
const threadId = `reuni-${suite}`;
const SERVEURS = ["lasuite-drive", "messagerie"];
const BOB = `bob@${DOMAINE}`;

const drive = startFakeLaSuiteDrive({
  // Plus que le contrôle n'en lit : la carte porte « Vérification partielle ».
  items: Array.from({ length: 120 }, (_, rang) => ({
    id: randomUUID(),
    title: `archive-${rang + 1}.txt`,
    type: "file" as const,
    content: "Archive.",
    readers: ["alice"],
    editors: ["alice"],
  })),
});
const messagerie = await demarrerMessagerieDeTest({
  dossiers: {
    Fil: {
      messages: [
        {
          uid: 4,
          raw: [
            `From: zoe@${DOMAINE}`,
            `To: ${IDENTIFIANT}`,
            "Subject: Compte rendu",
            "Date: Tue, 1 Dec 2026 10:00:00 +0100",
            `Message-ID: <fil@${DOMAINE}>`,
            "",
            "Peux-tu déposer le compte rendu ?",
          ].join("\r\n"),
        },
      ],
    },
  },
});
const CONFIGURATION = { ...drive.environment(), ...messagerie.environnement() };
const avant: Record<string, string | undefined> = {};

const auditStore = createAuditStore(database);
const credentialStore = createCredentialStore(database);
const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: credentialStore,
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  exchangeRefreshToken: (input) => exchangeRefreshTokenOverHttp(input),
});

const demande = (
  serverId: string,
  outil: string,
  args: Record<string, unknown>,
): ApprovalContinuation => ({
  runId: randomUUID(),
  threadId,
  toolCallId: randomUUID(),
  toolName: `mcp__${serverId}__${outil}`,
  args,
  messages: [
    { id: "u1", role: "user", content: "Dépose-le, puis réponds à Zoé." },
  ],
  state: {},
  context: [],
  forwardedProps: {},
});

const appeler = (suite: ApprovalContinuation) => {
  const [, serverId, outil] = suite.toolName.split("__");
  return withApprovalContext(suite, () =>
    store.callTool({
      ref: `${serverId}/${outil}`,
      args: suite.args as Record<string, unknown>,
      botId,
      actorId: aliceId,
    }),
  );
};

const cartes = async (suite: ApprovalContinuation) =>
  (await approvals.list(aliceId)).filter(
    (ligne) => ligne.action.toolCallId === suite.toolCallId,
  );

async function valider(id: string) {
  await service.decide(aliceId, id, "allow_once");
  await service.resume(aliceId, id, {
    validate: (action) =>
      service.validateReentry(action, () =>
        appeler(parseApprovalContinuation(action.continuation)),
      ),
    execute: (action) =>
      appeler(parseApprovalContinuation(action.continuation)),
    continue: async () => undefined,
  });
}

const deposes = () =>
  [...drive.items.values()].filter((item) =>
    item.title.startsWith("compte-rendu"),
  );

beforeAll(async () => {
  for (const [cle, valeur] of Object.entries(CONFIGURATION)) {
    avant[cle] = process.env[cle];
    process.env[cle] = valeur;
  }
  installerCoffreMessagerie({
    store: credentialStore,
    encryptionKey: ENCRYPTION_KEY,
  });
  const dejaLa = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(inArray(mcpServers.id, SERVEURS));
  if (dejaLa.length)
    throw new Error("cette base a déjà ces applications : rien n'est modifié");
  await database.insert(agents).values({
    id: botId,
    name: botId,
    type: "remote_ag_ui",
    configuration: {},
  });
  await database.insert(users).values({
    id: aliceId,
    email: `${aliceId}@example.test`,
    name: aliceId,
    emailVerified: true,
  });
  for (const key of SERVEURS)
    await store.addServer({ key, by: "admin@example.test" });
  for (const ref of ["lasuite-drive/upload_file", "messagerie/send_mail"])
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref, agentId: botId });
  await store.registerOAuthClient({
    serverId: "lasuite-drive",
    client: { clientId: `reuni-${suite}`, clientSecret: `secret-${suite}` },
    by: aliceId,
  });
  await store.recordConnection({
    serverId: "lasuite-drive",
    userId: aliceId,
    refreshToken: drive.issueRefreshToken("alice"),
    scope: "openid offline_access",
  });
  await poserAccesMessagerie(
    { encryptionKey: ENCRYPTION_KEY, store: credentialStore, auditStore },
    aliceId,
    {
      identifiant: IDENTIFIANT,
      motDePasse: MOT_DE_PASSE,
      adresse: IDENTIFIANT,
    },
  );
});

afterAll(async () => {
  for (const [cle, valeur] of Object.entries(avant)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }
  installerCoffreMessagerie(null);
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  await database
    .delete(mcpUserCredentials)
    .where(eq(mcpUserCredentials.userId, aliceId));
  await database.delete(mcpTools).where(inArray(mcpTools.serverId, SERVEURS));
  await database.delete(mcpServers).where(inArray(mcpServers.id, SERVEURS));
  await database
    .delete(credentials)
    .where(
      and(
        inArray(credentials.provider, [
          "lasuite-drive",
          COFFRE_MESSAGERIE.provider,
        ]),
        sql`(${credentials.keyId} = ${aliceId} OR ${credentials.metadata} ->> 'clientId' = ${`reuni-${suite}`})`,
      ),
    );
  // Chaque accord met une reprise en file, que ce fichier a faite lui-même (#327).
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        eq(sql<string>`${workItems.payload} ->> 'ownerUserId'`, aliceId),
      ),
    );
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, aliceId));
  await database.$client.close();
  drive.stop();
  await messagerie.arreter();
});

test("un dépôt à la racine de Fichiers et une réponse dans le fil : chacun sa carte, puis son reçu, sans second envoi (#1980, #2169)", async () => {
  const depot = demande("lasuite-drive", "upload_file", {
    filename: "compte-rendu.md",
    content: "# Compte rendu",
  });
  const reponse = demande("messagerie", "send_mail", {
    to: [BOB],
    subject: "Re: Compte rendu",
    body: "Le compte rendu est déposé.",
    replyToFolder: "Fil",
    replyToUid: 4,
  });
  for (const appel of [depot, reponse])
    await appeler(appel).catch(() => undefined);
  const [carteDepot] = await cartes(depot);
  const [carteReponse] = await cartes(reponse);
  if (!carteDepot || !carteReponse) throw new Error("deux cartes attendues");
  // Chaque carte porte la ligne de son application, et pas celle de l'autre.
  expect(carteDepot.action.args).toMatchObject({
    folderCheck: expect.stringContaining("Vérification partielle"),
  });
  expect(carteDepot.action.args).not.toHaveProperty("replyToMessage");
  expect(carteReponse.action.args).toMatchObject({
    replyToMessage: expect.stringContaining("Compte rendu"),
  });
  expect(carteReponse.action.args).not.toHaveProperty("folderCheck");

  await valider(carteDepot.id);
  await valider(carteReponse.id);
  expect(deposes()).toHaveLength(1);
  expect(messagerie.recus).toHaveLength(1);

  // Le courriel d'origine n'est plus là, et la connexion à Fichiers a expiré : chaque appel rejoué garde
  // pourtant sa carte, et rend son reçu.
  drive.expireRefreshTokensOf("alice");
  const client = await messagerie.ouvrir();
  try {
    await client.mailboxOpen("Fil");
    await client.messageDelete("4", { uid: true });
  } finally {
    await client.logout().catch(() => client.close());
  }
  const requetes = drive.requests.length;
  const echanges = drive.tokenRequests.length;
  expect(JSON.stringify(await appeler(depot))).toContain("compte-rendu.md");
  expect(JSON.stringify(await appeler(reponse))).toContain(
    "The mail server accepted 1 address(es)",
  );
  expect(drive.requests).toHaveLength(requetes);
  expect(drive.tokenRequests).toHaveLength(echanges);
  expect(deposes()).toHaveLength(1);
  expect(messagerie.recus).toHaveLength(1);
  expect(await cartes(depot)).toHaveLength(1);
  expect(await cartes(reponse)).toHaveLength(1);
});
