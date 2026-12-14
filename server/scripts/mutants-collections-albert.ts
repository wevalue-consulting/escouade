// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des suites de la PR 338 sur les collections Albert (#340) :
 * - quand plusieurs documents cités ne se lisent pas, l'erreur rendue suit une règle fixe, jamais
 *   l'ordre des réponses d'Albert : la première lecture passagère dans l'ordre des passages s'il y en
 *   a une (le modèle peut relancer), le premier refus dans cet ordre sinon (définitif) ;
 * - quand une partie seulement des documents se lit, le résultat le dit au modèle en une ligne fixe,
 *   qui ne nomme rien, seulement dans ce cas, et qui reste quand le résultat est raccourci.
 *
 *   bun server/scripts/mutants-collections-albert.ts       # depuis la racine
 *   bun server/scripts/mutants-collections-albert.ts 2 5   # seulement ces numéros
 *
 * Chaque mutant modifie un passage du transport, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. La suite
 * tourne contre un faux Albert sur la machine : aucune base n'est nécessaire.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// La suite.
const COLLECTIONS = "server/tests/albert-collections.test.ts";

// Le fichier muté.
const TRANSPORT = "server/src/plugins/albert-collections.ts";

const MUTANTS: Mutant[] = [
  {
    name: "l'erreur rendue est la première arrivée, comme avant (PR 338)",
    group: "erreur rendue",
    file: TRANSPORT,
    from: "  const failedRead =\n    failedReads.find((failed) => !definitiveStatus(failed.status)) ??\n    failedReads[0];\n",
    to: "  const failedRead = [...unread.values()][0];\n",
    suites: [COLLECTIONS],
  },
  {
    name: "les lectures échouées sont lues dans l'ordre des réponses, pas des passages",
    group: "erreur rendue",
    file: TRANSPORT,
    from: "  const failedReads = documentIds.flatMap((documentId) => {\n    const failed = unread.get(documentId);\n    return failed ? [failed] : [];\n  });\n",
    to: "  const failedReads = [...unread.values()];\n",
    suites: [COLLECTIONS],
  },
  {
    name: "un refus l'emporte sur une lecture passagère",
    group: "erreur rendue",
    file: TRANSPORT,
    from: "    failedReads.find((failed) => !definitiveStatus(failed.status)) ??\n",
    to: "",
    suites: [COLLECTIONS],
  },
  {
    name: "les passages écartés ne sont pas signalés au modèle",
    group: "passages écartés",
    file: TRANSPORT,
    from: "    ...(failedRead ? { omitted: LEFT_OUT_NOTE } : {}),\n",
    to: "",
    suites: [COLLECTIONS],
  },
  {
    name: "la ligne des passages écartés nomme les documents",
    group: "passages écartés",
    file: TRANSPORT,
    from: "    ...(failedRead ? { omitted: LEFT_OUT_NOTE } : {}),\n",
    to: '    ...(failedRead\n      ? { omitted: [LEFT_OUT_NOTE, ...unread.keys()].join(" ") }\n      : {}),\n',
    suites: [COLLECTIONS],
  },
  {
    name: "la ligne des passages écartés est posée même quand tout s'est lu",
    group: "passages écartés",
    file: TRANSPORT,
    from: "    ...(failedRead ? { omitted: LEFT_OUT_NOTE } : {}),\n",
    to: "    omitted: LEFT_OUT_NOTE,\n",
    suites: [COLLECTIONS],
  },
  // Les trois suivants viennent de la revue de la PR 993.
  {
    name: "entre deux lectures passagères, la première arrivée l'emporte sur la première des passages",
    group: "erreur rendue",
    file: TRANSPORT,
    from: "    failedReads.find((failed) => !definitiveStatus(failed.status)) ??\n",
    to: "    [...unread.values()].find((failed) => !definitiveStatus(failed.status)) ??\n",
    suites: [COLLECTIONS],
  },
  {
    name: "un 404 devient passager",
    group: "erreur rendue",
    file: TRANSPORT,
    from: "  status === 401 || status === 403 || status === 404;\n",
    to: "  status === 401 || status === 403;\n",
    suites: [COLLECTIONS],
  },
  {
    name: "la ligne des passages écartés se perd quand le résultat est raccourci",
    group: "passages écartés",
    file: TRANSPORT,
    from: "    kept = kept.slice(0, -1);\n    rendered = JSON.stringify({ ...head, results: kept, ...tail });\n",
    to: "    kept = kept.slice(0, -1);\n    rendered = JSON.stringify({ ...head, results: kept, note: tail.note });\n",
    suites: [COLLECTIONS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
