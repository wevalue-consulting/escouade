// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1000) : le mandataire `sortie` dans un processus à lui, démarré comme `bun src/sortie.ts`
 * le démarre (`demarrerSortie(process.env)`, sans rien qui rattrape une erreur à sa place), mais sans
 * DNS : chaque nom qu'il demande, au filtre comme à `/resoudre`, est écrit sur la sortie standard
 * (`RESOLUTION <nom en JSON>`) et se résout en 192.0.2.1 (TEST-NET-1). Il écoute sur un port libre,
 * que dit sa ligne de journal « à l'écoute sur le port ». Une erreur que personne ne rattrape l'arrête
 * comme elle arrêterait le vrai : un test y envoie des requêtes, puis regarde s'il est encore debout.
 *
 *   SORTIE_HOTES=… SORTIE_ECOUTE=127.0.0.1 bun tests/fixtures/sortie-sans-dns.ts
 */
import { setEgressResolver } from "../../src/egress";
import { demarrerSortie } from "../../src/sortie";

const noter = async (nom: string): Promise<string[]> => {
  console.log(`RESOLUTION ${JSON.stringify(nom)}`);
  return ["192.0.2.1"];
};
setEgressResolver(noter);
const demarre = await demarrerSortie(process.env, { port: 0, resoudre: noter });
if (!demarre.ok) {
  console.error(`sortie : ${demarre.erreur}`);
  process.exit(1);
}
