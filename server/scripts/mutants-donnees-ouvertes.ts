// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des données ouvertes de l'État (#873, spec 29 §7) : le serveur MCP officiel de
 * data.gouv.fr, fermé tant que l'exploitant ne nomme pas `donnees-ouvertes` dans
 * `OPENBOT_PUBLIC_SOURCES`. Ni offert ni ajoutable (`catalogueOffered`) ; une ligne déjà en base
 * n'appelle pas data.gouv.fr, et l'administrateur comme le modèle lisent la phrase qui nomme la
 * source (`closedEntryRefusal`, `publicSourceRefusal`) ; ses dix outils relus sont des lectures, et
 * tout autre outil qu'il annoncerait reste une écriture.
 *
 *   bun server/scripts/mutants-donnees-ouvertes.ts         # depuis la racine
 *   bun server/scripts/mutants-donnees-ouvertes.ts 2 3     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-donnees-ouvertes.ts   # avec l'intégration
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, la suite d'intégration est sautée, et un mutant qui n'a qu'elle est annoncé
 * non mesuré. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const UNIT = "server/tests/donnees-ouvertes-serveur-mcp.test.ts";
const LIGNES = "server/tests/donnees-ouvertes-serveur-mcp.integration.test.ts";
const RECHERCHE = "server/tests/web-research-closed.test.ts";

// Le fichier muté.
const CATALOGUE = "server/src/plugins/catalogue.ts";

const MUTANTS: Mutant[] = [
  {
    name: "fermé : le serveur de data.gouv.fr est offert sans OPENBOT_PUBLIC_SOURCES (défaut ouvert)",
    group: "catalogue",
    file: CATALOGUE,
    from: "  if (publicSource !== undefined)\n    return namedIn(environment[PUBLIC_SOURCES_VARIABLE], publicSource);\n",
    to: "",
    suites: [UNIT, RECHERCHE, LIGNES],
  },
  {
    name: "la variable d'une autre porte ouvre la source publique",
    group: "catalogue",
    file: CATALOGUE,
    from: "    return namedIn(environment[PUBLIC_SOURCES_VARIABLE], publicSource);\n",
    to: "    return namedIn(environment[CATALOGUE_APPS_VARIABLE], publicSource);\n",
    suites: [UNIT],
  },
  {
    name: "une ligne déjà en base fermée est refusée avec la phrase de la recherche web, pas celle de la source",
    group: "refus",
    file: CATALOGUE,
    from: "  const closedSource = publicSourceRefusal(entry, environment);\n  if (closedSource) return closedSource;\n",
    to: "",
    suites: [UNIT, LIGNES],
  },
  {
    name: "sans la liste relue, un outil que l'instance ajouterait passe pour une lecture",
    group: "outils",
    file: CATALOGUE,
    from: '    readTools: Object.freeze([\n      "search_datasets",\n',
    to: '    readTools: undefined && Object.freeze([\n      "search_datasets",\n',
    suites: [UNIT],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([LIGNES]) });
