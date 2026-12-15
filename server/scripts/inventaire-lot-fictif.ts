// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1401) : l'essai reproductible de l'inventaire avant traitement d'un lot (#1059). Il
 * range les vingt fiches fictives et leurs cinq pièges dans un faux Fichiers local, les lit par le
 * vrai connecteur, et affiche le récapitulatif, puis les originaux relus et revérifiés par le serveur
 * (#1520). Rien ne sort de la machine, rien n'est modifié.
 *
 *   cd server && bun scripts/inventaire-lot-fictif.ts
 *
 * Il sort en erreur si le récapitulatif n'a pas vingt entrées, si une requête autre qu'une lecture
 * est partie, ou si un original a changé.
 */
import { recapitulatifTexte } from "../src/documents/inventaire-lot";
import { verificationOriginauxTexte } from "../src/documents/originaux-lot";
import { inventorierLeLotFictif } from "../tests/support/lot-fictif-fichiers";

const essai = await inventorierLeLotFictif();
console.log(recapitulatifTexte(essai.inventaire));
console.log("\nLes originaux, relus après l'inventaire :");
console.log(verificationOriginauxTexte(essai.verification));
const ecritures = essai.requetes.filter((requete) => requete.method !== "GET");
console.log(
  `\nRequêtes au faux Fichiers : ${essai.requetes.length}, dont ${ecritures.length} autre(s) qu'une lecture. Originaux intacts : ${essai.originauxIntacts ? "oui" : "non"}.`,
);
if (
  essai.inventaire.recapitulatif.total !== 20 ||
  ecritures.length > 0 ||
  !essai.originauxIntacts
)
  process.exit(1);
