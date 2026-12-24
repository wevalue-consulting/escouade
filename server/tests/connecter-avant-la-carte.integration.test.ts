// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { type AuditEventInput, createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase, type Database } from "../src/db/client";
import {
  agents,
  brokeredConnections,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
} from "../src/db/schema";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { TEST_POOL } from "./support/database";
import { createBootDatabase } from "./support/serveur-complet";

/**
 * #1981 : sans compte connecté, « Connecter » vient avant la carte de validation, jamais après.
 *
 * La carte s'ouvrait, la personne l'autorisait, et l'appel s'arrêtait ensuite faute de compte :
 * l'accord était perdu. `callTool` sert à toutes les applications, donc chaque famille est essayée :
 * Google, Microsoft, La Suite, un serveur MCP avec compte personnel, un courtier, et un serveur MCP
 * à la clé du déploiement, où personne n'a de compte à connecter.
 *
 * Ce qui est réel : la base, la porte des validations, ses demandes et le registre. Aucun
 * fournisseur n'est joint : l'échange de jeton et l'appel échouent dès qu'on les demande.
 */

type Famille = {
  nom: string;
  serverId: string;
  url: string;
  provenance: "first-party" | "composio" | "custom";
  outil: string;
  args: Record<string, unknown>;
  compte: "oauth" | "courtier" | "aucun";
};

const FAMILLES: Famille[] = [
  {
    nom: "Google",
    serverId: "google-drive",
    url: "https://www.googleapis.com/drive/v3",
    provenance: "first-party",
    outil: "create_file",
    args: { name: "note.md" },
    compte: "oauth",
  },
  {
    nom: "Microsoft",
    serverId: "microsoft-365",
    url: "https://graph.microsoft.com/v1.0",
    provenance: "first-party",
    outil: "create_event",
    args: {
      subject: "Échéance",
      start: "2030-12-09T09:00:00Z",
      end: "2030-12-09T09:30:00Z",
    },
    compte: "oauth",
  },
  {
    nom: "La Suite",
    serverId: "lasuite-drive",
    url: "https://fichiers.example.test/external_api/v1.0",
    provenance: "first-party",
    outil: "save_file_to_computer",
    args: { itemId: "11111111-1111-4111-8111-111111111111" },
    compte: "oauth",
  },
  {
    nom: "MCP",
    serverId: "notion",
    url: "https://mcp.notion.com/mcp",
    provenance: "first-party",
    outil: "notion-create-comment",
    args: { text: "Relu." },
    compte: "oauth",
  },
  {
    nom: "courtier",
    serverId: "gmail",
    url: "composio://gmail",
    provenance: "composio",
    outil: "GMAIL_CREATE_LABEL",
    args: { name: "À traiter" },
    compte: "courtier",
  },
  {
    nom: "MCP à la clé du déploiement",
    serverId: "outil-interne",
    url: "https://mcp.example.test/mcp",
    provenance: "custom",
    outil: "create_note",
    args: { text: "Relu." },
    compte: "aucun",
  },
];
const AVEC_COMPTE = FAMILLES.filter(({ compte }) => compte !== "aucun");
const BOT = "bot_connecter";

/** Ce qu'un exploitant pose pour ouvrir ces applications. Aucune adresse n'est jointe. */
const REGLAGES: Record<string, string> = {
  OPENBOT_CATALOGUE_APPS: "google-drive,notion",
  MICROSOFT_365_TENANT_ID: "8f3c1a2b-4d5e-4f60-9a7b-0c1d2e3f4a5b",
  LASUITE_DRIVE_URL: "https://fichiers.example.test",
  LASUITE_OIDC_AUTHORIZATION_URL: "https://identite.example.test/auth",
  LASUITE_OIDC_TOKEN_URL: "https://identite.example.test/token",
};
const reglagesAvant: Record<string, string | undefined> = {};

let base: Awaited<ReturnType<typeof createBootDatabase>>;
let database: Database;
let approvals: ReturnType<typeof createApprovalStore>;
let service: ReturnType<typeof createApprovalService>;
let store: ReturnType<typeof createPluginStore>;
const registre: AuditEventInput[] = [];
/** Tout ce qui serait parti vers un fournisseur. */
const partis: string[] = [];

