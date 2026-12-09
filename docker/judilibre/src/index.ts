// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : le démarrage du serveur MCP Judilibre.
 *
 * Il refuse de démarrer sans clé d'accès, et démarre sans identifiants PISTE : chaque outil dit alors
 * au modèle que le connecteur n'est pas configuré, ce qu'un administrateur voit dès son premier essai.
 * Le journal dit l'environnement et le port, jamais une valeur des variables.
 */
import { ErreurConfiguration, lireConfiguration } from "./config";
import { ClientPiste } from "./piste";
import { gestionnaire, VERSION } from "./serveur";

let configuration: ReturnType<typeof lireConfiguration>;
try {
  configuration = lireConfiguration();
} catch (e) {
  console.error(
    e instanceof ErreurConfiguration ? e.message : "Configuration illisible.",
  );
  process.exit(1);
}

const piste = new ClientPiste({ configuration });
Bun.serve({
  port: configuration.port,
  // Bun coupe par défaut une requête muette au bout de 10 s ; un appel peut en attendre 48
  // (`DELAI_MS` dans `./piste.ts`). 55 s, sous les 60 s d'Escouade.
  idleTimeout: 55,
  fetch: gestionnaire({ piste, cleAcces: configuration.cleAcces }),
});

console.log(
  `Judilibre MCP ${VERSION} : environnement ${configuration.environnement}, port ${configuration.port}, identifiants PISTE ${configuration.identifiants ? "présents" : "absents"}.`,
);
