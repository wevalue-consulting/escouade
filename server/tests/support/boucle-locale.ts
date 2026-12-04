// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Ce qui compte comme la boucle locale pour les tests de sortie réseau. Module sans effet de bord :
 * un test l'importe sans charger `egress-recorder.ts`, qui remplace les points d'entrée réseau du
 * processus qui le charge et ne doit tourner que dans le serveur lancé en sous-processus.
 */

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Vrai pour la boucle locale et les sockets Unix (chemin de fichier). */
export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host) || host.startsWith("127.") || host.startsWith("/");
}
