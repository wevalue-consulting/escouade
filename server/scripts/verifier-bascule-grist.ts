// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { compterCartesGrist } from "../src/approvals/bascule-grist";
import { createDatabase, type Database } from "../src/db/client";

export async function verifierBascule(client: Database["$client"]) {
  return client.begin(async (tx) => {
    await tx`set transaction read only`;
    await tx`set local statement_timeout = '15s'`;
    // Si une politique de sécurité filtre les lignes pour ce rôle, PostgreSQL
    // doit refuser le SELECT. Ce réglage ne donne aucun droit supplémentaire.
    await tx`set local row_security = off`;
    return compterCartesGrist(tx);
  });
}

async function verifier() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || process.argv.length !== 2)
    throw new Error("Configuration invalide.");
  if (!/^postgres(ql)?:$/.test(new URL(url).protocol))
    throw new Error("Adresse de la base invalide.");
  // Même adresse, même pilote et même vérification du certificat racine
  // que le serveur, y compris pour sslmode=verify-full avec sslrootcert.
  const client = createDatabase(url, { max: 1 }).$client;
  try {
    const rapport = await verifierBascule(client);
    console.log(JSON.stringify(rapport));
    if (rapport.total) {
      console.error(
        "Bascule suspendue. Vérifiez les demandes, les accords et les reprises Grist dans le mode actuel.",
      );
      return 1;
    }
    return 0;
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await verifier();
  } catch {
    // Une erreur du pilote peut contenir l'adresse de la base ou des données.
    console.error(
      "Contrôle Grist impossible. Conservez le mode actuel. Vérifiez la base principale, les droits de lecture et les demandes en cours.",
    );
    process.exitCode = 2;
  }
}
