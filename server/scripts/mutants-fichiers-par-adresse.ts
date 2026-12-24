// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #1008 : un fichier désigné par une adresse, dans le message d'une personne, n'est ni
 * téléchargé par le serveur ni confié au fournisseur du modèle.
 *
 * - le premier verrou (`server/src/channels/attachment-parts.ts`) : chaque forme qui désigne un
 *   fichier par une adresse (`designeUneAdresse`) devient une note dans `resolveAttachmentParts`, et
 *   ce qui n'en désigne pas ne bouge pas ;
 * - le deuxième (`aucunTelechargement`, posé dans `builtInAgentConfiguration` de
 *   `server/src/copilot.ts`) : le téléchargeur des collègues IA intégrés refuse toute adresse, même
 *   celle que le fournisseur prendrait, et laisse passer un pas sans adresse.
 *
 *   bun server/scripts/mutants-fichiers-par-adresse.ts         # depuis la racine
 *   bun server/scripts/mutants-fichiers-par-adresse.ts 1 4     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-fichiers-par-adresse.ts   # avec le serveur complet
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ses suites échoue. Sans
 * `TEST_DATABASE_URL`, ceux qui n'ont que la suite du serveur complet sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const UNITE = "server/tests/fichiers-par-adresse.test.ts";
const SERVEUR = "server/tests/egress-fichiers-par-adresse.integration.test.ts";

// Les fichiers mutés.
const PARTIES = "server/src/channels/attachment-parts.ts";
const COPILOT = "server/src/copilot.ts";

const MUTANTS: Mutant[] = [
  // --- Le premier verrou.
  {
    name: "premier verrou : une partie par adresse n'est plus remplacée",
    group: "premier verrou",
    file: PARTIES,
    from: "    if (parAdresse[index]) {\n",
    to: "    if (false) {\n",
    suites: [UNITE, SERVEUR],
  },
  {
    name: "premier verrou : un message sans pièce jointe repart tel quel, adresses comprises",
    group: "premier verrou",
    file: PARTIES,
    from: "  if (ids.every((id) => id === null) && !parAdresse.includes(true))\n",
    to: "  if (ids.every((id) => id === null))\n",
    suites: [UNITE, SERVEUR],
  },
  // --- Une forme oubliée.
  {
    name: "forme : une source url n'est plus vue",
    group: "forme",
    file: PARTIES,
    from: '    if (type === "url") return true;\n',
    to: '    if (type === "url") return false;\n',
    suites: [UNITE],
  },
  {
    name: "forme : une source data qui porte une adresse n'est plus vue",
    group: "forme",
    file: PARTIES,
    from: '    return type === "data" && typeof value === "string" && URL.canParse(value);\n',
    to: "    return false;\n",
    suites: [UNITE],
  },
  {
    name: "forme : le champ url d'une partie binary n'est plus vu",
    group: "forme",
    file: PARTIES,
    from: '    typeof part.url === "string" ||\n',
    to: "",
    suites: [UNITE],
  },
  {
    name: "forme : le data d'une partie binary qui porte une adresse n'est plus vu",
    group: "forme",
    file: PARTIES,
    from: '    (typeof part.data === "string" && URL.canParse(part.data))\n',
    to: "    false\n",
    suites: [UNITE],
  },
  // Escouade (#1018) : `ftp:`, `file:` et une adresse entourée d'espaces se lisent aussi comme des adresses.
  {
    name: "forme : seule une source data qui commence par http est vue",
    group: "forme",
    file: PARTIES,
    from: '    return type === "data" && typeof value === "string" && URL.canParse(value);\n',
    to: '    return type === "data" && typeof value === "string" && /^https?:\\/\\//i.test(value);\n',
    suites: [UNITE],
  },
  {
    name: "forme : seul le data d'une partie binary qui commence par http est vu",
    group: "forme",
    file: PARTIES,
    from: '    (typeof part.data === "string" && URL.canParse(part.data))\n',
    to: '    (typeof part.data === "string" && /^https?:\\/\\//i.test(part.data))\n',
    suites: [UNITE],
  },
  // --- Trop retiré.
  {
    name: "trop : une source data en base64 devient une note",
    group: "trop",
    file: PARTIES,
    from: '    return type === "data" && typeof value === "string" && URL.canParse(value);\n',
    to: '    return type === "data" && typeof value === "string";\n',
    suites: [UNITE],
  },
  {
    name: "trop : une partie de texte qui porte un champ url devient une note",
    group: "trop",
    file: PARTIES,
    from: '  if (part.type !== "binary") return false;\n',
    to: "",
    suites: [UNITE],
  },
  // --- Le deuxième verrou.
  {
    name: "deuxième verrou : il n'est plus posé, le téléchargeur par défaut du runtime revient",
    group: "deuxième verrou",
    file: COPILOT,
    from: "    urlDownload: aucunTelechargement,\n",
    to: "",
    suites: [UNITE],
  },
  {
    name: "deuxième verrou : il n'est posé que hors d'un modèle de plan",
    group: "deuxième verrou",
    file: COPILOT,
    from: "    urlDownload: aucunTelechargement,\n",
    to: "    ...(planModel ? {} : { urlDownload: aucunTelechargement }),\n",
    suites: [UNITE],
  },
  {
    name: "deuxième verrou : \"disabled\" du runtime, qui confie au fournisseur l'adresse qu'il prend",
    group: "deuxième verrou",
    file: COPILOT,
    from: "    urlDownload: aucunTelechargement,\n",
    to: '    urlDownload: "disabled",\n',
    suites: [UNITE],
  },
  {
    name: "deuxième verrou : il ne refuse plus rien",
    group: "deuxième verrou",
    file: PARTIES,
    from: "  if (demandes.length > 0) throw new Error(TELECHARGEMENT_REFUSE);\n",
    to: "",
    suites: [UNITE],
  },
  {
    name: "deuxième verrou : une adresse que le fournisseur prend lui est confiée",
    group: "deuxième verrou",
    file: PARTIES,
    from: "  if (demandes.length > 0) throw new Error(TELECHARGEMENT_REFUSE);\n  return [];\n",
    to: "  if (demandes.some((demande) => !demande.isUrlSupportedByModel))\n    throw new Error(TELECHARGEMENT_REFUSE);\n  return demandes.map(() => null);\n",
    suites: [UNITE],
  },
  {
    name: "deuxième verrou : un pas sans adresse échoue aussi, et chaque tour avec lui",
    group: "deuxième verrou",
    file: PARTIES,
    from: "  if (demandes.length > 0) throw new Error(TELECHARGEMENT_REFUSE);\n",
    to: "  if (demandes.length >= 0) throw new Error(TELECHARGEMENT_REFUSE);\n",
    suites: [UNITE, SERVEUR],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([SERVEUR]) });
