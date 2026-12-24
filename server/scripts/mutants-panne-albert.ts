// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la panne du catalogue Albert dite aux membres (#692, suite de la revue de #689) : une
 * personne qui n'administre pas reçoit, à la place du diagnostic de la dernière lecture des
 * collections, un code du catalogue des messages et sa phrase de repli, sur une instance à services
 * comme sans ; l'administrateur garde le diagnostic tel quel ; le choix des outils d'une compétence
 * dit la panne, dans la langue de l'interface, et jamais le diagnostic brut.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-panne-albert.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-panne-albert.ts 1 4   # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Sans
 * `TEST_DATABASE_URL`, ceux qui n'ont que la suite d'intégration sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const CATALOGUE_PAR_SERVICE =
  "server/tests/source-service-scopes.integration.test.ts";
const ECRAN = "app/tests/skill-tools-unreadable.test.tsx";
const COPILOTE = "app/tests/skill-proposal.test.ts";

// Les fichiers mutés.
const SERVEURS = "server/src/plugins/plugin-store/servers.ts";
const AVIS = "app/src/lib/plugins/tools-error.ts";
const CHOIX = "app/src/components/skills/skill-tools.tsx";
const PROPOSITION = "app/src/lib/skills/proposal.ts";

const MUTANTS: Mutant[] = [
  {
    name: "serveur : le membre reçoit le diagnostic brut",
    group: "serveur",
    file: SERVEURS,
    from: "      if (albert?.lastError) {\n",
    to: "      if (albert?.lastError && false) {\n",
    suites: [CATALOGUE_PAR_SERVICE],
  },
  {
    name: "serveur : la panne est tue, comme avant (#689)",
    group: "serveur",
    file: SERVEURS,
    from: "        albert.lastError = indisponible.error;\n        albert.lastErrorCode = indisponible.code;\n",
    to: "        albert.lastError = null;\n",
    suites: [CATALOGUE_PAR_SERVICE],
  },
  {
    name: "serveur : sans services déclarés, le membre reçoit le diagnostic brut",
    group: "serveur",
    file: SERVEURS,
    from: "      if (actorId === undefined) return servers;\n",
    to: "      if (actorId === undefined || !options.declaredSourceServices?.length)\n        return servers;\n",
    suites: [CATALOGUE_PAR_SERVICE],
  },
  {
    name: "serveur : l'administrateur perd le diagnostic",
    group: "serveur",
    file: SERVEURS,
    from: '      if (actorId === undefined) return servers;\n      const albert = servers.find((server) => server.id === "albert");\n',
    to: '      const albert = servers.find((server) => server.id === "albert");\n      if (actorId === undefined) {\n        if (albert?.lastError) albert.lastErrorCode = "albert.inventory_unavailable";\n        return servers;\n      }\n',
    suites: [CATALOGUE_PAR_SERVICE],
  },
  {
    name: "écran : le diagnostic d'un administrateur est montré dans le choix des outils",
    group: "écran",
    file: AVIS,
    from: "  if (!server.lastErrorCode) return null;\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "écran : le texte du code n'est pas lu dans la langue de l'interface",
    group: "écran",
    file: AVIS,
    from: "    personMessage({ code: server.lastErrorCode, params: {} }) ??\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "écran : une application sans outils dont la lecture a échoué disparaît du choix",
    group: "écran",
    file: CHOIX,
    from: "      unreadableToolsNotice(server) ??\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "écran : la ligne de la panne s'ouvre comme une application qui propose des outils",
    group: "écran",
    file: CHOIX,
    from: "          if (group.unreadable !== undefined && group.tools.length === 0) {\n",
    to: "          if (group.unreadable === 'jamais') {\n",
    suites: [ECRAN],
  },
  {
    name: "écran : pendant une panne, un outil déjà déclaré passe sous « Non disponible ici » (#939)",
    group: "écran",
    file: CHOIX,
    from: "  const elsewhere = notOffered.filter((ref) => !unread.has(ref));\n",
    to: "  const elsewhere = notOffered.filter((ref) => !unread.has(ref) || true);\n",
    suites: [ECRAN],
  },
  {
    name: "copilote : une liste illisible passe pour une liste vide (#939)",
    group: "copilote",
    file: PROPOSITION,
    from: "    .filter(toolsUnread)\n",
    to: "    .filter(() => false)\n",
    suites: [COPILOTE],
  },
  {
    name: "écran : la page d'une application montre la phrase de repli anglaise au lieu du code",
    group: "écran",
    file: AVIS,
    from: "  if (lastErrorCode) return unreadableToolsNotice({ lastError, lastErrorCode });\n",
    to: "",
    suites: [ECRAN],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, {
  needsDatabase: new Set([CATALOGUE_PAR_SERVICE]),
});
