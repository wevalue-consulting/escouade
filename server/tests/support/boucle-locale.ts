// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Ce qui compte comme la boucle locale pour les tests de sortie réseau. Module sans effet de bord :
 * un test l'importe sans charger `egress-recorder.ts`, qui remplace les points d'entrée réseau du
 * processus qui le charge et ne doit tourner que dans le serveur lancé en sous-processus.
 *
 * Seuls le nom `localhost` et des adresses écrites en clair y comptent. Un nom qui commence par
 * `127.` (`127.exemple.fr`) est un nom comme un autre : le DNS peut l'envoyer n'importe où. Une
 * chaîne vide, ou toute autre chose qui ne se lit pas, n'y compte pas.
 */

import { isIP } from "node:net";

/**
 * Vrai pour la boucle locale (`127.0.0.0/8`, `::1`, `localhost`), pour l'adresse « toute la
 * machine » (`0.0.0.0`, `::`), où une connexion arrive sur la machine elle-même, et pour les
 * sockets Unix (chemin de fichier absolu).
 */
export function isLoopback(host: string): boolean {
  if (host.startsWith("/")) return true;
  const bare = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (bare === "localhost") return true;
  switch (isIP(bare)) {
    case 4:
      return bare.startsWith("127.") || bare === "0.0.0.0";
    case 6:
      return bare === "::1" || bare === "::" || /^::ffff:127\./.test(bare);
    default:
      return false;
  }
}