beforeAll(async () => {
  for (const [cle, valeur] of Object.entries(REGLAGES)) {
    reglagesAvant[cle] = process.env[cle];
    process.env[cle] = valeur;
  }
  base = await createBootDatabase();
  database = createDatabase(base.url, TEST_POOL);
  approvals = createApprovalStore(database);
  service = createApprovalService(approvals);
  const audit = createAuditStore(database);
  store = createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: {
      insert: async (event) => {
        registre.push(event);
        await audit.insert(event);
      },
    },
    credentials: createCredentialStore(database),
    encryptionKey: Buffer.alloc(32, 7).toString("base64"),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate: (candidate) => service.gate(candidate),
    callVendor: async (_connection, outil) => {
      partis.push(outil);
      throw new Error("Aucun fournisseur dans cet essai");
    },
    exchangeRefreshToken: async () => {
      partis.push("jeton");
      throw new Error("Aucun jeton dans cet essai");
    },
  });
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  for (const f of FAMILLES) {
    await database.insert(mcpServers).values({
      id: f.serverId,
      title: f.nom,
      vendor: f.nom,
      url: f.url,
      provenance: f.provenance,
      ...(f.compte === "courtier" ? { accountMode: "personal" as const } : {}),
    });
    await database.insert(mcpTools).values({
      serverId: f.serverId,
      name: f.outil,
      vendorName: f.outil,
      description: f.outil,
      effect: "write",
    });
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${f.serverId}/${f.outil}`, agentId: BOT });
  }
}, 60_000);

afterAll(async () => {
  for (const [cle, valeur] of Object.entries(reglagesAvant)) {
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  }
  await database.$client.close();
  await base.drop();
});

/** Une personne neuve, qui demande une validation avant toute modification. */
async function personne() {
  const id = `personne_${randomUUID().slice(0, 8)}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: id,
    emailVerified: true,
  });
  await approvals.setEnabled(id, true);
  return id;
}

/** La ligne que laisse une connexion, sans fournisseur : c'est elle que l'appel lit. */
async function connecter(f: Famille, userId: string) {
  if (f.compte === "courtier") {
    await database.insert(brokeredConnections).values({
      provider: "composio",
      app: "gmail",
      holder: "person",
      userId,
      vendorUserId: userId,
    });
    return;
  }
  const [secret] = await database
    .insert(credentials)
    .values({
      kind: "mcp_user_token",
      provider: f.serverId,
      encryptedValue: "illisible",
      keyId: userId,
      metadata: {},
    })
    .returning({ id: credentials.id });
  if (!secret) throw new Error("secret absent");
  await database.insert(mcpUserCredentials).values({
    serverId: f.serverId,
    userId,
    credentialId: secret.id,
    scope: "",
  });
}

const deconnecter = (f: Famille, userId: string) =>
  f.compte === "courtier"
    ? database
        .delete(brokeredConnections)
        .where(eq(brokeredConnections.userId, userId))
    : database
        .delete(mcpUserCredentials)
        .where(
          and(
            eq(mcpUserCredentials.serverId, f.serverId),
            eq(mcpUserCredentials.userId, userId),
          ),
        );

const tour = (f: Famille): ApprovalContinuation => ({
  runId: randomUUID(),
  threadId: `connecter-${randomUUID()}`,
  toolCallId: randomUUID(),
  toolName: `mcp__${f.serverId}__${f.outil}`,
  args: f.args,
  messages: [{ id: "u1", role: "user", content: "Fais-le." }],
  state: {},
  context: [],
  forwardedProps: {},
});

const appeler = (f: Famille, actorId: string, appel: ApprovalContinuation) =>
  withApprovalContext(appel, () =>
    store.callTool({
      ref: `${f.serverId}/${f.outil}`,
      args: f.args,
      botId: BOT,
      actorId,
    }),
  ).then(
    () => undefined,
    (error: unknown) => error,
  );

const lignes = (f: Famille) =>
  registre.filter(({ targetId }) => targetId === `${f.serverId}/${f.outil}`);

