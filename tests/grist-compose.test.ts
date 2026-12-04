// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// La composition Grist (docker/grist/compose.yaml), lue comme Compose la lit avant l'interpolation :
// chaque `${...}` y est encore du texte. Ce que la spec 05 coupe y est écrit en dur, pour qu'un .env
// ne puisse pas le rouvrir ; ces tests empêchent qu'une modification le fasse passer dans une
// variable, ou remplace une image figée par une étiquette mobile. L'essai de bout en bout, qui
// démarre la composition et le bac à sable gVisor de Grist, est docker/grist/essai.sh.

type Service = {
  image?: string;
  runtime?: string;
  security_opt?: string[];
  cap_drop?: string[];
  cap_add?: string[];
  profiles?: string[];
  ports?: string[];
  command?: unknown;
  entrypoint?: unknown;
  environment?: Record<string, string>;
  networks?: string[];
};

type Composition = {
  services: Record<string, Service>;
  networks?: Record<
    string,
    { internal?: boolean; external?: boolean; name?: string } | null
  >;
};

const dossier = join(import.meta.dir, "..", "docker", "grist");

function lire(fichier: string): Composition {
  // `!reset` (essai/compose.yaml) est une étiquette de Compose : la bibliothèque la laisse passer.
  return parse(readFileSync(join(dossier, fichier), "utf8"), {
    logLevel: "error",
  }) as Composition;
}

/** `${NOM:-valeur}` tel qu'il est écrit dans le fichier, avant l'interpolation. */
function parDefaut(nom: string, valeur: string) {
  return ["$", "{", nom, ":-", valeur, "}"].join("");
}

const composition = lire("compose.yaml").services;
const grist = composition.grist;
const env = grist.environment ?? {};

describe("docker/grist : images figées", () => {
  test("chaque image est épinglée par sa version et son empreinte", () => {
    for (const fichier of ["compose.yaml", "essai/compose.yaml"]) {
      for (const [nom, service] of Object.entries(lire(fichier).services)) {
        if (!service.image) continue;
        expect(service.image, `${fichier}, ${nom}`).toMatch(
          /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/,
        );
        expect(service.image).not.toContain(":latest");
      }
    }
  });

  test("Grist est l'image libre grist-oss, pas l'édition complète", () => {
    expect(grist.image).toMatch(
      /^gristlabs\/grist-oss:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
    );
  });

  test("aucun service ne télécharge au démarrage (npx, npm, pip, apt, apk)", () => {
    for (const [nom, service] of Object.entries(composition)) {
      const lancement = JSON.stringify([service.entrypoint, service.command]);
      expect(lancement, nom).not.toMatch(/npx|npm|pip|apt|apk/);
    }
  });
});

describe("docker/grist : bac à sable et privilèges", () => {
  test("les formules tournent dans le bac à sable gVisor de Grist, sans variable", () => {
    expect(env.GRIST_SANDBOX_FLAVOR).toBe("gvisor");
  });

  // Le gVisor de l'image ne démarre pas sous runsc (essai du 4/12/2026, docs/grist.md).
  test("le conteneur de Grist tourne sous runc, sans variable", () => {
    expect(grist.runtime).toBe("runc");
  });

  test("le conteneur de Grist n'a que les capacités du démarrage, sans nouveau privilège", () => {
    expect(grist.security_opt).toEqual(["no-new-privileges:true"]);
    expect(grist.cap_drop).toEqual(["ALL"]);
    expect([...(grist.cap_add ?? [])].sort()).toEqual([
      "CHOWN",
      "DAC_OVERRIDE",
      "FOWNER",
      "SETGID",
      "SETUID",
    ]);
  });

  test("le premier démarrage n'ouvre que les sites personnels, rien d'autre", () => {
    const premier = lire("premier-demarrage.yaml").services;
    expect(Object.keys(premier)).toEqual(["grist"]);
    expect(premier.grist).toEqual({
      environment: { GRIST_PERSONAL_ORGS: "true" },
    });
  });
});

