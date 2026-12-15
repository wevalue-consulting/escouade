// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadServerConfig } from "../src/config";

/**
 * Escouade (#1526) : la connexion à Escouade sur la pile La Suite locale (`docker/lasuite/`).
 *
 * Ce que ces tests tiennent, sans démarrer la pile : le royaume `escouade-connexion` est importé par
 * Keycloak ; son client accepte le retour du fournisseur Okta de Better Auth à l'adresse du profil
 * souverain ; ses personnes ont les adresses de leurs comptes du royaume `lasuite`, sans quoi
 * Escouade refuse de relier Docs et Fichiers ; et le `.env` que le README fait écrire (`.env.example`,
 * les lignes de `.env.souverain.example`, puis les blocs de « Brancher Escouade »), lancé par
 * `scripts/start.sh`, fait démarrer le serveur, branché sur ce royaume.
 */

const ROOT = join(import.meta.dir, "..", "..");
const STACK = join(ROOT, "docker", "lasuite");

type RealmClient = {
  clientId: string;
  publicClient?: boolean;
  secret?: string;
  standardFlowEnabled?: boolean;
  redirectUris?: string[];
};
type RealmUser = {
  username: string;
  email: string;
  emailVerified?: boolean;
  enabled?: boolean;
};
type Realm = { realm: string; clients: RealmClient[]; users: RealmUser[] };

function realm(file: string): Realm {
  return JSON.parse(readFileSync(join(STACK, "keycloak", file), "utf8"));
}

const connexion = realm("realm-escouade-connexion.json");
const lasuite = realm("realm-lasuite.json");
const compose = readFileSync(join(STACK, "compose.yaml"), "utf8");
const readme = readFileSync(join(STACK, "README.md"), "utf8");

type Environment = Record<string, string | undefined>;

/** Les lignes `NOM=valeur` d'un fichier `.env`, commentaires et lignes vides laissés. */
function assignments(text: string): [string, string][] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
    .map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    });
}

/** Les blocs `bash` de la section « Brancher Escouade » du README, dans leur ordre. */
function brancherBlocks(): string[] {
  const start = readme.indexOf("## Brancher Escouade");
  const end = readme.indexOf("\n## ", start + 1);
  expect(start).toBeGreaterThan(-1);
  const section = readme.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map(
    (match) => match[1] ?? "",
  );
}

/**
 * Le `.env` que le README fait écrire : `.env.example`, recouvert par les lignes de
 * `.env.souverain.example` (README d'Escouade), puis par les blocs du README de la pile. Une
 * variable que ces blocs écrivent en commentaire (`# PROCONNECT_DOMAIN=…`) est retirée, comme le
 * README le demande. Les deux clés que les README font générer (`openssl rand -base64 32`) le sont
 * ici.
 */
function readmeEnvironment(): Environment {
  const environment: Environment = {};
  for (const file of [".env.example", ".env.souverain.example"]) {
    for (const [name, value] of assignments(
      readFileSync(join(ROOT, file), "utf8"),
    )) {
      environment[name] = value;
    }
  }
  for (const block of brancherBlocks()) {
    for (const line of block.split("\n")) {
      const commented = /^#\s*([A-Z][A-Z0-9_]*)=/.exec(line.trim());
      if (commented?.[1]) delete environment[commented[1]];
    }
    for (const [name, value] of assignments(block)) {
      environment[name] = value;
    }
  }
  environment.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  environment.BETTER_AUTH_SECRET = randomBytes(32).toString("base64");
  // Ce que `scripts/start.sh` passe au serveur par défaut (OPENBOT_ONE_COMPUTER_EACH=true) : un
  // ordinateur par personne, par le superviseur qu'il démarre. Sans lui, l'ordinateur partagé de
  // `.env.example` (AGENT_COMPUTER_URL) fait refuser le démarrage à plusieurs.
  environment.COMPUTER_SUPERVISOR_URL = "http://localhost:4500";
  environment.SUPERVISOR_TOKEN = "openbot-dev-supervisor-token";
  environment.COMPUTER_TOKEN = "openbot-dev-computer-token";
  environment.WORKER_SHARED_SECRET = "openbot-dev-worker-secret";
  return environment;
}

const client = connexion.clients.find(
  (candidate) => candidate.clientId === "escouade-connexion",
);

describe("pile La Suite : la connexion à Escouade (#1526)", () => {
  test("Keycloak importe le royaume escouade-connexion au démarrage", () => {
    expect(connexion.realm).toBe("escouade-connexion");
    expect(compose).toContain(
      "./keycloak/realm-escouade-connexion.json:/opt/keycloak/data/import/realm-escouade-connexion.json:ro",
    );
    expect(compose).toMatch(/command: \["start-dev", "--import-realm"\]/);
  });

  test("le client est confidentiel et accepte le retour du fournisseur Okta de Better Auth", () => {
    expect(client).toBeDefined();
    expect(client?.publicClient).toBe(false);
    expect(client?.standardFlowEnabled).toBe(true);
    expect(client?.secret).toBeTruthy();
    // Better Auth sert ses routes sous /api/auth ; le greffon genericOAuth revient à
    // /oauth2/callback/<fournisseur>, `okta` ici.
    for (const origin of ["http://localhost:3001", "http://localhost:3010"]) {
      expect(client?.redirectUris).toContain(
        `${origin}/api/auth/oauth2/callback/okta`,
      );
    }
  });

  test("chaque personne a l'adresse de son compte du royaume lasuite", () => {
    const addresses = (users: RealmUser[]) =>
      users
        .map(({ username, email }) => `${username} ${email}`)
        .sort()
        .join("\n");
    expect(connexion.users.length).toBeGreaterThan(0);
    expect(addresses(connexion.users)).toBe(addresses(lasuite.users));
    for (const user of connexion.users) {
      expect(user.enabled).toBe(true);
      expect(user.emailVerified).toBe(true);
    }
  });

  test("le .env du README démarre le serveur, branché sur ce royaume", () => {
    const config = loadServerConfig(readmeEnvironment());
    expect(config.singleUser).toBe(false);
    expect(config.auth?.proconnect).toBeUndefined();
    expect(config.auth?.okta).toEqual({
      clientId: "escouade-connexion",
      clientSecret: client?.secret ?? "",
      issuer: `http://localhost:8083/realms/${connexion.realm}`,
    });
    // Le retour que Better Auth annonce est l'un de ceux du client.
    expect(client?.redirectUris).toContain(
      `${config.auth?.baseUrl}/api/auth/oauth2/callback/okta`,
    );
    // L'administratrice est une personne du royaume.
    const emails = connexion.users.map(({ email }) => email);
    expect(config.auth?.initialAdminEmails.length).toBeGreaterThan(0);
    for (const admin of config.auth?.initialAdminEmails ?? []) {
      expect(emails).toContain(admin);
    }
  });

  test("Keycloak est publié sur le port que nomme l'émetteur", () => {
    expect(compose).toContain('"127.0.0.1:8083:8080"');
  });
});
