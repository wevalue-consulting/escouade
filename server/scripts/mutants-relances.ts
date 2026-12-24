// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des relances d'une lecture par les connecteurs intégrés (#1974) : une panne (5xx) ou une
 * connexion perdue est marquée passagère d'après l'état ou l'erreur, et relancée ; un 429 et un délai
 * dépassé ne le sont pas.
 *
 *   bun server/scripts/mutants-relances.ts        # depuis la racine
 *   bun server/scripts/mutants-relances.ts 1 3    # seulement ces numéros
 *
 * Chaque mutant modifie un texte, lance la suite qui doit le tenir, puis remet le fichier octet pour
 * octet. Aucune base n'est nécessaire. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const SUITE = "server/tests/lectures-relancees.test.ts";
const MESSAGERIE = "server/tests/messagerie-injoignable.test.ts";
const CONNECTEURS = "server/src/plugins";

const MUTANTS: Mutant[] = [
  {
    name: "un 429 est relancé aussitôt",
    group: "relances",
    file: `${CONNECTEURS}/transient.ts`,
    from: "  return status !== 429 && passingStatus(status) ? { transient: true } : {};\n",
    to: "  return passingStatus(status) ? { transient: true } : {};\n",
    suites: [SUITE],
  },
  {
    name: "un délai dépassé est relancé",
    group: "relances",
    file: `${CONNECTEURS}/transient.ts`,
    from: '  return arret?.aborted || nom === "TimeoutError" || nom === "AbortError"\n',
    to: "  return arret?.aborted\n",
    suites: [SUITE],
  },
  {
    name: "une panne de data.gouv.fr n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/donnees-ouvertes.ts`,
    from: "    ...siStatutPassager(lu.statut),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une connexion perdue vers data.gouv.fr n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/donnees-ouvertes.ts`,
    from: "    ...(lu.transient ? { transient: true as const } : {}),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une panne de SearXNG n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/searxng.ts`,
    from: "      siStatutPassager(response.status),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une panne de Grist n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/grist.ts`,
    from: "        ...error.passager,\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "la lecture d'un document Docs en panne n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/lasuite-docs.ts`,
    from: "        : echecDe(result);\n",
    to: "        : failure(result.message);\n",
    suites: [SUITE],
  },
  {
    name: "un agenda en panne accuse de nouveau la configuration, et n'est plus relancé",
    group: "relances",
    file: `${CONNECTEURS}/caldav-client.ts`,
    from: "    if (siStatutPassager(reponse.status).transient) panne = reponse.status;\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une lecture en panne n'est plus relancée (google-drive-rest.ts)",
    group: "relances",
    file: `${CONNECTEURS}/google-drive-rest.ts`,
    from: "  ...(result.transient ? { transient: true as const } : {}),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une lecture en panne n'est plus relancée (microsoft-graph.ts)",
    group: "relances",
    file: `${CONNECTEURS}/microsoft-graph.ts`,
    from: "  ...(result.transient ? { transient: true as const } : {}),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une lecture en panne n'est plus relancée (lasuite-drive.ts)",
    group: "relances",
    file: `${CONNECTEURS}/lasuite-drive.ts`,
    from: "  ...(result.transient ? { transient: true as const } : {}),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "un 429 de Google Drive est relancé, parce que Google écrit « Rate Limit Exceeded »",
    group: "relances",
    file: `${CONNECTEURS}/google-drive-rest.ts`,
    from: "      ...(response.status === 429 ? { definitive: true as const } : {}),\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "la messagerie relance un serveur qui ne salue pas à temps",
    group: "relances",
    file: `${CONNECTEURS}/messagerie.ts`,
    from: '      ...(CONNEXIONS_PERDUES.has(systeme ?? "") || fermeeALOuverture(error)\n',
    to: "      ...(true\n",
    suites: [MESSAGERIE],
  },
  {
    name: "une réponse de Grist coupée en route n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/grist.ts`,
    from: '      parsed.reason === "cut" && !options.write ? { transient: true } : {},\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "un serveur de messagerie qui raccroche n'est plus relancé",
    group: "relances",
    file: `${CONNECTEURS}/messagerie.ts`,
    from: '      ...(CONNEXIONS_PERDUES.has(systeme ?? "") || fermeeALOuverture(error)\n',
    to: '      ...(CONNEXIONS_PERDUES.has(systeme ?? "")\n',
    suites: [MESSAGERIE],
  },
  {
    name: "un serveur de messagerie qui dit pourquoi il raccroche est relancé",
    group: "relances",
    file: `${CONNECTEURS}/messagerie.ts`,
    from: "    !reason &&\n",
    to: "",
    suites: [MESSAGERIE],
  },
  {
    name: "un téléchargement coupé de Fichiers reste un refus définitif (PDF et documents)",
    group: "relances",
    file: `${CONNECTEURS}/transient.ts`,
    from: "    ? { ...refus, definitive: false, transient: true }\n",
    to: "    ? refus\n",
    suites: [SUITE],
  },
  {
    name: "un fichier texte de Fichiers coupé en route n'est plus relancé",
    group: "relances",
    file: `${CONNECTEURS}/lasuite-drive.ts`,
    from: '        ...failure("The connection to Drive was lost while reading the file."),\n        ...siConnexionPerdue(error, connection.signal),\n',
    to: '        ...failure("The connection to Drive was lost while reading the file."),\n',
    suites: [SUITE],
  },
  {
    name: "la réponse coupée d'une API ouverte n'est plus relancée",
    group: "relances",
    file: `${CONNECTEURS}/donnees-ouvertes-api.ts`,
    from: "jusqu'au bout.`,\n      ...siConnexionPerdue(error, arret),\n",
    to: "jusqu'au bout.`,\n",
    suites: ["server/tests/donnees-ouvertes-api.test.ts"],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
