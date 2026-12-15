// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du masque d'une valeur entre guillemets espacés (#1568, relevé par la revue de la PR 1545) :
 * « Mot de passe : « Soleil2024 » », dont le masque d'un nom ne prenait que le guillemet ouvrant,
 * masqué en entier par `masquerLaSuiteDesGuillemets` (`server/src/approvals/repere-secret.ts`), lu en
 * dernier sur le texte que les autres masques laissent tel quel, après un séparateur, sur sa ligne,
 * sauf quand le fermant ferme une citation ouverte avant le masque.
 *
 *   bun server/scripts/mutants-guillemets-1568.ts         # depuis la racine
 *   bun server/scripts/mutants-guillemets-1568.ts 2 5     # seulement ces numéros
 *
 * À part de `mutants-vigilance.ts`, qui porte les mutants des masques d'avant (#483 à #928) : deux PR
 * qui ajoutent des mutants en même temps ne se touchent pas. Le banc est commun
 * (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites échoue. Aucune suite
 * n'a besoin d'une base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const REPERE_SECRET = "server/src/approvals/repere-secret.ts";
const SECRETS_1568_SUITE = "server/tests/repere-secret-1568.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "le dernier masque ne se lit plus : « Mot de passe : « Soleil2024 » » laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: "      if (suivant === rendu) suivant = masquerLaSuiteDesGuillemets(rendu);\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le dernier masque se lit dans chaque passage : il retire un nom échappé avant que le masque de #907 prenne sa valeur, et un secret que main masquait redevient lisible",
    group: "masque",
    file: REPERE_SECRET,
    from: "    let suivant = unPassage(rendu, formesPermises);\n",
    to: "    let suivant = masquerLaSuiteDesGuillemets(\n      unPassage(rendu, formesPermises),\n    );\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le guillemet anglais espacé ne se lit plus : « password: “ hunter2 ” » laisse lisible hunter2",
    group: "masque",
    file: REPERE_SECRET,
    from: '  ["“", "”"],\n',
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une autre citation ouverte après la valeur s'y ajoute : « token=abc et « la suite » » perd « la suite »",
    group: "masque",
    file: REPERE_SECRET,
    from: "      texte.charAt(fin) !== fermant &&\n      texte.charAt(fin) !== ouvrant\n",
    to: "      texte.charAt(fin) !== fermant\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le fermant d'une citation ouverte avant le masque se lit comme celui de la valeur : « « Le mot de passe : abc pour le wifi » dit-il » perd « pour le wifi »",
    group: "masque",
    file: REPERE_SECRET,
    from: "    if (ouverts > fermantsDeLaLigne - fermantsLus - 1) continue;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une citation ouverte avant le masque l'arrête toujours : « « Le mot de passe : « Soleil2024 » », dit-il » laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: "    if (ouverts > fermantsDeLaLigne - fermantsLus - 1) continue;\n",
    to: "    if (ouverts > 0) continue;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une citation ouverte à la ligne d'avant, avec un masque, compte sur la ligne suivante : sa valeur entre guillemets reste lisible",
    group: "masque",
    file: REPERE_SECRET,
    from: "      lu = debutDeLaLigne;\n      ouverts = 0;\n",
    to: "      lu = debutDeLaLigne;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la ligne du premier masque commence au début du texte : une citation ouverte à la ligne d'avant laisse lisible la valeur",
    group: "masque",
    file: REPERE_SECRET,
    from: "      for (let i = debutDeLaLigne; i < debut; i++)\n        if (finDeLigne(texte.charAt(i))) debutDeLaLigne = i + 1;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "un fermant ne ferme plus la citation d'avant : « Rubrique « Accès » — Mot de passe : « Soleil2024 » » laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: "        fermantsLus++;\n        if (ouverts > 0) ouverts--;\n",
    to: "        fermantsLus++;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "les fermants d'avant le masque comptent pour ceux d'après : la fin d'une citation ouverte avant le masque se lit comme celle de la valeur",
    group: "masque",
    file: REPERE_SECRET,
    from: "        fermantsLus++;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "un masque qui suit un mot ouvre une valeur : la fin d'une citation après une carte ou un jeton est masquée",
    group: "masque",
    file: REPERE_SECRET,
    from: '    if (separateur !== ":" && separateur !== "=" && separateur !== ">")\n      continue;\n    if (separateur === ">" && texte.charAt(avant - 2) !== "=") continue;\n',
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une flèche se lit comme `=>` : « la clé -> … expire demain » » perd « expire demain »",
    group: "masque",
    file: REPERE_SECRET,
    from: '    if (separateur === ">" && texte.charAt(avant - 2) !== "=") continue;\n',
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "`=>` n'est plus un séparateur : « token => « Soleil2024 » » laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: 'separateur !== "=" && separateur !== ">")',
    to: 'separateur !== "=")',
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "les blancs entre le séparateur et le masque ne se sautent plus : « Mot de passe : « Soleil2024 » » laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: "    while (avant > 0 && BLANC_D_UNE_PHRASE.test(texte.charAt(avant - 1)))\n      avant--;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une valeur n'a plus de longueur maximale : la lecture de chaque masque va jusqu'à la fin de sa ligne",
    group: "masque",
    file: REPERE_SECRET,
    from: "    const limite = Math.min(finDeLaLigne, fin + LONGUEUR_D_UNE_VALEUR);\n",
    to: "    const limite = finDeLaLigne;\n",
    suites: [SECRETS_1568_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
