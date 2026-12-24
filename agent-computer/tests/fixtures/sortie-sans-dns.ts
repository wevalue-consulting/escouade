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
 * Escouade (#1020) : `ECHEANCES_TUNNEL=<inactivité>,<fermeture>,<proxy amont>`, en millisecondes,
 * raccourcit les échéances d'un tunnel.
 * `RESOLUTION_LENTE=<millisecondes>,<adresse>` fait attendre chaque résolution, et rend cette adresse.
 *
 *   SORTIE_HOTES=… SORTIE_ECOUTE=127.0.0.1 bun tests/fixtures/sortie-sans-dns.ts
 */
import { setEgressResolver } from "../../src/egress";
import { demarrerSortie } from "../../src/sortie";

const [attenteMs = "0", adresse = "192.0.2.1"] = (
  process.env.RESOLUTION_LENTE ?? "0,192.0.2.1"
).split(",");
const noter = async (nom: string): Promise<string[]> => {
  console.log(`RESOLUTION ${JSON.stringify(nom)}`);
  await Bun.sleep(Number(attenteMs));
  return [adresse];
};
setEgressResolver(noter);
const [tunnelIdleMs, tunnelClosingMs, upstreamAnswerMs] = (
  process.env.ECHEANCES_TUNNEL ?? ""
)
  .split(",")
  .map(Number);
const demarre = await demarrerSortie(process.env, {
  port: 0,
  resoudre: noter,
  ...(tunnelIdleMs && tunnelClosingMs && upstreamAnswerMs
    ? { echeances: { tunnelIdleMs, tunnelClosingMs, upstreamAnswerMs } }
    : {}),
});
if (!demarre.ok) {
  console.error(`sortie : ${demarre.erreur}`);
  process.exit(1);
}
