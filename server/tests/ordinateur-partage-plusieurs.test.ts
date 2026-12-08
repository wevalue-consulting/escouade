// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  loadConfig,
  loadServerConfig,
  SHARED_COMPUTER_REFUSAL,
} from "../src/config";
import { startServer } from "./support/serveur-complet";

/**
 * Escouade (#180, spec 08 §8, question 5 tranchée : (a)) : l'ordinateur partagé
 * (`AGENT_COMPUTER_URL` sans superviseur) sert tous les collègues IA de toutes les personnes. Quand
 * plusieurs personnes peuvent se connecter, le serveur refuse de démarrer, sauf
 * `OPENBOT_SHARED_COMPUTER=true`.
 */

const PHRASE =
  "Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues IA partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait les fichiers et les sessions des autres. Donnez un ordinateur à chaque personne (COMPUTER_SUPERVISOR_URL), ou écrivez OPENBOT_SHARED_COMPUTER=true pour accepter ce partage, puis redémarrez Escouade.";

const PHRASE_SERVICES =
  "Cette instance déclare des services dans OPENBOT_SERVICES. L'ordinateur partagé est refusé, même avec OPENBOT_SHARED_COMPUTER=true. Configurez COMPUTER_SUPERVISOR_URL pour donner un ordinateur à chaque personne, ou retirez AGENT_COMPUTER_URL pour démarrer sans ordinateur.";

// Un déploiement d'équipe : un fournisseur d'identité, donc plusieurs personnes.
const equipe = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
  KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
  BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
  BETTER_AUTH_URL: "http://localhost:3001",
  INITIAL_ADMIN_EMAILS: "admin@openbot.test",
};

// Le même, sans connexion : une seule personne.
const {
  GOOGLE_OAUTH_CLIENT_ID: _id,
  GOOGLE_OAUTH_CLIENT_SECRET: _secret,
  BETTER_AUTH_SECRET: _authSecret,
  BETTER_AUTH_URL: _authUrl,
  INITIAL_ADMIN_EMAILS: _admins,
  ...seul
} = equipe;

const partage = { AGENT_COMPUTER_URL: "http://localhost:4100" };

