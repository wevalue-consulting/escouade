// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#542) : `jugerLesSuites` sur des verdicts donnés en arguments, un par suite, sans lancer de
 * suite. Écrit les suites lues et le verdict rendu, en JSON. Lancé par `banc-mutants-illisible.test.ts`
 * au lieu d'être importé : à l'import, le banc pose ses écouteurs de signaux.
 */
import { jugerLesSuites, type Verdict } from "../../../scripts/support/mutants";

const lues: string[] = [];
const { verdict } = await jugerLesSuites(
  (process.argv.slice(2) as Verdict[]).map((donne) => async () => {
    lues.push(donne);
    return { verdict: donne };
  }),
);
console.log(JSON.stringify({ lues, verdict }));
