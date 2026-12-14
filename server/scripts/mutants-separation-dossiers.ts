// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la séparation des dossiers dans l'image tout-en-un (#496) : le script
 * `docker/s6/scripts/separate-workspaces.sh` ne coupe la séparation que si le serveur se dit en
 * mode une personne. Une seule règle, `modeUnePersonne` (`server/src/config.ts`), que le serveur suit
 * pour `config.singleUser` et que le script lit par `server/scripts/mode-une-personne.ts` ; une
 * autorité d'organisation y compte pour plusieurs personnes. Dans le doute, le script sépare : une
 * commande en échec, qui pend au-delà de son délai, ou dont la réponse n'est pas exactement la ligne
 * `une-personne`. Le DO_NOT_TRACK de ce lancement est tenu par `mutants-rapports-plantage.ts`.
 *
 *   bun server/scripts/mutants-separation-dossiers.ts         # depuis la racine
 *   bun server/scripts/mutants-separation-dossiers.ts 1 3     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue.
 * `BANC_A_SEC=1` ne fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const SEPARATION = "server/tests/separate-workspaces.test.ts";
const CONFIG_TESTS = "server/tests/config.test.ts";

// Les fichiers mutés.
const CONFIG = "server/src/config.ts";
const COMMANDE = "server/scripts/mode-une-personne.ts";
const SCRIPT = "docker/s6/scripts/separate-workspaces.sh";

const MUTANTS: Mutant[] = [
  // --- L'autorité d'organisation.
  {
    name: "règle : l'autorité d'organisation est oubliée, le serveur et le script se croient seuls",
    group: "organisation",
    file: CONFIG,
    from: "    !identity.organizationAuthUrl &&\n    singleUserAllowed(",
    to: "    singleUserAllowed(",
    suites: [SEPARATION, CONFIG_TESTS],
  },
  {
    name: "commande : l'autorité d'organisation n'arrive pas à la règle, le script coupe la séparation",
    group: "organisation",
    file: COMMANDE,
    from: "  modeUnePersonne(process.env) ?",
    to: '  modeUnePersonne({ ...process.env, OPENBOT_ORGANIZATION_AUTH_URL: "" }) ?',
    suites: [SEPARATION],
  },
  {
    name: "serveur : loadConfig oublie l'autorité d'organisation que le script lit encore",
    group: "organisation",
    file: CONFIG,
    from: "    singleUser: singleUserFrom(environment, { auth, organizationAuthUrl }),",
    to: "    singleUser: singleUserFrom(environment, {\n      auth,\n      organizationAuthUrl: undefined,\n    }),",
    suites: [SEPARATION],
  },
  // --- Dans le doute, séparer.
  {
    name: "doute : une décision illisible coupe la séparation",
    group: "doute",
    file: SCRIPT,
    from: "    echo on\n    ;;",
    to: "    echo off\n    ;;",
    suites: [SEPARATION],
  },
  {
    name: "doute : une commande en échec arrête le script, et le service computer avec lui",
    group: "doute",
    file: SCRIPT,
    from: ") || decision=\n",
    to: ")\n",
    suites: [SEPARATION],
  },
  {
    name: "doute : une commande qui pend retient l'ordinateur au démarrage, sans délai",
    group: "doute",
    file: SCRIPT,
    from: "  timeout -k 5 60 s6-setuidgid",
    to: "  s6-setuidgid",
    suites: [SEPARATION],
  },
  {
    name: "doute : seule la dernière ligne de la réponse est lue",
    group: "doute",
    file: SCRIPT,
    from: 'case "$decision" in',
    to: `case "$(printf '%s\\n' "$decision" | tail -n 1)" in`,
    suites: [SEPARATION],
  },
  {
    name: "doute : une ligne « une-personne » parmi d'autres suffit à couper la séparation",
    group: "doute",
    file: SCRIPT,
    from: 'case "$decision" in',
    to: `printf '%s\\n' "$decision" | grep -qx une-personne && decision=une-personne\ncase "$decision" in`,
    suites: [SEPARATION],
  },
  {
    name: "doute : une réponse qui contient « une-personne » sans l'être coupe la séparation",
    group: "doute",
    file: SCRIPT,
    from: "  une-personne) echo off ;;",
    to: "  *une-personne*) echo off ;;",
    suites: [SEPARATION],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
