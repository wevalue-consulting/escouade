// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du rechiffrement de la version 1 (#390) : les gardes du script qui réécrit en version 2,
 * liée à sa place, chaque valeur encore en version 1.
 *
 * Seule la version 1 est lue et réécrite ; chaque valeur l'est à la place où le serveur la lit
 * (l'id du coffre, le fournisseur et la colonne, la clé unique du mot de passe, la personne du
 * Recorder) ; une écriture ne touche la ligne que si la colonne garde encore la valeur lue ; une
 * valeur illisible, ou une écriture refusée, est signalée et le passage continue ; une configuration
 * SSO que le serveur ne lirait pas reste telle quelle ; les lignes révoquées du coffre sont
 * rechiffrées ; chaque paquet de lignes reprend après le dernier ; l'essai n'écrit rien ; rien ne cite
 * le message du pilote ; le script refuse une clé qui n'a pas la forme de celle du serveur, une option
 * inconnue, et sort en erreur quand une valeur reste. La requête de comptage du guide du RSSI compte
 * les lignes révoquées du coffre et les codes de connexion du Recorder.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-rechiffrement-v1.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-rechiffrement-v1.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. La suite
 * d'intégration demande `TEST_DATABASE_URL` ; sans elle, ses mutants sont annoncés non mesurés, et le
 * banc sort en erreur.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const PUR = "server/tests/rechiffrement-v1.test.ts";
const BASE = "server/tests/rechiffrement-v1.integration.test.ts";
const NEEDS_DATABASE = new Set([BASE]);

// Les fichiers mutés.
const PASSAGE = "server/src/rechiffrement-v1.ts";
const SSO = "server/src/auth/encrypt-sso-config.ts";
const SCRIPT = "server/scripts/rechiffrer-v1.ts";
const GUIDE = "docs/guide/rssi.md";