describe("docker/grist : ce qui est coupé est écrit en dur", () => {
  const enDur: Record<string, string> = {
    GRIST_ENABLE_REQUEST_FUNCTION: "false",
    ALLOWED_WEBHOOK_DOMAINS: "",
    GRIST_TELEMETRY_LEVEL: "off",
    GRIST_ALLOW_AUTOMATIC_VERSION_CHECKING: "false",
    GRIST_WIDGET_LIST_URL: "",
    GRIST_SERVER_EDITION: "community",
    GRIST_EXT_FULL_EDITION_BASE_URL: "",
    GRIST_FORCE_LOGIN: "true",
    GRIST_ORG_CREATION_ANYONE: "false",
    GRIST_PERSONAL_ORGS: "false",
    GRIST_ENABLE_SERVICE_ACCOUNTS: "true",
    GRIST_IN_SERVICE: "true",
    GRIST_LOGIN_SYSTEM_TYPE: "oidc",
    // Escouade appelle Grist à son adresse interne : l'organisation se lit dans le chemin (#88).
    GRIST_ORG_IN_PATH: "true",
  };
  for (const [nom, valeur] of Object.entries(enDur)) {
    test(`${nom} vaut ${JSON.stringify(valeur)}, sans variable`, () => {
      expect(env[nom]).toBe(valeur);
    });
  }

  test("ni organisation unique, ni identité par défaut, ni clé de démarrage, ni assistant IA, ni édition complète", () => {
    for (const nom of Object.keys(env)) {
      expect(nom).not.toMatch(
        /^(GRIST_SINGLE_ORG|GRIST_DEFAULT_EMAIL|GRIST_BOOT_KEY|GRIST_TEST_LOGIN|GRIST_FORCE_ENABLE_ENTERPRISE|GRIST_ANON_PLAYGROUND|GRIST_PROXY_FOR_UNTRUSTED_URLS|ASSISTANT_|OPENAI_)/,
      );
    }
  });
});

describe("docker/grist : connexion par OIDC", () => {
  test("adresse, secret de session, administrateur et client OIDC sont exigés", () => {
    for (const nom of [
      "APP_HOME_URL",
      "GRIST_SESSION_SECRET",
      "GRIST_ADMIN_EMAIL",
      "GRIST_OIDC_IDP_ISSUER",
      "GRIST_OIDC_IDP_CLIENT_ID",
      "GRIST_OIDC_IDP_CLIENT_SECRET",
    ]) {
      expect(env[nom], nom).toMatch(/^\$\{[A-Z_]+:\?/);
    }
  });

  test("state, nonce et PKCE par défaut, adresse vérifiée exigée par défaut", () => {
    expect(env.GRIST_OIDC_IDP_ENABLED_PROTECTIONS).toBe(
      parDefaut("GRIST_OIDC_IDP_ENABLED_PROTECTIONS", "PKCE,STATE,NONCE"),
    );
    expect(env.GRIST_OIDC_SP_IGNORE_EMAIL_VERIFIED).toBe(
      parDefaut("GRIST_OIDC_SP_IGNORE_EMAIL_VERIFIED", "false"),
    );
  });
});

describe("docker/grist : réseau, sauvegarde, essai", () => {
  test("Grist n'écoute que sur l'hôte local par défaut", () => {
    expect(grist.ports).toEqual([
      `${parDefaut("GRIST_ECOUTE", "127.0.0.1:8484")}:8484`,
    ]);
  });

  test("le service de copie vers S3 ne démarre pas avec la composition", () => {
    expect(composition.sauvegarde.profiles).toEqual(["sauvegarde"]);
  });

  // Le réseau qu'Escouade rejoint pour appeler Grist (#88) : Grist seul, ni Postgres ni la copie
  // vers S3, qui porte les clés du S3. docs/guide/rssi.md, Grist.
  test("Grist est seul sur son réseau, que rejoint le serveur d'Escouade", () => {
    expect(grist.networks).toEqual(["grist"]);
    for (const [nom, service] of Object.entries(composition)) {
      if (nom === "grist") continue;
      expect(service.networks ?? ["default"], nom).not.toContain("grist");
    }
    expect(composition.sauvegarde.networks).toEqual(["default"]);
    // Un réseau de la composition, ni externe ni renommé : grist_grist pour Docker.
    expect(lire("compose.yaml").networks).toEqual({ grist: null });
  });

  test("l'essai ne publie aucun port et tourne sur des réseaux sans sortie", () => {
    const texte = readFileSync(join(dossier, "essai", "compose.yaml"), "utf8");
    expect(texte).toContain("ports: !reset []");
    const essai = lire("essai/compose.yaml");
    expect(essai.networks?.default?.internal).toBe(true);
    expect(essai.networks?.grist?.internal).toBe(true);
    // Grist rejoint le réseau de Keycloak et du client d'essai, en plus du sien.
    expect(essai.services.grist.networks).toEqual(["default"]);
  });
});
