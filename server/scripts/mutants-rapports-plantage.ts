// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des rapports de plantage de Bun (#994) : `DO_NOT_TRACK=1` retiré, mis à une autre valeur,
 * posé hors de l'étape qui devient l'image ou après le lancement de Bun, dans une image, un service
 * de la composition, l'image tout-en-un ou `scripts/start.sh` ; et `production-entry.ts` qui charge
 * `eventsource` avant les réglages du fork. Bun lit `DO_NOT_TRACK` dans l'environnement reçu au
 * lancement : chacun de ces mutants laisse un processus Bun libre d'envoyer son rapport à
 * bun.report, ou le serveur charger un module avant `sovereign-defaults`.
 *
 *   bun server/scripts/mutants-rapports-plantage.ts         # depuis la racine
 *   bun server/scripts/mutants-rapports-plantage.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Sans base de
 * données : les suites n'en ont pas besoin.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const DO_NOT_TRACK = "tests/do-not-track.test.ts";
const SOUVERAIN = "server/tests/sovereign-defaults.test.ts";
const SEPARATION = "server/tests/separate-workspaces.test.ts";

const ENV = "ENV DO_NOT_TRACK=1\n";

const MUTANTS: Mutant[] = [
  // --- Les images.
  {
    name: "image du serveur : ENV DO_NOT_TRACK=1 retiré (serveur, migrate, worker)",
    group: "images",
    file: "server/Dockerfile",
    from: ENV,
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "image du serveur : une étape ajoutée après ENV le laisse hors de l'image",
    group: "images",
    file: "server/Dockerfile",
    from: ENV,
    to: `${ENV}\nFROM oven/bun:1.4.3 AS sans-reglage\n`,
    suites: [DO_NOT_TRACK],
  },
  {
    name: "image de l'ordinateur : DO_NOT_TRACK=0 (ordinateur, sortie, ordinateurs du superviseur)",
    group: "images",
    file: "agent-computer/Dockerfile",
    from: ENV,
    to: "ENV DO_NOT_TRACK=0\n",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "image du superviseur : ENV DO_NOT_TRACK=1 retiré",
    group: "images",
    file: "supervisor/Dockerfile",
    from: ENV,
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "image tout-en-un : ENV DO_NOT_TRACK=1 retiré",
    group: "images",
    file: "Dockerfile",
    from: ENV,
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "image de Judilibre : ENV DO_NOT_TRACK=1 retiré",
    group: "images",
    file: "docker/judilibre/Dockerfile",
    from: ENV,
    to: "",
    suites: [DO_NOT_TRACK],
  },
  // --- Les compositions.
  {
    name: "composition : le serveur sans DO_NOT_TRACK, que .env pourrait rouvrir",
    group: "compositions",
    file: "docker-compose.yml",
    from: '      DO_NOT_TRACK: "1"\n      # Every address below names a service',
    to: "      # Every address below names a service",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "composition : le worker avec DO_NOT_TRACK à 0",
    group: "compositions",
    file: "docker-compose.yml",
    from: '      DO_NOT_TRACK: "1"\n    depends_on:\n      migrate:',
    to: '      DO_NOT_TRACK: "0"\n    depends_on:\n      migrate:',
    suites: [DO_NOT_TRACK],
  },
  {
    name: "composition : le mandataire de sortie sans DO_NOT_TRACK",
    group: "compositions",
    file: "docker-compose.yml",
    from: '      DO_NOT_TRACK: "1"\n      SORTIE_HOTES:',
    to: "      SORTIE_HOTES:",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "composition de Judilibre : DO_NOT_TRACK retiré, que .env pourrait rouvrir",
    group: "compositions",
    file: "docker/judilibre/compose.yaml",
    from: '      DO_NOT_TRACK: "1"\n',
    to: "",
    suites: [DO_NOT_TRACK],
  },
  // --- L'image tout-en-un et le lanceur de la machine.
  {
    name: "tout-en-un : le serveur lancé sans reposer DO_NOT_TRACK",
    group: "lancement",
    file: "docker/s6/s6-rc.d/api/run",
    from: "export DO_NOT_TRACK=1\n",
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "tout-en-un : DO_NOT_TRACK posé après le lancement du serveur",
    group: "lancement",
    file: "docker/s6/s6-rc.d/api/run",
    from: "export DO_NOT_TRACK=1\nexec s6-setuidgid apiuser /usr/local/bin/bun src/index.ts\n",
    to: "exec s6-setuidgid apiuser /usr/local/bin/bun src/index.ts\nexport DO_NOT_TRACK=1\n",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "tout-en-un : migrate lancé sans DO_NOT_TRACK",
    group: "lancement",
    file: "docker/s6/scripts/migrate.sh",
    from: "export DO_NOT_TRACK=1\n",
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "tout-en-un : la décision « une personne » lancée sans reposer DO_NOT_TRACK (#496)",
    group: "lancement",
    file: "docker/s6/scripts/separate-workspaces.sh",
    from: "  export DO_NOT_TRACK=1\n",
    to: "",
    suites: [DO_NOT_TRACK, SEPARATION],
  },
  {
    name: "scripts/start.sh n'exporte plus DO_NOT_TRACK (macOS et Windows envoient le rapport)",
    group: "lancement",
    file: "scripts/start.sh",
    from: "export DO_NOT_TRACK=1\n",
    to: "",
    suites: [DO_NOT_TRACK],
  },
  // --- Les suites de #994 (#1016).
  {
    name: "composition : un service qui reprend l'image du serveur par son seul nom, sans DO_NOT_TRACK (#1016)",
    group: "compositions",
    file: "docker-compose.yml",
    from: '  worker:\n    profiles: ["openbot"]\n',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: une variable de Compose, laissée telle quelle.
    to: '  planificateur:\n    profiles: ["openbot"]\n    image: ${SERVER_IMAGE:-openbot-server:latest}\n  worker:\n    profiles: ["openbot"]\n',
    suites: [DO_NOT_TRACK],
  },
  {
    name: "composition : le harnais choisi sans DO_NOT_TRACK (#1016)",
    group: "compositions",
    file: "docker-compose.yml",
    from: '      DO_NOT_TRACK: "1"\n      # Every harness refuses without this',
    to: "      # Every harness refuses without this",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "tout-en-un : DO_NOT_TRACK posé sans export devant le serveur (#1016)",
    group: "lancement",
    file: "docker/s6/s6-rc.d/api/run",
    from: "export DO_NOT_TRACK=1\n",
    to: "DO_NOT_TRACK=1\n",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "server/bunfig.toml sans telemetry = false : db:migrate envoie le rapport (#1016)",
    group: "lancement à la main",
    file: "server/bunfig.toml",
    from: "telemetry = false\n",
    to: "",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "bun test : DO_NOT_TRACK n'est plus posé dans le processus (#1016)",
    group: "lancement à la main",
    file: "scripts/sans-rapport-de-plantage.ts",
    from: "if (setenv) setenv(",
    to: "if (false) setenv?.(",
    suites: [DO_NOT_TRACK],
  },
  {
    name: "ordinateur du superviseur : DO_NOT_TRACK n'est plus posé, une image d'avant #994 ne l'a pas (#1016)",
    group: "ordinateurs",
    file: "supervisor/src/environment.ts",
    from: '    "DO_NOT_TRACK=1",\n',
    to: "",
    suites: ["supervisor/tests/environment.test.ts"],
  },
  {
    name: "terminal du collègue IA : un bun qu'il lance n'a plus DO_NOT_TRACK (#1016)",
    group: "ordinateurs",
    file: "agent-computer/src/shell.ts",
    from: '  if (env.DO_NOT_TRACK === undefined) env.DO_NOT_TRACK = "1";\n',
    to: "",
    suites: ["agent-computer/tests/shell.test.ts"],
  },
  // --- L'ordre d'import du serveur en production.
  {
    name: "production-entry.ts : eventsource chargé avant les réglages du fork",
    group: "ordre d'import",
    file: "server/src/production-entry.ts",
    from: 'import "./sovereign-defaults";\nimport "eventsource";\n',
    to: 'import "eventsource";\nimport "./sovereign-defaults";\n',
    suites: [SOUVERAIN],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
