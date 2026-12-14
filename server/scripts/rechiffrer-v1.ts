// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Rechiffre en version 2, liée à sa place, chaque valeur encore chiffrée en version 1 (#390).
 *
 *   bun --env-file=../.env scripts/rechiffrer-v1.ts --essai   # compte, sans rien écrire
 *   bun --env-file=../.env scripts/rechiffrer-v1.ts           # réécrit
 *
 * Avec la composition Docker, le script est dans l'image du serveur, qui a déjà `DATABASE_URL` et
 * `KEY_ENCRYPTION_KEY` :
 *
 *   docker compose exec -T -w /app/server server bun scripts/rechiffrer-v1.ts --essai
 *
 * Il lit `DATABASE_URL` et `KEY_ENCRYPTION_KEY`, ceux du serveur, qui peut tourner pendant le
 * passage. Il dit combien de valeurs il a réécrites par table et par champ, et nomme chaque valeur
 * laissée en version 1 par sa place et un code, jamais par son contenu. Il n'affiche jamais une
 * valeur, une enveloppe ni la clé. Une seconde passe ne réécrit rien. Il sort avec 0 quand rien n'est
 * laissé, 1 quand une valeur est laissée ou qu'une lecture a échoué, 2 quand il ne peut pas partir.
 *
 * Le détail des règles : `src/rechiffrement-v1.ts` ; ce qu'il faut faire avant et après : guide du
 * RSSI, « Les valeurs chiffrées et leur place ».
 *
 * Les réglages du fork d'abord, comme le serveur : le script charge des modules du serveur, et
 * aucun ne doit pouvoir appeler l'extérieur (`src/sovereign-defaults.ts`).
 */
import "../src/sovereign-defaults";
import { createDatabase } from "../src/db/client";
import {
  bilanEnErreur,
  LectureRefuseeError,
  lignesDuBilan,
  rechiffrerLaVersion1,
  refusDeLaCle,
} from "../src/rechiffrement-v1";

const USAGE = "Usage : rechiffrer-v1.ts [--essai]";

if (import.meta.main) {
  const options = process.argv.slice(2);
  if (options.some((option) => option !== "--essai")) {
    console.error(USAGE);
    process.exit(2);
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const cle = process.env.KEY_ENCRYPTION_KEY?.trim();
  if (!databaseUrl || !cle) {
    console.error("DATABASE_URL et KEY_ENCRYPTION_KEY doivent être posées.");
    process.exit(2);
  }
  const refus = refusDeLaCle(cle);
  if (refus) {
    console.error(refus);
    process.exit(2);
  }
  let database: ReturnType<typeof createDatabase>;
  try {
    database = createDatabase(databaseUrl);
  } catch {
    // Les refus de `createDatabase` ne citent pas l'adresse ; celui-ci non plus, par prudence.
    console.error("DATABASE_URL ne se lit pas comme une adresse PostgreSQL.");
    process.exit(2);
  }
  let sortie = 0;
  try {
    const bilan = await rechiffrerLaVersion1(database, cle, {
      essai: options.includes("--essai"),
    });
    for (const ligne of lignesDuBilan(bilan)) console.info(ligne);
    sortie = bilanEnErreur(bilan) ? 1 : 0;
  } catch (error) {
    // Jamais le message d'une erreur inattendue : il pourrait citer une valeur.
    console.error(
      error instanceof LectureRefuseeError
        ? error.message
        : `Le passage s'est arrêté (${error instanceof Error ? error.name : "erreur"}). Ce qui a été réécrit avant l'est ; relancer le script reprend le reste.`,
    );
    sortie = 1;
  } finally {
    await database.$client.end({ timeout: 5 });
  }
  process.exit(sortie);
}
