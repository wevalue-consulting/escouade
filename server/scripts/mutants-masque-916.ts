// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la marge de temps et de la mémoire du masque des secrets (#916) :
 * `server/src/approvals/repere-secret.ts` et le refus d'une carte (`hidesSecret`, `types.ts`).
 *
 *   bun server/scripts/mutants-masque-916.ts         # depuis la racine
 *   bun server/scripts/mutants-masque-916.ts 2 5     # seulement ces numéros
 *
 * À part de `mutants-vigilance.ts`, comme `mutants-guillemets-1568.ts` : deux PR qui ajoutent des
 * mutants en même temps ne se touchent pas. Aucune suite n'a besoin d'une base. Un mutant de temps se
 * mesure sur une machine au repos.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const REPERE_SECRET = "server/src/approvals/repere-secret.ts";
const TYPES = "server/src/approvals/types.ts";
const SECRETS_916_SUITE = "server/tests/repere-secret-916.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "les mots lus par le masque des options restent en mémoire d'un texte à l'autre, secret compris",
    group: "mémoire",
    file: REPERE_SECRET,
    from: "function commandesLues(): (apresLaSubstitution: string) => CommandeDuMot {\n  const lues = new Map<string, CommandeDuMot>();\n",
    to: "const lues = new Map<string, CommandeDuMot>();\nfunction commandesLues(): (apresLaSubstitution: string) => CommandeDuMot {\n",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "les noms jugés restent en mémoire d'un texte à l'autre",
    group: "mémoire",
    file: REPERE_SECRET,
    from: "function nomsJuges(): (nom: string, dansUneRequete: boolean) => boolean {\n  const horsRequete = new Map<string, boolean>();\n",
    to: "const horsRequete = new Map<string, boolean>();\nfunction nomsJuges(): (nom: string, dansUneRequete: boolean) => boolean {\n",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "le texte rendu se recopie à chaque valeur masquée : pw:=; répété dépasse 150 ms",
    group: "temps",
    file: REPERE_SECRET,
    from: "    morceaux.push(texte.slice(copie, debutDeLaValeur), MASQUE);",
    to: '    morceaux.splice(\n      0,\n      morceaux.length,\n      [...morceaux, texte.slice(copie, debutDeLaValeur), MASQUE].join(""),\n    );',
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "le refus refait tous les passages du masque",
    group: "temps",
    file: TYPES,
    from: '    return leMasqueChange(args) ? "[private value]" : args;',
    to: "    return maskSecretsInText(args);",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "le refus ne lit plus que le masque d'un nom : une carte bancaire, un en-tête passent",
    group: "refus",
    file: REPERE_SECRET,
    from: "      masquerApresUnNom(texte, true, false, true) !== texte) ||\n    stable(texte, true, 1) !== texte\n",
    to: "      masquerApresUnNom(texte, true, false, true) !== texte)\n",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "le refus se fie au masque d'un nom même quand le texte est déjà masqué : --password:[private [private value]] est refusé",
    group: "refus",
    file: REPERE_SECRET,
    from: "    (!texte.includes(MASQUE) &&\n      masquerApresUnNom(texte, true, false, true) !== texte) ||\n",
    to: "    masquerApresUnNom(texte, true, false, true) !== texte ||\n",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "un nom jugé dans la requête d'une adresse l'est pour tout le texte : pageToken=… hors d'une adresse passe",
    group: "masque",
    file: REPERE_SECRET,
    from: "    const juges = dansUneRequete ? enRequete : horsRequete;",
    to: "    const juges = horsRequete;",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "une valeur déjà masquée se passe aussi dans une chaîne ouverte : la suite de la chaîne reste lisible",
    group: "masque",
    file: REPERE_SECRET,
    from: '    if (MASQUE_FINI.test(texte) && guillemetsDuTexte(debutDeLaValeur) === "")\n',
    to: "    if (MASQUE_FINI.test(texte))\n",
    suites: [SECRETS_916_SUITE],
  },
  {
    name: "une valeur déjà masquée se passe quoi qui la suive : son repli reste lisible",
    group: "masque",
    file: REPERE_SECRET,
    from: "const MASQUE_FINI = /\\[private value\\][ \\t]*;/y;",
    to: "const MASQUE_FINI = /\\[private value\\][ \\t]*/y;",
    suites: [SECRETS_916_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
