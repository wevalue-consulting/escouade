// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la conversation hors ligne (#555) : un message écrit hors ligne survit au changement
 * de conversation. La vue qui se démonte confie sa file à `composer/offline-outbox.ts`, qui l'envoie
 * dans sa conversation au retour du réseau, une fois ; la vue qui se rouvre reprend ce qui attend
 * encore ; un envoi qui échoue n'est pas retenté tout seul.
 *
 *   bun server/scripts/mutants-hors-ligne.ts         # depuis la racine
 *   bun server/scripts/mutants-hors-ligne.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Aucune de
 * ces suites n'a besoin de base de données.
 *
 * Sur le modèle de `mutants-ecrans-masques.ts`.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// La suite.
const FILE = "app/tests/hors-ligne-file.test.tsx";

// Les fichiers mutés.
const VUE = "app/src/components/channels/conversation-view.tsx";
const BOITE = "app/src/components/channels/composer/offline-outbox.ts";
const CONVERSATION_APP = "app/src/components/channels/channel-chat.tsx";

const MUTANTS: Mutant[] = [
  // Terminé quand (#555) : un mutant qui vide la file au démontage fait échouer le test.
  {
    name: "la vue qui se démonte lâche sa file au lieu de la confier",
    group: "démontage",
    file: VUE,
    from: "        leaveOffline(\n          channelId,\n          left,\n",
    to: "        Array.of(\n          channelId,\n          left,\n",
    suites: [FILE],
  },
  {
    name: "le réseau revenu au moment du changement de conversation fait lâcher la file",
    group: "démontage",
    file: VUE,
    from: "(waitsForNetwork.current || !isOnline())",
    to: "(!isOnline())",
    suites: [FILE],
  },
  {
    name: "un message garé hors ligne n'est pas retenu comme tel",
    group: "démontage",
    file: VUE,
    from: "          waitsForNetwork.current = true;\n          // La personne a écrit",
    to: "          // La personne a écrit",
    suites: [FILE],
  },
  {
    name: "un message écrit hors ligne, rendu par un envoi raté de la boîte, est lâché au départ suivant",
    group: "démontage",
    file: VUE,
    from: "      if (messages.length === 0) return;\n      waitsForNetwork.current = true;\n",
    to: "      if (messages.length === 0) return;\n",
    suites: [FILE],
  },
  {
    name: "un message écrit hors ligne, rendu par un envoi raté de la vue elle-même, est lâché au départ",
    group: "démontage",
    file: VUE,
    from: "          if (writtenOffline) waitsForNetwork.current = true;\n",
    to: "",
    suites: [FILE],
  },
  // Revue de la PR 643 : la personne quitte la conversation pendant l'envoi de sa file, qui échoue.
  // #1127 : sendLocal réunit les deux envois. Isoler la reprise automatique
  // et l'envoi explicite pour que chacun exige son propre test.
  {
    name: "un envoi de la file raté après le départ de la personne rend ses messages à une vue fermée",
    group: "démontage",
    file: VUE,
    from: "if (writtenOffline && gone.current && channelId !== undefined) {",
    to: "if (explicit && writtenOffline && gone.current && channelId !== undefined) {",
    suites: [FILE],
  },
  {
    name: "un envoi joint raté après le départ de la personne rend ses messages à une vue fermée",
    group: "démontage",
    file: VUE,
    from: "if (writtenOffline && gone.current && channelId !== undefined) {",
    to: "if (!explicit && writtenOffline && gone.current && channelId !== undefined) {",
    suites: [FILE],
  },
  {
    name: "la vue qui se rouvre ne reprend pas ce qui attend",
    group: "reprise",
    file: VUE,
    from: "    channelId === undefined ? undefined : waitingIn(channelId),",
    to: "    undefined as ReturnType<typeof waitingIn>,",
    suites: [FILE],
  },
  // Revue de la PR 643 : la boîte rend un message à sa seule conversation.
  {
    name: "la boîte rend ce qui attend à n'importe quelle conversation",
    group: "reprise",
    file: BOITE,
    from: "  const entry = waiting.get(channelId);",
    to: "  const entry = waiting.values().next().value;",
    suites: [FILE],
  },
  {
    name: "la vue qui se rouvre ne retire pas de la boîte ce qu'elle a repris",
    group: "reprise",
    file: BOITE,
    from: "): () => void {\n  waiting.delete(channelId);\n",
    to: "): () => void {\n",
    suites: [FILE],
  },
  {
    name: "ce qui part de la boîte n'en est pas retiré avant l'envoi",
    group: "une fois",
    file: BOITE,
    from: "  waiting.delete(channelId);\n  sending.add(channelId);\n",
    to: "  sending.add(channelId);\n",
    suites: [FILE],
  },
  {
    name: "un envoi raté repart tout seul au retour suivant du réseau",
    group: "une fois",
    file: BOITE,
    from: "    if (entry.held) continue;\n",
    to: "",
    suites: [FILE],
  },
  {
    name: "un envoi raté après le départ de la personne passe pour réussi",
    group: "une fois",
    file: CONVERSATION_APP,
    from: "    if (failedAway && turnFailure.current === null) {",
    to: "    if (false) {",
    suites: [FILE],
  },
  // Revue de suivi de la PR 643 : la déconnexion vide la file, et rien de la session finie n'y revient.
  {
    name: "la déconnexion n'ouvre pas de nouvelle session de la file",
    group: "déconnexion",
    file: BOITE,
    from: "  session += 1;\n",
    to: "",
    suites: [FILE],
  },
  {
    name: "une vue ouverte avant la déconnexion redépose sa file en se fermant",
    group: "déconnexion",
    file: BOITE,
    from: "  if (from !== session || messages.length === 0) return;",
    to: "  if (messages.length === 0) return;",
    suites: [FILE],
  },
  {
    name: "un envoi de la boîte raté après la déconnexion y revient",
    group: "déconnexion",
    file: BOITE,
    from: "      if (from !== session) return;\n      sending.delete(channelId);",
    to: "      sending.delete(channelId);",
    suites: [FILE],
  },
  {
    name: "un envoi de la vue raté après la déconnexion revient à la boîte",
    group: "déconnexion",
    file: BOITE,
    from: "  if (from !== session) return;\n  giveBack(channelId, messages, send);",
    to: "  giveBack(channelId, messages, send);",
    suites: [FILE],
  },
];

/**
 * Escouade (#364) : le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous
 * les mutants, mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne, et
 * une suite qui la dépasse est arrêtée avec son groupe de processus, le mutant comptant comme tué
 * (« délai ») ; le fichier muté est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle
 * des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
