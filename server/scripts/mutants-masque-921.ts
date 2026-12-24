// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de ce que le masque des secrets avalait sans le masquer, et des en-têtes qu'il laissait
 * entiers (#921) : `server/src/approvals/repere-secret.ts`.
 *
 *   bun server/scripts/mutants-masque-921.ts         # depuis la racine
 *   bun server/scripts/mutants-masque-921.ts 2 5     # seulement ces numéros
 *
 * À part de `mutants-vigilance.ts`, comme `mutants-guillemets-1568.ts`. Aucune suite n'a besoin d'une
 * base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const REPERE_SECRET = "server/src/approvals/repere-secret.ts";
const SECRETS_921_SUITE = "server/tests/repere-secret-921.test.ts";

const mutant = (name: string, from: string, to: string): Mutant => ({
  name,
  group: "masque",
  file: REPERE_SECRET,
  from,
  to,
  suites: [SECRETS_921_SUITE],
});

const MUTANTS: Mutant[] = [
  mutant(
    "les valeurs relevées ne se masquent plus : la clé collée après un Bearer laisse sa valeur lisible",
    "      if (suivant === rendu) suivant = masquerLesValeursRelevees(rendu, releve);\n",
    "",
  ),
  mutant(
    "les en-têtes entiers ne se masquent plus : une valeur à la ligne suivante passe",
    "        suivant = masquerLesEnTetesEntiers(rendu, formesPermises);",
    "        suivant = rendu;",
  ),
  mutant(
    "la clé avalée n'est plus jugée : la valeur d'une clé ordinaire est masquée aussi",
    'if (cle === null || !cleDUnSecret(cle[1] ?? "")) continue;',
    "if (cle === null) continue;",
  ),
  mutant(
    "un en-tête avalé n'est plus une clé de secret : la valeur de Cookie, collée au jeton, reste lisible",
    "    /^(?:proxy-)?(?:authorization|(?:set-)?cookie)$/i.test(nom) ||\n",
    "",
  ),
  mutant(
    "au-delà de huit valeurs du même premier mot, plus rien n'est masqué",
    "    if (valeurs.size > VALEURS_PAR_MOT) {",
    "    if (valeurs.size > VALEURS_PAR_MOT) continue;\n    if (false) {",
  ),
  mutant(
    "un Cookie en objet se masque sans porter de nom=valeur : un réglage de cookie est refusé",
    "      aMasquer.push({ debut, fin });\n  }\n  for (const trouve of texte.matchAll(EN_TETE_PUIS_LIGNE)) {",
    "      aMasquer.push({ debut, fin });\n    else aMasquer.push({ debut, fin });\n  }\n  for (const trouve of texte.matchAll(EN_TETE_PUIS_LIGNE)) {",
  ),
  mutant(
    "une forme permise à la ligne suivante est refusée",
    "valeur.includes(MASQUE) || permise(debut, fin)",
    "valeur.includes(MASQUE)",
  ),
  mutant(
    "une valeur jamais fermée à la ligne suivante passe",
    "const fin = fermant < debut ? limite : fermant;",
    "const fin = fermant < debut ? debut : fermant;",
  ),
  mutant(
    "une structure se relit à chaque en-tête qu'elle contient : Cookie: [ répété dépasse 150 ms",
    "    if (debut < lu) continue;\n    const fin = finDeLaStructure(texte, debut);\n    lu = fin;",
    "    const fin = finDeLaStructure(texte, debut);\n    lu = fin;",
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
