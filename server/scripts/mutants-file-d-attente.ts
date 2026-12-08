// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la file des messages écrits pendant un tour, gardée sur le serveur (#427) : le fil
 * d'un autre membre est refusé ; dix messages en attente au plus, et la longueur d'un message ;
 * l'ordre d'arrivée ; une seule prise, jamais pendant le tour ; **Retirer** tant qu'il attend ; le
 * serveur attend 30 secondes après la fin du tour ; l'application garde sur le serveur et prend à la
 * fin du tour.
 *
 *   bun server/scripts/mutants-file-d-attente.ts         # depuis la racine
 *   bun server/scripts/mutants-file-d-attente.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Les suites
 * d'intégration demandent `TEST_DATABASE_URL` ; sans elle, leurs mutants sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const ROUTE = "server/tests/file-d-attente.test.ts";
const BASE = "server/tests/file-d-attente.integration.test.ts";
const BALAYAGE = "server/tests/file-d-attente-serveur.integration.test.ts";
const ECRAN = "app/tests/file-d-attente-serveur.test.tsx";
const NEEDS_DATABASE = new Set([BASE, BALAYAGE]);

// Les fichiers mutés.
const FILE = "server/src/channels/file-d-attente.ts";
const SERVEUR = "server/src/channels/file-d-attente-serveur.ts";
const VUE = "app/src/components/channels/conversation-view.tsx";

const MUTANTS: Mutant[] = [
  {
    name: "un membre écrit dans le fil d'un autre membre",
    group: "droits",
    file: FILE,
    from: "      if (!thread || thread.threadId !== input.threadId) throw notFound();",
    to: "      if (!thread) throw notFound();",
    suites: [BASE],
  },
  {
    name: "un onzième message attend",
    group: "limites",
    file: FILE,
    from: "        if (waiting.length >= MAX_QUEUED_PER_THREAD)",
    to: "        if (waiting.length > MAX_QUEUED_PER_THREAD)",
    suites: [BASE],
  },
  {
    name: "un message plus long qu'un message ordinaire attend",
    group: "limites",
    file: FILE,
    from: "  if (text.length > MAX_QUEUED_TEXT)",
    to: "  if (text.length > MAX_QUEUED_TEXT + 1)",
    suites: [ROUTE],
  },
  {
    name: "les messages pris partent dans l'ordre inverse de leur arrivée",
    group: "ordre",
    file: FILE,
    from: "      left.createdAt.getTime() - right.createdAt.getTime() ||",
    to: "      right.createdAt.getTime() - left.createdAt.getTime() ||",
    suites: [BASE],
  },
  {
    name: "une seconde prise reprend des messages déjà partis",
    group: "une seule fois",
    file: FILE,
    from: '          eq(queuedMessages.state, "pending"),\n          ...(extra ? [extra] : []),',
    to: "          ...(extra ? [extra] : []),",
    suites: [BASE],
  },
  {
    name: "l'onglet prend les messages entre deux exécutions du tour",
    group: "une seule fois",
    file: FILE,
    from: "      if (await working(thread.threadId)) return null;",
    to: "",
    suites: [BASE],
  },
  {
    name: "Retirer retire un message déjà parti",
    group: "retirer",
    file: FILE,
    from: '              eq(queuedMessages.id, id),\n              eq(queuedMessages.threadId, thread.threadId),\n              eq(queuedMessages.state, "pending"),',
    to: "              eq(queuedMessages.id, id),\n              eq(queuedMessages.threadId, thread.threadId),",
    suites: [BASE],
  },
  {
    name: "le serveur prend les messages sans attendre 30 secondes",
    group: "serveur",
    file: SERVEUR,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "< now() - make_interval(secs => ${SERVER_DRAIN_DELAY_MS / 1000})`",
    to: "< now()`",
    suites: [BALAYAGE],
  },
  {
    name: "un message écrit pendant un tour attend dans l'onglet",
    group: "écran",
    file: VUE,
    from: "            ? { onQueueToServer: queueOnServer }",
    to: "            ? {}",
    suites: [ECRAN],
  },
  {
    name: "l'onglet prend la file pendant un tour du serveur",
    group: "écran",
    file: VUE,
    from: "    if (!queue || serverWorking || !online || disabled) return;",
    to: "    if (!queue || !online || disabled) return;",
    suites: [ECRAN],
  },
  {
    name: "Retirer laisse le message sur le serveur",
    group: "écran",
    file: VUE,
    from: "                serverQueue.remove(id);\n",
    to: "",
    suites: [ECRAN],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
