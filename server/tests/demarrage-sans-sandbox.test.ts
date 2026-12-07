// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { startServer } from "./support/serveur-complet";

/**
 * Escouade (#303) : les ordinateurs en Sandbox sont retirés, avec le reste du mode Kubernetes
 * (#105). Le serveur complet (`src/index.ts`), lancé en sous-processus, refuse de démarrer quand un
 * déploiement les demande encore, et dit pourquoi avant de sortir.
 *
 * Aucune base n'est nécessaire : la configuration est lue avant la première connexion, et c'est elle
 * qui refuse. L'adresse de la base pointe donc vers un port où rien n'écoute.
 */
describe("démarrage d'un déploiement qui demande des ordinateurs en Sandbox", () => {
  test.each([
    ["COMPUTER_PROVIDER", "sandbox", "COMPUTER_PROVIDER=sandbox"],
    ["COMPUTER_SANDBOX_NAMESPACE", "openbot", "COMPUTER_SANDBOX_NAMESPACE"],
  ])(
    "%s=%s : le serveur refuse de démarrer et le dit",
    async (name, value, named) => {
      const refused = await startServer({
        databaseUrl: "postgres://openbot:openbot@127.0.0.1:9/aucune",
        modelPort: 9,
        extraEnv: { [name]: value },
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
      expect(output).toContain(
        `Les ordinateurs en Sandbox sont retirés d'Escouade, qui se déploie en un conteneur, avec un seul serveur. Retirez ${named}, puis donnez un ordinateur aux collègues IA par COMPUTER_SUPERVISOR_URL (un par personne) ou AGENT_COMPUTER_URL (un pour tous).`,
      );
      expect(output).not.toContain("Escouade server listening");
    },
    70_000,
  );
});
