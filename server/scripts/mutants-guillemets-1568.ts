// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du masque d'une valeur entre guillemets espacés (#1568, relevé par la revue de la PR 1545) :
 * « Mot de passe : « Soleil2024 » », dont le masque d'un nom ne prenait que le guillemet ouvrant,
 * masqué en entier par `masquerLaSuiteDesGuillemets` (`server/src/approvals/repere-secret.ts`), lu en
 * dernier sur le texte que les autres masques laissent tel quel, après un séparateur, sur sa ligne,
 * sauf quand le fermant ferme une citation ouverte avant le masque ; le fermant part avec la valeur
 * quand rien ne le suit, reste après un blanc sinon, et le masque ne se prolonge pas d'un fermant à
 * l'autre (revue de la PR 1640), ni de ligne en ligne quand un opérateur le continue (deuxième revue).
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
    from: "        !GUILLEMETS_DES_PAIRES.includes(texte.charAt(prochainGuillemet))\n",
    to: "        !FERMANTS_ESPACES.includes(texte.charAt(prochainGuillemet))\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la lecture d'une paire passe les guillemets de l'autre : « token: « a1 » x ” b » perd le fermant gardé et « x », et le masque se prolonge d'une paire à l'autre",
    group: "masque",
    file: REPERE_SECRET,
    from: "        !GUILLEMETS_DES_PAIRES.includes(texte.charAt(prochainGuillemet))\n",
    to: "        texte.charAt(prochainGuillemet) !== fermant &&\n        texte.charAt(prochainGuillemet) !== ouvrant\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le dernier fermant ne compte que ceux de sa paire : « token: « a1 » x ” b » perd « » x ” »",
    group: "masque",
    file: REPERE_SECRET,
    from: "        if (FERMANTS_ESPACES.includes(car)) dernierFermant = i;\n",
    to: "        if (car === fermant) dernierFermant = i;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "un masque après le fermant ne le garde plus : les valeurs collées d'une ligne partent l'une après l'autre, un passage chacune",
    group: "masque",
    file: REPERE_SECRET,
    from: "      dernierMasque < fin &&\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le fermant part aussi devant un opérateur : le texte de 91 signes de la deuxième revue de la PR 1640 passe de ligne en ligne et devient « [private value] »",
    group: "masque",
    file: REPERE_SECRET,
    from: "      separeDeLaSuite(texte, fin + 1) &&\n      !valeurContinuee(fin + 1);\n",
    to: "      separeDeLaSuite(texte, fin + 1);\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le fermant part aussi devant un signe collé : « Mot de passe : « Soleil2024 »(voir la note » masque les lignes qui suivent",
    group: "masque",
    file: REPERE_SECRET,
    from: "      separeDeLaSuite(texte, fin + 1) &&\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la garde lit le fermant au lieu de ce qui le suit : elle ne voit jamais l'opérateur",
    group: "masque",
    file: REPERE_SECRET,
    from: "!valeurContinuee(fin + 1)",
    to: "!valeurContinuee(fin)",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la garde ne lit plus une affectation : « password: « abc » = » puis des lignes passe de ligne en ligne",
    group: "masque",
    file: REPERE_SECRET,
    from: "      AFFECTATION_QUI_SUIT.test(texte) ||\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la garde ne lit plus un opérateur en fin de ligne : « password: « abc » || » puis des lignes passe de ligne en ligne",
    group: "masque",
    file: REPERE_SECRET,
    from: "      OPERATEUR_QUI_CONTINUE.test(texte) ||\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la garde ne lit plus un commentaire : « Mot de passe : « Soleil2024 » # le wifi du bureau » perd son commentaire",
    group: "masque",
    file: REPERE_SECRET,
    from: "      COMMENTAIRE_EN_FIN.test(texte) ||\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "la garde ne lit plus la ligne suivante : « password: « abc » » puis des lignes « || … » passe de ligne en ligne",
    group: "masque",
    file: REPERE_SECRET,
    from: "      ligneSuivante(position) !== -1\n",
    to: "      false\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "un fermant collé à la valeur, que d'autres suivent, est gardé : le masque d'un nom le relit avec le masque, et le masque se prolonge jusqu'au fermant suivant",
    group: "masque",
    file: REPERE_SECRET,
    from: "    if (!dernier && finDeLaValeur === fin) continue;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une valeur vide se masque : « Mot de passe : [private value] » dit-il » est refusé",
    group: "masque",
    file: REPERE_SECRET,
    from: "      finDeLaValeur--;\n    if (finDeLaValeur === debutDeLaValeur) continue;\n",
    to: "      finDeLaValeur--;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le fermant part toujours avec la valeur : « Mot de passe : « Soleil2024 » pour demain » et le reste » se masque d'un fermant à l'autre",
    group: "masque",
    file: REPERE_SECRET,
    from: "    copie = dernier ? fin + 1 : finDeLaValeur;\n",
    to: "    copie = fin + 1;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "le dernier fermant reste : « Mot de passe : « Soleil2024 » » devient « Mot de passe : [private value] » »",
    group: "masque",
    file: REPERE_SECRET,
    from: "    copie = dernier ? fin + 1 : finDeLaValeur;\n",
    to: "    copie = finDeLaValeur;\n",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "l'espace fine sécable n'est plus un blanc : « Mot de passe : « Soleil2024 » » écrit avec elle laisse lisible Soleil2024",
    group: "masque",
    file: REPERE_SECRET,
    from: "const BLANC_SUR_LA_LIGNE = /[^\\S\\n\\r\\u2028\\u2029]/;\n",
    to: "const BLANC_SUR_LA_LIGNE = new RegExp(BLANCS);\n",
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
    from: "    while (avant > 0 && BLANC_SUR_LA_LIGNE.test(texte.charAt(avant - 1)))\n      avant--;\n",
    to: "",
    suites: [SECRETS_1568_SUITE],
  },
  {
    name: "une valeur n'a plus de longueur maximale : elle va jusqu'au premier guillemet de sa ligne, si loin soit-il",
    group: "masque",
    file: REPERE_SECRET,
    from: "    const fin = Math.min(\n      prochainGuillemet,\n      debutDeLaValeur + LONGUEUR_D_UNE_VALEUR,\n    );\n",
    to: "    const fin = prochainGuillemet;\n",
    suites: [SECRETS_1568_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
