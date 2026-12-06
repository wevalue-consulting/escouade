// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Pose ou retire l'accès d'une personne à sa messagerie, dans le coffre du déploiement (#5).
 *
 *   bun --env-file=../.env scripts/messagerie-acces.ts poser <adresse-de-connexion-de-la-personne> [adresse-d-envoi]
 *   bun --env-file=../.env scripts/messagerie-acces.ts retirer <adresse-de-connexion-de-la-personne>
 *
 * `poser` lit DEUX LIGNES SUR L'ENTRÉE STANDARD : l'identifiant IMAP et SMTP, puis le mot de passe.
 * Jamais en argument (il resterait dans l'historique du shell et dans la liste des processus),
 * jamais dans un fichier, jamais tapés dans un terminal : une entrée qui en est un est refusée,
 * le mot de passe s'y afficherait. Par exemple :
 *
 *   read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\n%s\n' "$IDENTIFIANT" "$MOT_DE_PASSE" \
 *     | bun --env-file=../.env scripts/messagerie-acces.ts poser agent@ministere.example
 *
 * La personne est désignée par l'adresse avec laquelle elle se connecte à Escouade (la table
 * `users`). L'adresse d'envoi est celle des brouillons et des envois ; par défaut, cette même
 * adresse. Le script n'affiche jamais l'identifiant ni le mot de passe, et le registre d'audit dit
 * seulement qu'un accès a été posé, remplacé ou retiré, et pour qui.
 *
 * Il lit `DATABASE_URL` et `KEY_ENCRYPTION_KEY`, ceux du serveur.
 */
import { sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import {
  accesLuSurEntree,
  entreeRefusee,
  poserAccesMessagerie,
  retirerAccesMessagerie,
} from "../src/plugins/messagerie-coffre";

const USAGE =
  "Usage : messagerie-acces.ts poser <adresse de la personne> [adresse d'envoi]  (identifiant et mot de passe sur l'entrée standard)\n        messagerie-acces.ts retirer <adresse de la personne>";

if (import.meta.main) {
  const [, , action, personne, adresseEnvoi] = process.argv;
  if ((action !== "poser" && action !== "retirer") || !personne) {
    console.error(USAGE);
    process.exit(2);
  }
  // Avant toute lecture : tapé dans un terminal, le mot de passe s'afficherait.
  const terminal =
    action === "poser" ? entreeRefusee(process.stdin.isTTY) : null;
  if (terminal) {
    console.error(terminal);
    process.exit(2);
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const encryptionKey = process.env.KEY_ENCRYPTION_KEY?.trim();
  if (!databaseUrl || !encryptionKey) {
    console.error("DATABASE_URL et KEY_ENCRYPTION_KEY doivent être posées.");
    process.exit(2);
  }
  const database = createDatabase(databaseUrl);
  try {
    const [trouvee] = await database
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${personne.trim().toLowerCase()}`)
      .limit(1);
    if (!trouvee) {
      console.error(
        `Aucune personne ne se connecte à Escouade avec ${personne}.`,
      );
      process.exit(1);
    }
    const service = {
      encryptionKey,
      store: createCredentialStore(database),
      auditStore: createAuditStore(database),
    };
    if (action === "retirer") {
      const retire = await retirerAccesMessagerie(service, trouvee.id);
      console.info(
        retire
          ? `Accès à la messagerie retiré pour ${personne}.`
          : `Aucun accès à la messagerie n'était posé pour ${personne}.`,
      );
    } else {
      const acces = accesLuSurEntree(
        await Bun.stdin.text(),
        (adresseEnvoi ?? personne).trim(),
      );
      await poserAccesMessagerie(service, trouvee.id, acces);
      console.info(`Accès à la messagerie posé pour ${personne}.`);
    }
  } finally {
    await database.$client.end({ timeout: 5 });
  }
}
