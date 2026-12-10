// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des fiches du catalogue de collègues IA (#96, spec 02 §1) : la règle qui refuse un
 * élargissement (`approvals/regles-de-fiche.ts`, zone sensible), qui n'admet que `ask` et
 * `hand_off`, telles qu'elles sont écrites, et refuse tout autre champ ; la fiche qui la porte,
 * écartée en entier, avec la raison que montre l'écran ; un champ que le format n'a pas, qui écarte
 * la fiche ; une proposition qui ne fait pas que lire, écartée seule ; le chargement, qui ne lève
 * jamais, et le serveur qui lit le catalogue au démarrage.
 *
 *   bun server/scripts/mutants-catalogue.ts         # depuis la racine
 *   bun server/scripts/mutants-catalogue.ts 1 4     # seulement ces numéros
 *
 * Suites unitaires seulement, sans base. Chaque mutant modifie un passage d'un fichier, lance la
 * suite qui doit le tenir, puis remet le fichier octet pour octet. Un mutant est tué quand au moins
 * un test de la suite échoue.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const REGLES_TESTS = "server/tests/regles-de-fiche.test.ts";
const FICHES_TESTS = "server/tests/catalogue-fiches.test.ts";

// Les fichiers mutés.
const REGLES = "server/src/approvals/regles-de-fiche.ts";
const FICHES = "server/src/catalogue/fiches.ts";
const INDEX = "server/src/index.ts";

const ADMIS = '  if (behaviour === "ask" || behaviour === "hand_off")\n';

const MUTANTS: Mutant[] = [
  {
    name: "élargir : une règle allow est admise",
    group: "élargir",
    file: REGLES,
    from: ADMIS,
    to: '  if (behaviour === "ask" || behaviour === "hand_off" || behaviour === "allow")\n',
    suites: [REGLES_TESTS, FICHES_TESTS],
  },
  {
    name: "élargir : une règle pre_approved est admise",
    group: "élargir",
    file: REGLES,
    from: ADMIS,
    to: '  if (behaviour === "ask" || behaviour === "hand_off" || behaviour === "pre_approved")\n',
    suites: [REGLES_TESTS, FICHES_TESTS],
  },
  {
    name: "élargir : un comportement à peu près juste (« ASK », « ask ») est lu au plus près",
    group: "élargir",
    file: REGLES,
    from: "  const behaviour = regle.behaviour;\n",
    to: '  const behaviour = typeof regle.behaviour === "string" ? regle.behaviour.trim().toLowerCase() : regle.behaviour;\n',
    suites: [REGLES_TESTS],
  },
  {
    name: "élargir : une règle de fiche peut porter bot_id ou account",
    group: "élargir",
    file: REGLES,
    from: "  const autre = Object.keys(regle).find(",
    to: "  const autre = Object.keys({}).find(",
    suites: [REGLES_TESTS],
  },
  {
    name: "fiche : ses règles d'action ne sont pas lues, et une règle allow passe",
    group: "fiche",
    file: FICHES,
    from: "      actionRules: reglesDeFiche(\n        value.action_rules,",
    to: "      actionRules: reglesDeFiche(\n        [],",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : la raison d'une règle qui élargit n'est plus celle que montre l'écran",
    group: "fiche",
    file: FICHES,
    from: "    if (error instanceof RegleDeFicheRefusee || error instanceof Faute)",
    to: "    if (error instanceof Faute)",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de collègue que le format n'a pas (team_lead, réglage de vigilance) est ignoré",
    group: "fiche",
    file: FICHES,
    from: "    const champ = champEnTrop(value, CHAMPS_DE_COLLEGUE);",
    to: "    const champ = champEnTrop(value, Object.keys(value));",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de fiche que le format n'a pas (approval_team_settings) est ignoré",
    group: "fiche",
    file: FICHES,
    from: "  const autre = champEnTrop(document, CHAMPS_DE_FICHE);",
    to: "  const autre = champEnTrop(document, Object.keys(document));",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un collègue externe, avec son adresse, entre dans une fiche",
    group: "fiche",
    file: FICHES,
    from: '    if (value.type !== "built-in")',
    to: "    if (value.type === undefined)",
    suites: [FICHES_TESTS],
  },
  {
    name: "propositions : une proposition qui ne fait pas que lire reste",
    group: "propositions",
    file: FICHES,
    from: "    const { retenues, ecartees } = trierPropositions(agent.starterSuggestions);",
    to: "    const { retenues, ecartees } = { retenues: agent.starterSuggestions, ecartees: [] };",
    suites: [FICHES_TESTS],
  },
  {
    name: "démarrage : une fiche fautive fait échouer le chargement, et le serveur avec lui",
    group: "démarrage",
    file: FICHES,
    from: "    } catch (error) {\n      ecartees.push(",
    to: "    } catch (error) {\n      throw error;\n      ecartees.push(",
    suites: [FICHES_TESTS],
  },
  {
    name: "démarrage : le serveur ne lit plus le catalogue",
    group: "démarrage",
    file: INDEX,
    from: "await chargerCatalogue(CATALOGUE_LIVRE);\n",
    to: "",
    suites: [FICHES_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
