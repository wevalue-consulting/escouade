// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#982) : le faux DNS du banc de la sortie réseau (`tests/sortie-reseau.docker.test.ts`).
 *
 * Il tient lieu des résolveurs de l'hôte, ceux qui portent une question jusqu'au serveur du domaine
 * qu'elle nomme, celui d'un attaquant compris : le banc le donne pour DNS à `sortie` (`dns:`, dans
 * `tests/fixtures/sortie-banc.compose.yml`). Le DNS de Docker répond lui-même pour les services de la
 * composition, et lui passe tout autre nom. Il écrit chaque question reçue (`FAUX_DNS <nom> <type>`),
 * répond que le nom n'existe pas (NXDOMAIN), et le test lit son journal : un nom que `sortie` refuse
 * ne doit pas y paraître, un nom qu'il admet si.
 *
 * `FAUX_DNS_PORT` : 53 par défaut, un autre pour l'essayer hors de Docker. `FAUX_DNS_PRET` : le fichier
 * écrit une fois à l'écoute, que lit le contrôle de santé du service.
 */

import { writeFileSync } from "node:fs";

const TYPES: Record<number, string> = {
  1: "A",
  5: "CNAME",
  12: "PTR",
  15: "MX",
  16: "TXT",
  28: "AAAA",
  33: "SRV",
  65: "HTTPS",
};

/** La question d'un message DNS : son nom, son type, et où elle finit. Null s'il ne se lit pas. */
export function question(
  message: Uint8Array,
): { nom: string; type: string; fin: number } | null {
  if (message.length < 12) return null;
  const labels: string[] = [];
  let i = 12;
  while (i < message.length) {
    const longueur = message[i] ?? 0;
    if (longueur === 0) break;
    // Une question ne compresse pas son nom : un pointeur ici n'est pas une question.
    if (longueur > 63 || i + 1 + longueur > message.length) return null;
    labels.push(
      new TextDecoder().decode(message.subarray(i + 1, i + 1 + longueur)),
    );
    i += 1 + longueur;
  }
  const fin = i + 5;
  if (fin > message.length) return null;
  const code = ((message[i + 1] ?? 0) << 8) | (message[i + 2] ?? 0);
  return {
    nom: labels.join(".").toLowerCase(),
    type: TYPES[code] ?? String(code),
    fin,
  };
}

/** La réponse « ce nom n'existe pas » à une question : même identifiant, même question, NXDOMAIN. */
export function nxdomain(message: Uint8Array, fin: number): Uint8Array {
  const reponse = new Uint8Array(fin);
  reponse.set(message.subarray(0, fin));
  // QR, le code d'opération et RD de la question, RA ; RCODE 3 (NXDOMAIN).
  reponse[2] = 0x80 | ((message[2] ?? 0) & 0x79);
  reponse[3] = 0x80 | 3;
  // Une question, aucune réponse, aucune autorité, aucun supplément (l'OPT d'EDNS tombe).
  reponse.set([0, 1, 0, 0, 0, 0, 0, 0], 4);
  return reponse;
}

if (import.meta.main) {
  const port = Number(process.env.FAUX_DNS_PORT ?? 53);
  await Bun.udpSocket({
    port,
    hostname: "0.0.0.0",
    socket: {
      data(socket, donnees, portDistant, adresse) {
        const lue = question(donnees);
        if (!lue) return;
        console.log(`FAUX_DNS ${lue.nom} ${lue.type}`);
        socket.send(nxdomain(donnees, lue.fin), portDistant, adresse);
      },
    },
  });
  writeFileSync(process.env.FAUX_DNS_PRET ?? "/tmp/faux-dns-pret", "");
  console.log(`FAUX_DNS_PRET ${port}`);
}