const MUTANTS: Mutant[] = [
  // Seule la version 1.
  {
    name: "une valeur de version 2 est relue et réécrite",
    group: "version 1 seule",
    file: PASSAGE,
    from: "  if (version === 2) {\n    compte.version2 += 1;\n    return;\n  }\n  if (version !== 1) {\n",
    to: "  if (version !== 1 && version !== 2) {\n",
    suites: [BASE],
  },
  {
    name: "une configuration SSO qui n'est pas de version 1 est lue et réécrite",
    group: "version 1 seule",
    file: SSO,
    from: '  if (!version1) return { kind: "not-version-1" };\n',
    to: "",
    suites: [PUR],
  },
  // À la place où le serveur la lit.
  {
    name: "une valeur du coffre est liée à autre chose que l'id de sa ligne",
    group: "sa place",
    file: PASSAGE,
    from: "rechiffrerEnveloppe(cle, valeur, credentialPlace(ligne.id)),",
    to: "rechiffrerEnveloppe(cle, valeur, credentialPlace(ligne.valeur)),",
    suites: [BASE],
  },
  {
    name: "une configuration SSO est liée à l'id de la ligne plutôt qu'au fournisseur",
    group: "sa place",
    file: PASSAGE,
    from: "rechiffrerConfiguration(cle, valeur, field, ligne.providerId),",
    to: "rechiffrerConfiguration(cle, valeur, field, ligne.id),",
    suites: [BASE],
  },
  {
    name: "un mot de passe est lié au site et à l'identifiant intervertis",
    group: "sa place",
    file: PASSAGE,
    from: "                  ligne.origin,\n                  ligne.username,\n",
    to: "                  ligne.username,\n                  ligne.origin,\n",
    suites: [BASE],
  },
  {
    name: "la session d'un code du Recorder est liée au code plutôt qu'à la personne",
    group: "sa place",
    file: PASSAGE,
    from: "                organizationSessionPlace(ligne.userId),\n              ),\n            ecrire: async (ancienne, nouvelle) =>\n              (\n                await database\n                  .update(recorderConnectCodes)",
    to: "                organizationSessionPlace(ligne.codeHash),\n              ),\n            ecrire: async (ancienne, nouvelle) =>\n              (\n                await database\n                  .update(recorderConnectCodes)",
    suites: [BASE],
  },
  {
    name: "la session d'une connexion du Recorder est liée à la connexion plutôt qu'à la personne",
    group: "sa place",
    file: PASSAGE,
    from: "                organizationSessionPlace(ligne.userId),\n              ),\n            ecrire: async (ancienne, nouvelle) =>\n              (\n                await database\n                  .update(recorderConnections)",
    to: "                organizationSessionPlace(ligne.id),\n              ),\n            ecrire: async (ancienne, nouvelle) =>\n              (\n                await database\n                  .update(recorderConnections)",
    suites: [BASE],
  },
  // Une écriture seulement si la colonne garde la valeur lue.
  {
    name: "le coffre écrit par-dessus une valeur changée entre-temps",
    group: "valeur inchangée",
    file: PASSAGE,
    from: "                      eq(credentials.encryptedValue, ancienne),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "une configuration SSO s'écrit par-dessus une valeur changée entre-temps",
    group: "valeur inchangée",
    file: PASSAGE,
    from: "                    eq(COLONNES_SSO[field].colonne, ancienne),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "un mot de passe s'écrit par-dessus une valeur changée entre-temps",
    group: "valeur inchangée",
    file: PASSAGE,
    from: "                      eq(savedLogins.encryptedPassword, ancienne),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "la session d'un code s'écrit par-dessus une valeur changée entre-temps",
    group: "valeur inchangée",
    file: PASSAGE,
    from: "                      eq(recorderConnectCodes.organizationSession, ancienne),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "la session d'une connexion s'écrit par-dessus une valeur changée entre-temps",
    group: "valeur inchangée",
    file: PASSAGE,
    from: "                      eq(recorderConnections.organizationSession, ancienne),\n",
    to: "",
    suites: [BASE],
  },
  // Ce qui ne se lit pas, ou ne s'écrit pas.
  {
    name: "une valeur qui ne se déchiffre pas arrête le passage",
    group: "illisibles",
    file: PASSAGE,
    from: '  } catch {\n    return { raison: "decrypt-failed" };\n  }\n',
    to: "  } catch (error) {\n    throw error;\n  }\n",
    suites: [BASE],
  },
  {
    name: "une configuration SSO que le serveur ne lirait pas est liée à ce fournisseur pour de bon",
    group: "illisibles",
    file: SSO,
    from: '  if (!("clear" in read))\n    return { kind: "unreadable", reason: read.unreadable };\n',
    to: '  if (!("clear" in read))\n    return {\n      kind: "resealed",\n      value: await encryptSecret(\n        key,\n        await decryptSecret(key, value, ssoConfigPlace(field, providerId)),\n        ssoConfigPlace(field, providerId),\n      ),\n    };\n',
    suites: [PUR, BASE],
  },
  {
    name: "une écriture refusée par la base arrête le passage",
    group: "illisibles",
    file: PASSAGE,
    from: "  } catch (error) {\n    compte.echecs += 1;\n",
    to: "  } catch (error) {\n    throw error;\n    compte.echecs += 1;\n",
    suites: [BASE],
  },
  {
    name: "une écriture refusée est signalée par le message du pilote, instruction et valeurs comprises",
    group: "illisibles",
    file: PASSAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "      raison: `write-failed ${codeDeLaBase(error)}`,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "      raison: `write-failed ${String(error)}`,\n",
    suites: [BASE],
  },
  {
    name: "ce qui n'a pas la forme d'un code est cité comme un code",
    group: "illisibles",
    file: PASSAGE,
    from: 'if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) {',
    to: 'if (typeof code === "string") {',
    suites: [PUR],
  },
  {
    name: "les valeurs laissées ne sont plus nommées dans le bilan",
    group: "illisibles",
    file: PASSAGE,
    from: "  for (const signalement of bilan.signalements) {\n",
    to: "  for (const signalement of bilan.signalements.slice(0, 0)) {\n",
    suites: [PUR, BASE],
  },
  // Les lignes révoquées, les paquets, l'essai.
  {
    name: "les lignes révoquées du coffre ne sont plus rechiffrées",
    group: "lignes et paquets",
    file: PASSAGE,
    from: "            valeur: ligne.valeur,\n            rechiffrer: (cle, valeur) =>\n              rechiffrerEnveloppe(cle, valeur, credentialPlace(ligne.id)),\n",
    to: "            valeur: ligne.revoquee ? null : ligne.valeur,\n            rechiffrer: (cle, valeur) =>\n              rechiffrerEnveloppe(cle, valeur, credentialPlace(ligne.id)),\n",
    suites: [BASE],
  },
  {
    name: "seul le premier paquet de chaque table est lu",
    group: "lignes et paquets",
    file: PASSAGE,
    from: "      if (paquet.length < taille || !derniere) break;\n",
    to: "      break;\n",
    suites: [BASE],
  },
  {
    name: "un paquet reprend avant la fin du précédent",
    group: "lignes et paquets",
    file: PASSAGE,
    from: "      apres = derniere.cle;\n",
    to: "      apres = paquet[0]?.cle ?? null;\n",
    suites: [BASE],
  },
  {
    name: "l'essai écrit",
    group: "lignes et paquets",
    file: PASSAGE,
    from: "  if (bilan.essai) {\n    compte.reecrites += 1;\n    return;\n  }\n",
    to: "",
    suites: [BASE],
  },
  // La requête de comptage du guide.
  {
    name: "la requête du guide ne compte plus les lignes révoquées du coffre",
    group: "guide",
    file: GUIDE,
    from: "      from credentials\n",
    to: "      from credentials where revoked_at is null\n",
    suites: [BASE],
  },
  {
    name: "la requête du guide ne compte plus les codes de connexion du Recorder",
    group: "guide",
    file: GUIDE,
    from: "    union all select 'recorder_connect_codes.organization_session', organization_session\n      from recorder_connect_codes\n",
    to: "",
    suites: [BASE],
  },
  // Le script.
  {
    name: "une clé mal écrite en base64 passe pour celle du serveur",
    group: "script",
    file: PASSAGE,
    from: 'return decodee.byteLength === 32 && decodee.toString("base64") === cle',
    to: "return decodee.byteLength === 32",
    suites: [PUR],
  },
  {
    name: "le script part avec une clé qui n'a pas la forme de celle du serveur",
    group: "script",
    file: SCRIPT,
    from: "  if (refus) {\n",
    to: "  if (false) {\n",
    suites: [BASE],
  },
  {
    name: "le script accepte une option inconnue",
    group: "script",
    file: SCRIPT,
    from: 'if (options.some((option) => option !== "--essai")) {',
    to: "if (false) {",
    suites: [BASE],
  },
  {
    name: "le script sort avec 0 quand une valeur reste en version 1",
    group: "script",
    file: SCRIPT,
    from: "    sortie = bilanEnErreur(bilan) ? 1 : 0;\n",
    to: "    sortie = 0;\n",
    suites: [BASE],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous les mutants,
 * mesurés ou non, sont vérifiés avant la première suite. `BANC_A_SEC=1` ne fait que ce contrôle
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
