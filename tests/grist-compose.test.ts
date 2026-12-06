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

describe("docker/grist : sauvegarde chiffrée par age (#153)", () => {
  test("les destinataires age vont au seul service de copie, vides par défaut", () => {
    expect(
      composition.sauvegarde.environment?.SAUVEGARDE_AGE_DESTINATAIRES,
    ).toBe(parDefaut("SAUVEGARDE_AGE_DESTINATAIRES", ""));
    // Grist n'en a pas besoin : une formule sortie du bac à sable n'a rien à y lire.
    expect(Object.keys(env)).not.toContain("SAUVEGARDE_AGE_DESTINATAIRES");
  });

  test(".env.example propose le chiffrement sans aucune clé écrite", () => {
    const exemple = readFileSync(join(dossier, ".env.example"), "utf8");
    expect(exemple).toContain("# SAUVEGARDE_AGE_DESTINATAIRES=");
    expect(exemple).not.toMatch(/age1[0-9a-z]{20,}/);
    expect(exemple).not.toContain("AGE-SECRET-KEY-");
  });
});

describe("docker/grist : proxy en conteneur (#153)", () => {
  const texte = readFileSync(join(dossier, "proxy.yaml"), "utf8");
  const proxy = lire("proxy.yaml") as Composition & {
    services: Record<string, Service & { labels?: Record<string, string> }>;
  };

  test("n'ajoute à Grist que le réseau du proxy et l'étiquette d'empreinte, et retire le port de l'hôte", () => {
    expect(Object.keys(proxy.services)).toEqual(["grist"]);
    expect(Object.keys(proxy.services.grist).sort()).toEqual([
      "labels",
      "networks",
      "ports",
    ]);
    expect(proxy.services.grist.networks).toEqual(["grist", "proxy"]);
    expect(texte).toContain("ports: !reset []");
    expect(proxy.services.grist.labels).toEqual({
      "escouade.grist-empreinte": parDefaut("GRIST_EMPREINTE", ""),
    });
    expect(proxy.networks).toEqual({ proxy: {} });
  });
});

describe("docker/grist : Caddyfile.exemple (#153)", () => {
  const caddy = readFileSync(join(dossier, "Caddyfile.exemple"), "utf8");
  const site = caddy.slice(caddy.indexOf("{$GRIST_HOST} {"));
  const directives = site
    .split("\n")
    .map((ligne) => ligne.trim())
    .filter((ligne) => ligne && !ligne.startsWith("#"));

  // `handle` passe avant `respond` dans l'ordre de Caddy : un `handle { reverse_proxy … }`
  // laisserait passer /boot jusqu'à Grist.
  test("refuse /boot sans `handle`, et retire l'en-tête X-Boot-Key", () => {
    expect(site.length).toBeGreaterThan(0);
    expect(
      directives.some((d) => /^(handle|handle_path|route)\b/.test(d)),
    ).toBe(false);
    expect(directives).toContain("respond @boot 404");
    expect(directives).toContain("header_up -X-Boot-Key");
    expect(directives).toContain("reverse_proxy grist:8484 {");
  });

  test("le motif de /boot couvre la casse et les préfixes que Grist retire, sans plus", () => {
    const motif = site.match(/@boot path_regexp (\S+)/)?.[1] ?? "";
    expect(motif.startsWith("(?i)")).toBe(true);
    const boot = new RegExp(motif.slice("(?i)".length), "i");
    for (const chemin of [
      "/boot",
      "/boot/",
      "/boot/login",
      "/BOOT/login",
      "/Boot",
      "/o/escouade/boot/login",
      "/v/abc123/boot",
      "/dw/x/boot/login",
      "/o/a/v/b/dw/c/boot",
    ]) {
      expect(boot.test(chemin), chemin).toBe(true);
    }
    for (const chemin of [
      "/",
      "/bootstrap",
      "/o/escouade/",
      "/api/boot",
      "/o/escouade/doc/boot",
      "/admin",
    ]) {
      expect(boot.test(chemin), chemin).toBe(false);
    }
  });

  test("le journal ne garde ni /boot, ni l'en-tête, ni le paramètre boot-key, ni le Referer", () => {
    expect(directives).toContain("log_skip @boot");
    expect(directives).toContain("request>headers>X-Boot-Key delete");
    expect(directives).toContain("request>headers>Referer delete");
    expect(site).toMatch(/request>uri query \{\s*delete boot-key\s*\}/);
  });
});
