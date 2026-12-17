// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du fuseau d'une routine (#1764) : le tour qu'une routine lance reçoit le fuseau de la
 * routine, celui de son heure de lancement, vérifié comme celui du navigateur ; UTC, la valeur par
 * défaut d'une routine créée sans fuseau, n'en donne aucun ; le tour sans navigateur le pose dans ses
 * `forwardedProps` sous la clé du navigateur, et une reprise garde celui de son instantané.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-fuseau-routines.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-fuseau-routines.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Sans
 * `TEST_DATABASE_URL`, le mutant que seule la suite d'intégration voit est annoncé non mesuré.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const RUNNER_TESTS = "server/tests/routine-runner.test.ts";
const RUN_TURN_TESTS = "server/tests/routine-run-turn.test.ts";
const STORE_TESTS = "server/tests/routines-store.integration.test.ts";

// Les fichiers mutés.
const RUNNER = "server/src/routines/runner.ts";
const STORE = "server/src/routines/store.ts";
const RUN_TURN = "toolkit/src/run-turn.ts";

const MUTANTS: Mutant[] = [
  {
    name: "lecture : le fuseau de la routine n'est pas lu avec son passage",
    group: "lecture",
    file: STORE,
    from: "          timezone: routines.timezone,\n",
    to: "",
    suites: [STORE_TESTS],
  },
  {
    name: "routine : le tour ne reçoit pas le fuseau de la routine",
    group: "routine",
    file: RUNNER,
    from: "          ...(timeZone ? { timeZone } : {}),\n        }));",
    to: "        }));",
    suites: [RUNNER_TESTS],
  },
  {
    name: "routine : un fuseau mal formé passe au tour sans être vérifié",
    group: "routine",
    file: RUNNER,
    from: "    const fuseau = personTimeZone(context.timezone);",
    to: "    const fuseau = context.timezone;",
    suites: [RUNNER_TESTS],
  },
  {
    name: "routine : UTC, la valeur par défaut, est donné au tour pour le fuseau de la personne",
    group: "routine",
    file: RUNNER,
    from: '    const timeZone = fuseau === "UTC" ? undefined : fuseau;',
    to: "    const timeZone = fuseau;",
    suites: [RUNNER_TESTS],
  },
  {
    name: "tour : le fuseau donné par l'hôte n'arrive pas à la construction du tour",
    group: "tour",
    file: RUN_TURN,
    from: "      ...(timeZone ? { timeZone } : {}),\n    });",
    to: "    });",
    suites: [RUN_TURN_TESTS],
  },
  {
    name: "tour : le fuseau n'est pas posé dans les forwardedProps",
    group: "tour",
    file: RUN_TURN,
    from: "            ...(timeZone ? { [PERSON_TIME_ZONE_PROP]: timeZone } : {}),\n",
    to: "",
    suites: [RUN_TURN_TESTS],
  },
  {
    name: "tour : sans compétence choisie, le fuseau seul ne pose rien",
    group: "tour",
    file: RUN_TURN,
    from: "      skill || timeZone\n",
    to: "      skill\n",
    suites: [RUN_TURN_TESTS],
  },
  {
    name: "reprise : le fuseau de l'hôte remplace celui de l'instantané",
    group: "reprise",
    file: RUN_TURN,
    from: '            ...(timeZone ? { [PERSON_TIME_ZONE_PROP]: timeZone } : {}),\n            ...(carried && typeof carried === "object" ? carried : {}),\n',
    to: '            ...(carried && typeof carried === "object" ? carried : {}),\n            ...(timeZone ? { [PERSON_TIME_ZONE_PROP]: timeZone } : {}),\n',
    suites: [RUN_TURN_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set([STORE_TESTS]) });
