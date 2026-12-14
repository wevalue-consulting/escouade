// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Pose ou retire l'accès d'une personne à son agenda CalDAV, dans le coffre du déploiement (#1051).
 *
 *   bun --env-file=../.env scripts/agenda-acces.ts poser <adresse-de-connexion-de-la-personne> [adresse-de-la-personne]
 *   bun --env-file=../.env scripts/agenda-acces.ts retirer <adresse-de-connexion-de-la-personne>
 *
 * `poser` lit DEUX LIGNES SUR L'ENTRÉE STANDARD : l'identifiant CalDAV, puis le secret (mot de passe
 * d'application OX de type `caldav`, ou `<channel_id><token>` d'un channel de Calendars). Jamais en
 * argument, jamais dans un fichier, jamais tapés dans un terminal : une entrée qui en est un est
 * refusée. Par exemple :
 *
 *   read -r IDENTIFIANT && read -rs SECRET && printf '%s\n%s\n' "$IDENTIFIANT" "$SECRET" \
 *     | bun --env-file=../.env scripts/agenda-acces.ts poser agent@ministere.example
 *
 * La personne est désignée par l'adresse avec laquelle elle se connecte à Escouade. L'adresse de la
 * personne, organisatrice de ses invitations quand le serveur ne la donne pas, est par défaut cette
 * même adresse. Le script n'affiche jamais l'identifiant ni le secret.
 *
 * Il lit `DATABASE_URL` et `KEY_ENCRYPTION_KEY`, ceux du serveur.
 */
import { sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import {
  accesAgendaLuSurEntree,
  entreeAgendaRefusee,
  poserAccesAgenda,
  retirerAccesAgenda,
} from "../src/plugins/agenda-coffre";

const USAGE =
  "Usage : agenda-acces.ts poser <adresse de la personne> [adresse de la personne pour ses invitations]  (identifiant et secret sur l'entrée standard)\n        agenda-acces.ts retirer <adresse de la personne>";

if (import.meta.main) {
  const [, , action, personne, adresse] = process.argv;
  if ((action !== "poser" && action !== "retirer") || !personne) {
    console.error(USAGE);
    process.exit(2);
  }
  const terminal =
    action === "poser" ? entreeAgendaRefusee(process.stdin.isTTY) : null;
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
      const retire = await retirerAccesAgenda(service, trouvee.id);
      console.info(
        retire
          ? `Accès à l'agenda retiré pour ${personne}.`
          : `Aucun accès à l'agenda n'était posé pour ${personne}.`,
      );
    } else {
      const acces = accesAgendaLuSurEntree(
        await Bun.stdin.text(),
        (adresse ?? personne).trim(),
      );
      await poserAccesAgenda(service, trouvee.id, acces);
      console.info(`Accès à l'agenda posé pour ${personne}.`);
    }
  } finally {
    await database.$client.end({ timeout: 5 });
  }
}