describe.each(AVEC_COMPTE)("$nom", (f) => {
  test("sans compte : « Connecter », aucune carte, rien ne part", async () => {
    const id = await personne();
    const avant = partis.length;
    const inscrites = lignes(f).length;
    const erreur = await appeler(f, id, tour(f));
    expect(erreur).toBeInstanceOf(PluginRefusedError);
    expect(readConnectPrompt((erreur as Error).message)?.serverId).toBe(
      f.serverId,
    );
    expect(await approvals.list(id)).toEqual([]);
    expect(partis.length).toBe(avant);
    // Un seul échec au registre, comme pour le même refus rendu après la carte.
    expect(
      lignes(f)
        .slice(inscrites)
        .map(({ eventType }) => eventType)
        .filter((type) => type.startsWith("mcp.")),
    ).toEqual(["mcp.call_failed"]);
  });

  test("avec un compte : la carte s'ouvre comme avant, sans rien demander au fournisseur", async () => {
    const id = await personne();
    await connecter(f, id);
    const avant = partis.length;
    expect(await appeler(f, id, tour(f))).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect((await approvals.list(id)).map(({ status }) => status)).toEqual([
      "pending",
    ]);
    expect(partis.length).toBe(avant);
  });

  test("une demande qui existe déjà garde sa carte, puis sa réponse, même si le compte est parti", async () => {
    const id = await personne();
    await connecter(f, id);
    const appel = tour(f);
    await appeler(f, id, appel);
    await deconnecter(f, id);
    expect(await appeler(f, id, appel)).toBeInstanceOf(HeadlessToolSuspension);
    const [demande] = await approvals.list(id);
    if (!demande) throw new Error("demande absente");
    await service.decide(id, demande.id, "deny");
    const erreur = await appeler(f, id, appel);
    expect((erreur as Error).name).toBe("ApprovalAlreadyAnsweredError");
    expect(await approvals.list(id)).toHaveLength(1);
  });
});

test.each(FAMILLES.filter(({ compte }) => compte === "oauth"))(
  "$nom : un compte retiré ici se dit aussi avant la carte",
  async (f) => {
    const id = await personne();
    await connecter(f, id);
    await database
      .update(credentials)
      .set({ revokedAt: new Date() })
      .where(eq(credentials.keyId, id));
    const erreur = await appeler(f, id, tour(f));
    expect(readConnectPrompt((erreur as Error).message)?.serverId).toBe(
      f.serverId,
    );
    expect(await approvals.list(id)).toEqual([]);
  },
);

test("à la clé du déploiement, personne n'a de compte à connecter : la carte s'ouvre", async () => {
  const f = FAMILLES.find(({ compte }) => compte === "aucun");
  if (!f) throw new Error("famille absente");
  const id = await personne();
  expect(await appeler(f, id, tour(f))).toBeInstanceOf(HeadlessToolSuspension);
  expect(await approvals.list(id)).toHaveLength(1);
});

describe("les règles passent avant le compte", () => {
  const f = FAMILLES[1] as Famille;

  test("une action laissée à la personne s'ouvre sans compte : elle la fait elle-même", async () => {
    const id = await personne();
    await service.createRule(id, {
      botId: BOT,
      toolRef: `${f.serverId}/${f.outil}`,
      effect: "write",
      scope: f.serverId,
      behaviour: "hand_off",
    });
    expect(await appeler(f, id, tour(f))).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect((await approvals.list(id))[0]?.action.policy?.behaviour).toBe(
      "hand_off",
    );
  });

  test("une action déjà refusée dans la conversation reste refusée, sans proposer de connecter", async () => {
    const id = await personne();
    await connecter(f, id);
    const premier = tour(f);
    await appeler(f, id, premier);
    const [demande] = await approvals.list(id);
    if (!demande) throw new Error("demande absente");
    await service.decide(id, demande.id, "deny");
    await deconnecter(f, id);
    const erreur = (await appeler(f, id, {
      ...premier,
      toolCallId: randomUUID(),
    })) as Error;
    expect(erreur.name).toBe("ApprovalRefusedError");
    expect(readConnectPrompt(erreur.message)).toBeNull();
  });
});
