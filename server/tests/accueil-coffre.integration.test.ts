// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { accesAuCoffreDans, createAccueil } from "../src/accueil/propositions";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  credentials,
  mcpServers,
  mcpTools,
  pluginGrants,
} from "../src/db/schema";
import {
  poserAccesAgenda,
  retirerAccesAgenda,
} from "../src/plugins/agenda-coffre";
import {
  poserAccesMessagerie,
  retirerAccesMessagerie,
} from "../src/plugins/messagerie-coffre";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#1902) : les propositions de la messagerie et de l'agenda, contre une vraie base. Réels :
 * les applications ajoutées comme l'administrateur les ajoute, `listServers`, le coffre où
 * l'exploitant pose et retire l'accès de chacun, et la décision de service d'une instance à services.
 * Aucun serveur de messagerie ni d'agenda n'est appelé : l'accueil ne lit que le coffre.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const collegue = `accueil_coffre_${suite}`;
const alice = `accueil_alice_${suite}`;
const bob = `accueil_bob_${suite}`;
const APPLICATIONS = ["messagerie", "agenda"];
const OUTILS_COURRIELS = ["messagerie/search_mail", "messagerie/read_mail"];
const OUTILS_CRENEAU = ["agenda/find_free_slots"];
const CONFIGURATION: Record<string, string> = {
  MESSAGERIE_IMAP_URL: "imaps://imap.essai.example",
  MESSAGERIE_SMTP_URL: "smtps://smtp.essai.example",
  MESSAGERIE_DOMAINES: "essai.example",
  AGENDA_CALDAV_URL: "https://agenda.essai.example/",
};
const avant: Record<string, string | undefined> = {};
const ajoutees: string[] = [];

const auditStore = createAuditStore(database);
const credentialStore = createCredentialStore(database);
const coffre = {
  encryptionKey: ENCRYPTION_KEY,
  store: credentialStore,
  auditStore,
};
const magasin = (services: string[] = []) =>
  createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore,
    credentials: credentialStore,
    encryptionKey: ENCRYPTION_KEY,
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    declaredSourceServices: services,
    sourceServicesOf: async () => [],
  });

const acces = (nom: string) => ({
  identifiant: nom,
  motDePasse: `essai-${nom}`,
  adresse: `${nom}@essai.example`,
});

const PROPOSITIONS = [
  { title: "Courriels", message: "Triez.", tools: OUTILS_COURRIELS },
  { title: "Créneau", message: "Cherchez.", tools: OUTILS_CRENEAU },
];

/** Les propositions retenues, branchées comme `index.ts` ; du paquet, ou d'une installation. */
async function retenues(
  personne: string,
  { services = [] as string[], installe = false } = {},
) {
  const store = magasin(services);
  const accueil = createAccueil({
    paquet: installe
      ? []
      : [{ id: collegue, starterSuggestions: PROPOSITIONS }],
    ...(installe
      ? {
          catalogue: async () => [
            {
              id: collegue,
              propositions: PROPOSITIONS,
              lecteurs: new Map(
                [...OUTILS_COURRIELS, ...OUTILS_CRENEAU].map((ref) => [
                  ref,
                  collegue,
                ]),
              ),
            },
          ],
        }
      : {}),
    collegues: async () => [
      {
        id: collegue,
        name: "Assistant",
        roleDescription: "Aide.",
        avatarSeed: collegue,
        systemOwned: false,
        ...(installe ? { catalogue: { entryId: "essai" } } : {}),
      },
    ],
    serveurs: () => store.listServers(),
    connexions: (userId) => store.ownConnections(userId),
    accesAuCoffre: accesAuCoffreDans(credentialStore),
    sourceOuverte: async (actorId, serverId, toolName) =>
      (await store.decideSourceService({ actorId, serverId, toolName }))
        .allowed,
  });
  const vu = await accueil.pour({ id: personne, role: "user" });
  return vu.generales ? [] : vu.retenues.map(({ title }) => title);
}

beforeAll(async () => {
  for (const [nom, valeur] of Object.entries(CONFIGURATION)) {
    avant[nom] = process.env[nom];
    process.env[nom] = valeur;
  }
  const existantes = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(inArray(mcpServers.id, APPLICATIONS));
  if (existantes.length)
    throw new Error(
      "cette base a déjà la messagerie ou l'agenda : la suite ne les modifie pas",
    );
  await database.insert(agents).values({
    id: collegue,
    name: collegue,
    type: "remote_ag_ui",
    configuration: {},
  });
  const store = magasin();
  for (const key of APPLICATIONS) {
    ajoutees.push(key);
    await store.addServer({ key, by: "admin@example.test" });
  }
  await database.insert(pluginGrants).values(
    [...OUTILS_COURRIELS, ...OUTILS_CRENEAU].map((ref) => ({
      kind: "mcp" as const,
      ref,
      agentId: collegue,
    })),
  );
});

afterAll(async () => {
  for (const nom of Object.keys(CONFIGURATION)) {
    if (avant[nom] === undefined) delete process.env[nom];
    else process.env[nom] = avant[nom];
  }
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, collegue));
  if (ajoutees.length) {
    await database.delete(mcpTools).where(inArray(mcpTools.serverId, ajoutees));
    await database.delete(mcpServers).where(inArray(mcpServers.id, ajoutees));
  }
  await database
    .delete(credentials)
    .where(
      and(
        inArray(credentials.provider, APPLICATIONS),
        inArray(credentials.keyId, [alice, bob]),
      ),
    );
  await database.delete(agents).where(eq(agents.id, collegue));
  await database.$client.close();
});

test("les propositions suivent l'accès de chaque personne au coffre : absent, posé, celui d'une autre, retiré", async () => {
  expect(await retenues(alice)).toEqual([]);

  await poserAccesMessagerie(coffre, alice, acces("alice"));
  expect(await retenues(alice)).toEqual(["Courriels"]);
  await poserAccesAgenda(coffre, alice, acces("alice"));
  expect(await retenues(alice)).toEqual(["Courriels", "Créneau"]);

  // L'accès d'Alice n'ouvre rien à Bob, et celui de Bob ne change rien pour elle.
  expect(await retenues(bob)).toEqual([]);
  await poserAccesAgenda(coffre, bob, acces("bob"));
  expect(await retenues(bob)).toEqual(["Créneau"]);

  // Sur une instance à services, et pour un collègue installé du catalogue : la même réponse.
  for (const cas of [{ services: ["Urbanisme"] }, { installe: true }]) {
    expect(await retenues(alice, cas)).toEqual(["Courriels", "Créneau"]);
    expect(await retenues(bob, cas)).toEqual(["Créneau"]);
  }

  // Un accès remplacé reste un accès ; retiré, sa ligne révoquée demeure et n'ouvre plus rien.
  await poserAccesMessagerie(coffre, alice, acces("alice2"));
  expect(await retenues(alice)).toEqual(["Courriels", "Créneau"]);
  expect(await retirerAccesMessagerie(coffre, alice)).toBe(true);
  expect(await retenues(alice)).toEqual(["Créneau"]);
  expect(await retirerAccesAgenda(coffre, alice)).toBe(true);
  expect(await retenues(alice)).toEqual([]);
  expect(await retenues(bob)).toEqual(["Créneau"]);
});
