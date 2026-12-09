// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la remise entre deux pas (#428, spec 14 §2 et §3) : seules les marques que l'exécution
 * a posées dans son flux sont remplacées par les messages de la personne, et un appel du modèle à
 * l'outil de la marque, par son nom, reste un appel d'outil inconnu ordinaire ; un fournisseur qui
 * refuse l'appel qui porte des messages remis fait refaire le même pas une fois, sans eux, et plus
 * rien n'est remis dans l'exécution ; un message déjà dans la conversation n'est pas remis une seconde
 * fois, ni ceux qui le suivent.
 *
 *   bun server/scripts/mutants-remise.ts         # depuis la racine
 *   bun server/scripts/mutants-remise.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// La suite.
const REMISE_TESTS = "toolkit/tests/remise-entre-deux-pas.test.ts";

// Le fichier muté.
const REMISE = "toolkit/src/copilotkit/remise.ts";

const MUTANTS: Mutant[] = [
  {
    name: "marque : tout début d'appel au nom de l'outil de la marque est retiré, même un appel du modèle",
    group: "marque",
    file: REMISE,
    from: "      if (!remise.marques.has(marque)) return of(event);",
    to: '      if ((start as { toolCallName?: unknown }).toolCallName !== "escouade_message_remis") return of(event);',
    suites: [REMISE_TESTS],
  },
  {
    name: "marque : la marque posée n'est pas retenue, et le faux appel d'outil entre dans la conversation",
    group: "marque",
    file: REMISE,
    from: "    remise.marques.add(lot.marque);\n",
    to: "",
    suites: [REMISE_TESTS],
  },
  {
    name: "refus : le pas refusé avec les messages remis fait échouer l'exécution",
    group: "refus",
    file: REMISE,
    from: '      journal("queue-delivery-refused", error);',
    to: "      throw error;",
    suites: [REMISE_TESTS],
  },
  {
    name: "refus : le pas refait porte encore les messages rendus à la file",
    group: "refus",
    file: REMISE,
    from: "      // Le même pas, une fois, sans eux. Un second refus est celui du pas : il remonte.\n      return inner.doStream({\n        ...options,\n        prompt: enPlace(options.prompt, remise.lots),",
    to: "      // Le même pas, une fois, sans eux. Un second refus est celui du pas : il remonte.\n      return inner.doStream({\n        ...options,\n        prompt: enPlace(options.prompt, [...remise.lots, lot]),",
    suites: [REMISE_TESTS],
  },
  {
    name: "refus : après un refus, les pas suivants remettent encore les messages",
    group: "refus",
    file: REMISE,
    from: "    if (threadId === undefined || remise.refusee) return [];",
    to: "    if (threadId === undefined) return [];",
    suites: [REMISE_TESTS],
  },
  {
    name: "déjà là : un message déjà dans la conversation est remis une seconde fois",
    group: "déjà là",
    file: REMISE,
    from: "  remise.dejaLa = new Set(messages.map((message) => message.id));",
    to: "  remise.dejaLa = new Set();",
    suites: [REMISE_TESTS],
  },
  {
    name: "déjà là : les messages qui suivent un message déjà dans la conversation passent devant lui",
    group: "déjà là",
    file: REMISE,
    from: "      premierDejaLa === -1 ? lus : lus.slice(0, premierDejaLa)",
    to: "      lus.filter((message) => !remise.dejaLa.has(message.id))",
    suites: [REMISE_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
