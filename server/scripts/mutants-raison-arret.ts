// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la raison d'un appel coupé (#1995) : une autre étape qui attend la personne n'est pas un
 * Stop, et un Stop n'est pas une étape qui attend.
 *
 *   bun server/scripts/mutants-raison-arret.ts        # depuis la racine
 *   bun server/scripts/mutants-raison-arret.ts 1 3    # seulement ces numéros
 *
 * Aucune base n'est nécessaire. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const TOUR = "toolkit/tests/raison-de-l-arret.test.ts";
const CONNECTEURS = "server/tests/arret-des-connecteurs.test.ts";
const OUTILS = "server/tests/messagerie-lectures.test.ts";
const group = "raison";

const MUTANTS: Mutant[] = [
  {
    name: "l'agent intégré coupe un voisin sans dire qu'une carte attend",
    group,
    file: "toolkit/src/native-approval.ts",
    from: "            () => run.waiting !== undefined,\n",
    to: "            () => false,\n",
    suites: [TOUR],
  },
  {
    name: "un Stop passe pour une carte qui attend (agent intégré)",
    group,
    file: "toolkit/src/native-approval.ts",
    from: "            () => run.waiting !== undefined,\n",
    to: "            () => true,\n",
    suites: [TOUR],
  },
  {
    name: "les outils du tour coupent un voisin sans dire qu'une carte attend",
    group,
    file: "toolkit/src/headless-tools.ts",
    from: "                attendLaPersonne = true;\n",
    to: "",
    suites: [TOUR],
  },
  {
    name: "un tour arrêté passe pour une carte qui attend (outils du tour)",
    group,
    file: "toolkit/src/headless-tools.ts",
    from: "      let attendLaPersonne = false;\n",
    to: "      let attendLaPersonne = true;\n",
    suites: [TOUR],
  },
  {
    name: "un connecteur dit de nouveau un Stop",
    group,
    file: "server/src/plugins/arret-des-appels.ts",
    from: "  if (coupeParUneAttente(arret)) return APPEL_COUPE_PAR_UNE_ATTENTE;\n",
    to: "",
    suites: [CONNECTEURS],
  },
  {
    name: "un Stop dit qu'une carte attend",
    group,
    file: "server/src/plugins/arret-des-appels.ts",
    from: "  if (coupeParUneAttente(arret)) return APPEL_COUPE_PAR_UNE_ATTENTE;\n",
    to: "  if (arret?.aborted) return APPEL_COUPE_PAR_UNE_ATTENTE;\n",
    suites: [CONNECTEURS],
  },
  {
    name: "un appel pas encore parti dit de nouveau un tour arrêté",
    group,
    file: "server/src/plugins/tools.ts",
    from: "        text: coupeParUneAttente(execution?.signal)\n",
    to: "        text: coupeParUneAttente(undefined)\n",
    suites: [OUTILS],
  },
  {
    name: "une lecture coupée se lit de nouveau comme une panne du fournisseur",
    group,
    file: "server/src/plugins/tools.ts",
    from: "              result.text === APPEL_COUPE_PAR_UNE_ATTENTE &&\n",
    to: "              result.text === undefined &&\n",
    suites: [OUTILS],
  },
  {
    name: "une application qui écrit cette phrase sort de son enveloppe",
    group,
    file: "server/src/plugins/tools.ts",
    from: "              result.text === APPEL_COUPE_PAR_UNE_ATTENTE &&\n              coupeParUneAttente(execution?.signal)\n",
    to: "              result.text === APPEL_COUPE_PAR_UNE_ATTENTE\n",
    suites: [OUTILS],
  },
  {
    name: "un appel coupé perd la marque qui le fait traduire à l'écran",
    group,
    file: "server/src/plugins/tools.ts",
    from: "const COUPE_PAR_UNE_ATTENTE = `",
    to: "const COUPE_PAR_UNE_ATTENTE = APPEL_COUPE_PAR_UNE_ATTENTE || `",
    suites: [OUTILS],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