describe("ordinateur partagé à plusieurs personnes", () => {
  test("la phrase du refus est celle de l'issue, mot pour mot", () => {
    expect(SHARED_COMPUTER_REFUSAL).toBe(PHRASE);
  });

  test("un fournisseur d'identité et AGENT_COMPUTER_URL seul : le démarrage est refusé", () => {
    expect(() => loadConfig({ ...equipe, ...partage })).toThrow(PHRASE);
  });

  test("une autorité d'organisation compte aussi pour plusieurs personnes", () => {
    expect(() =>
      loadConfig({
        ...seul,
        ...partage,
        OPENBOT_ORGANIZATION_AUTH_URL: "https://openbot.company.example",
      }),
    ).toThrow(PHRASE);
  });

  test("OPENBOT_SHARED_COMPUTER=true accepte le partage", () => {
    const config = loadConfig({
      ...equipe,
      ...partage,
      OPENBOT_SHARED_COMPUTER: "true",
    });
    expect(config.computer?.provider).toBe("shared");
    expect(config.singleUser).toBe(false);
  });

  // Seule la valeur exacte accepte : une faute de frappe ne fait pas passer le partage.
  test.each(["false", "1", "yes", "TRUE", ""])(
    "OPENBOT_SHARED_COMPUTER=%p n'accepte pas le partage",
    (value) => {
      expect(() =>
        loadConfig({ ...equipe, ...partage, OPENBOT_SHARED_COMPUTER: value }),
      ).toThrow(PHRASE);
    },
  );

  test("le superviseur l'emporte : un ordinateur par personne, le serveur démarre", () => {
    const config = loadConfig({
      ...equipe,
      ...partage,
      COMPUTER_SUPERVISOR_URL: "http://localhost:4300",
    });
    expect(config.computer?.provider).toBe("docker");
  });

  test("sans ordinateur, rien à refuser", () => {
    expect(loadConfig(equipe).computer).toBeUndefined();
  });

  test("une seule personne (OPENBOT_SINGLE_USER, sans fournisseur) garde l'ordinateur partagé", () => {
    const config = loadConfig({
      ...seul,
      ...partage,
      OPENBOT_SINGLE_USER: "true",
    });
    expect(config.singleUser).toBe(true);
    expect(config.computer?.provider).toBe("shared");
  });

  /*
   * Le serveur complet (`src/index.ts`), lancé en sous-processus, refuse et le dit avant de sortir.
   * Aucune base n'est nécessaire : la configuration est lue avant la première connexion.
   */
  test.each([
    ["instance", "", PHRASE],
    ["Finances,Ressources humaines", "true", PHRASE_SERVICES],
  ])(
    "le serveur complet refuse le partage avec OPENBOT_SERVICES=%s",
    async (services, accord, phrase) => {
      const refused = await startServer({
        databaseUrl: "postgres://openbot:openbot@127.0.0.1:9/aucune",
        modelPort: 9,
        extraEnv: {
          OPENBOT_SINGLE_USER: "",
          OPENBOT_SERVICES: services,
          OPENBOT_SHARED_COMPUTER: accord,
          GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
          GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
          BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
          BETTER_AUTH_URL: "http://localhost:3001",
          INITIAL_ADMIN_EMAILS: "admin@openbot.test",
          ...partage,
        },
      }).then(
        async (server) => {
          await server.stop();
          return undefined;
        },
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(Error);
      const output = (refused as Error).message;
      expect(output).toContain("Le serveur n'a pas démarré");
      expect(output).toContain(phrase);
      expect(output).not.toContain("OpenBot server listening");
    },
    70_000,
  );
});

describe("ordinateur d'une instance à services", () => {
  test.each(["administrateurs", "rssi"])(
    "le guide %s cite les deux messages du démarrage en entier",
    async (guide) => {
      const fichier = new URL(`../../docs/guide/${guide}.md`, import.meta.url);
      const texte = (await Bun.file(fichier).text()).replace(/\s+/gu, " ");
      expect(texte).toContain(PHRASE);
      expect(texte).toContain(PHRASE_SERVICES);
    },
  );

  const instance = {
    ...equipe,
    OPENBOT_SERVICES: "Finances,Ressources humaines",
  };

  test.each([undefined, "false", "true"])(
    "le refus complet est le même avec OPENBOT_SHARED_COMPUTER=%p",
    (accord) => {
      expect(() =>
        loadServerConfig({
          ...instance,
          ...partage,
          OPENBOT_SHARED_COMPUTER: accord,
        }),
      ).toThrow(new Error(PHRASE_SERVICES));
    },
  );

  test("un service nommé, même seul, active la règle", () => {
    expect(() =>
      loadServerConfig({
        ...seul,
        ...partage,
        OPENBOT_SINGLE_USER: "true",
        OPENBOT_SERVICES: "Finances",
      }),
    ).toThrow(new Error(PHRASE_SERVICES));
  });

  test("le superviseur reste prioritaire si les deux adresses sont configurées", () => {
    const config = loadServerConfig({
      ...instance,
      ...partage,
      OPENBOT_SHARED_COMPUTER: "true",
      COMPUTER_SUPERVISOR_URL: "http://localhost:4300",
    });
    expect(config.computer?.provider).toBe("docker");
  });

  test("l'instance peut démarrer sans ordinateur", () => {
    expect(loadServerConfig(instance).computer).toBeUndefined();
  });

  test("la déclaration instance conserve le partage accepté à plusieurs personnes", () => {
    const config = loadServerConfig({
      ...equipe,
      ...partage,
      OPENBOT_SERVICES: "instance",
      OPENBOT_SHARED_COMPUTER: "true",
    });
    expect(config.computer?.provider).toBe("shared");
  });
});
