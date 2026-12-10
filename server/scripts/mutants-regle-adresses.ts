// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle qui tait au modèle et au registre un message qui porte une adresse
 * (`PORTE_UNE_ADRESSE`, `server/src/plugins/markdown-link.ts`), pour les suites de la PR 525
 * (#558) : des paramètres de SQL après une clé qui commence par une virgule, sans hôte, ne sont pas
 * une requête (`UPDATE t SET a=?,b=? WHERE id=?` recopié), et rien de plus ne passe avec eux ; une
 * colonne après le port d'un nom sans point n'est pas un chemin (`line:12/col:5` recopié), et seuls
 * `col:` et `column:` le sont, sans `?` après eux ; aucune de ces deux exceptions ne vaut quand
 * ailleurs dans le message quelque chose peut porter une adresse (toute barre qui ne précède pas
 * une colonne, tout `%`, la valeur `?` d'une autre clé suivie d'un mot…), et le registre coupe au
 * moins là où il coupait avant elles (revues de la PR 995) ; un caractère de contrôle (VT, FF et les autres,
 * que `cleanText` change en U+FFFD) entre un hôte et son port ou son chemin compte comme une fin de
 * ligne, et chaque fin de ligne (LF, CR, CRLF, NEL, LS, PS) devient une espace.
 *
 *   bun server/scripts/mutants-regle-adresses.ts         # depuis la racine
 *   bun server/scripts/mutants-regle-adresses.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const PORTE_TESTS = "server/tests/porte-une-adresse.test.ts";
const REGISTRE_TESTS = "server/tests/registre-echec-outil.test.ts";

// Les fichiers mutés.
const REGLE = "server/src/plugins/markdown-link.ts";
const PDF_TEXT = "server/src/documents/pdf-text.ts";

const MUTANTS: Mutant[] = [
  {
    name: "SQL : des paramètres de SQL redeviennent une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "SQL",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?=${CLE_ET_VALEUR})(?!${PARAMETRE_SQL})(?<=",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?=${CLE_ET_VALEUR})(?<=",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : la virgule n'est plus exigée devant la clé, et `?sig=?`, une fin de ligne, puis un jeton, est recopié",
    group: "SQL",
    file: REGLE,
    from: "const PARAMETRE_SQL = String.raw`\\?,[^",
    to: "const PARAMETRE_SQL = String.raw`\\?[^",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : un `?` suivi d'une virgule passe pour un `?` seul, et la valeur qui suit la virgule est recopiée",
    group: "SQL",
    file: REGLE,
    from: "const QUESTION_FINALE = String.raw`\\?[.,;:)\\]}'\"]*(?:\\s|$)`;",
    to: "const QUESTION_FINALE = String.raw`\\?[.,;:)\\]}'\"]*(?:[\\s,]|$)`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : U+FFFD compte comme un blanc après le `?` (revue de la PR 995, R4), et la valeur qui suit un VT est recopiée",
    group: "SQL",
    file: REGLE,
    from: "const QUESTION_FINALE = String.raw`\\?[.,;:)\\]}'\"]*(?:\\s|$)`;",
    to: "const QUESTION_FINALE = String.raw`\\?[.,;:)\\]}'\"]*(?:[\\s\\uFFFD]|$)`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : le paramètre vaut aussi après un hôte, et `hote.fr?,code=?` est recopié",
    group: "SQL",
    file: REGLE,
    from: "const CLE_ET_VALEUR = String.raw`[?#][^\\s=<>!]{1,64}=(?!=)`;",
    to: "const CLE_ET_VALEUR = String.raw`[?#][^\\s=<>!]{1,64}=(?!=)(?!\\?(?:\\s|$))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : `col:` n'est plus lu, et `line:12/col:5` est tu",
    group: "colonne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const FRACTION = `(?:${COLONNE}|${NOMBRE_FINAL})`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const FRACTION = `(?:${NOMBRE_FINAL})`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : n'importe quel mot avant les chiffres, et `minio:9000/jeton:5` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const COLONNE = String.raw`col(?:umn)?:",
    to: "const COLONNE = String.raw`[a-z]+:",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : la colonne n'a plus à finir le mot, et `minio:9000/col:5jeton` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const COLONNE = String.raw`col(?:umn)?:\\d+[.,;:!)\\]}'\"]*(?:\\s|$)`;",
    to: "const COLONNE = String.raw`col(?:umn)?:\\d+`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : le deux-points de `col:` devient facultatif (revue de la PR 995, R3), et `minio:9000/col123` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const COLONNE = String.raw`col(?:umn)?:",
    to: "const COLONNE = String.raw`col(?:umn)?:?",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : un `?` peut suivre la colonne (seconde revue de la PR 995), et `minio:9000/col:5?` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const COLONNE = String.raw`col(?:umn)?:\\d+[.,;:!)",
    to: "const COLONNE = String.raw`col(?:umn)?:\\d+[.,;:!?)",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la dernière forme est retirée, et `minio:9000/col:5`, une fin de ligne, puis `?=jeton`, est recopié",
    group: "autre morceau",
    file: REGLE,
    from: '    EXCEPTION_ET_OUVERTURE,\n  ].join("|")',
    to: '  ].join("|")',
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la colonne n'est plus une exception cherchée, et elle passe avec un `?=jeton`",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}|${PARAMETRE_SQL})`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${PARAMETRE_SQL})`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : les paramètres de SQL ne sont plus une exception cherchée, et ils passent avec un `?=jeton`",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}|${PARAMETRE_SQL})`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE})`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `#` n'ouvre plus rien, et une ancre sans clé passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@&",
    to: "const OUVRE = String.raw`(?:[@&",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `@` n'ouvre plus rien, et `nom:secret@hote.fr` passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@&",
    to: "const OUVRE = String.raw`(?:[#&",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `&` n'ouvre plus rien, et `&jeton` à la ligne passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@&",
    to: "const OUVRE = String.raw`(?:[#@",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `%` n'ouvre plus rien, et `hote.fr%2Fdepot%3Fsig%3Djeton` à la ligne passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@&%",
    to: "const OUVRE = String.raw`(?:[#@&",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : une barre inverse n'ouvre plus rien, et `hote.fr\\jeton` passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:[#@&%\\\\${SOSIES}]",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:[#@&%${SOSIES}]",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `=` n'ouvre plus rien, et `;sig=jeton` à la ligne passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "|=(?!\\?)|$",
    to: "|$",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : le `=` d'un paramètre de SQL ouvre, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    from: "|=(?!\\?)|$",
    to: "|=|$",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un chemin n'ouvre plus rien, et `hote.fr`, une fin de ligne, puis `/depot/jeton`, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${DEBUT_DE_MOT}/|/(?!${COLONNE})|(?!",
    to: "|(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : une barre au début d'un mot n'ouvre plus d'elle-même (troisième revue de la PR 995), et `/1234`, une fin de ligne, puis la suite du segment, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${DEBUT_DE_MOT}/|/(?!",
    to: "|/(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la barre de la colonne ouvre un chemin, et `line:12/col:5` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|/(?!${COLONNE})|(?!",
    to: "|/|(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la barre d'une fraction n'ouvre plus rien (quatrième revue de la PR 995), et `minio:9000/1234`, une fin de ligne, puis la suite du segment, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|/(?!${COLONNE})|(?!",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|/(?!${FRACTION})|(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : seuls `%2F`, `%3F` et `%23` ouvrent, et `%40` ou `%5C` passent avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:[#@&%\\\\${SOSIES}]|=(?!",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:[#@&\\\\${SOSIES}]|${SUITE_ENCODEE}|=(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `%` n'ouvre que devant deux chiffres (quatrième revue de la PR 995), et `%2`, une fin de ligne, puis `F1234jeton`, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:[#@&%\\\\${SOSIES}]|=(?!",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:[#@&\\\\${SOSIES}]|%[0-9a-f]{2}|=(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : chaque `?` ouvre une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?!${QUESTION_SEULE})\\?)`;",
    to: "|\\?)`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : le premier `?` des paramètres de SQL ouvre une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const QUESTION_SEULE = String.raw`(?:${PARAMETRE_SQL}|",
    to: "const QUESTION_SEULE = String.raw`(?:",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `?` suivi d'un blanc redevient seul, et `hote.fr?`, une fin de ligne, puis la requête, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<=\\?,[^\\s=<>!]{0,63}=)${QUESTION_FINALE}|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|${QUESTION_FINALE}|",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la valeur `?` d'un paramètre de SQL ouvre, et `UPDATE t SET a=?,b=? at line:12/col:5` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<=\\?,[^\\s=<>!]{0,63}=)${QUESTION_FINALE}|",
    to: "|",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la valeur `?` de toute clé, suivie d'un blanc, redevient seule (troisième revue de la PR 995), et `X-Amz-Signature=?`, une fin de ligne, puis le jeton, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "|(?<=\\?,[^\\s=<>!]{0,63}=)",
    to: "|(?<==)",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la clé d'une virgule n'a plus besoin du `?` des paramètres de SQL (troisième revue de la PR 995), et `list,sig=?`, une fin de ligne, puis le jeton, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "|(?<=\\?,[^",
    to: "|(?<=,[^",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : le `?` qui finit le texte ouvre, et `did you mean config.json?` est tu",
    group: "autre morceau",
    file: REGLE,
    from: "|\\?[.,;:)\\]}'\"]*$)`;",
    to: ")`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "sosies : `？` (U+FF1F) n'ouvre plus rien, et passe avec une colonne",
    group: "sosies",
    file: REGLE,
    from: "\\uFF1D\\uFF1F\\uFF20",
    to: "\\uFF1D\\uFF20",
    suites: [PORTE_TESTS],
  },
  {
    name: "sosies : `＃` (U+FF03) n'ouvre plus rien, et passe avec une colonne",
    group: "sosies",
    file: REGLE,
    from: "`\\uFF03\\uFF05",
    to: "`\\uFF05",
    suites: [PORTE_TESTS],
  },
  {
    name: "sosies : `＠` (U+FF20) n'ouvre plus rien, et passe avec une colonne",
    group: "sosies",
    file: REGLE,
    from: "\\uFF1F\\uFF20\\uFF3C",
    to: "\\uFF1F\\uFF3C",
    suites: [PORTE_TESTS],
  },
  {
    name: "sosies : les autres pleine chasse (`％`, `＆`, `／`, `＝`, `＼`) n'ouvrent plus rien",
    group: "sosies",
    file: REGLE,
    from: "`\\uFF03\\uFF05\\uFF06\\uFF0F\\uFF1D\\uFF1F\\uFF20\\uFF3C",
    to: "`\\uFF03\\uFF1F\\uFF20",
    suites: [PORTE_TESTS],
  },
  {
    name: "sosies : les petites formes (`﹖`, `﹟`, `﹫`…) n'ouvrent plus rien",
    group: "sosies",
    file: REGLE,
    from: "\\uFF3C\\uFE56\\uFE5F\\uFE60\\uFE66\\uFE68\\uFE6A\\uFE6B`;",
    to: "\\uFF3C`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : le morceau d'une exception ne coupe plus, et le trou qui la suit reste au registre",
    group: "registre",
    file: REGLE,
    from: "      PORTE_UNE_EXCEPTION.test(lu) ||\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un morceau qui peut porter une adresse ne coupe plus, et le trou devant l'exception reste au registre",
    group: "registre",
    file: REGLE,
    from: "(avecException && PEUT_PORTER_UNE_ADRESSE.test(lu))",
    to: "false",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : sans exception, un `=` ou une barre coupent aussi, et la cause se perd",
    group: "registre",
    file: REGLE,
    from: "(avecException && PEUT_PORTER_UNE_ADRESSE.test(lu))",
    to: "PEUT_PORTER_UNE_ADRESSE.test(lu)",
    suites: [PORTE_TESTS],
  },
  {
    name: "contrôle : U+FFFD ne commence plus un mot, et la requête qui suit un VT ou un FF est recopiée",
    group: "contrôle",
    file: REGLE,
    from: "const DEBUT_DE_MOT = String.raw`(?<![^\\s\"'(<\\[{,;=\\uFFFD])`;",
    to: "const DEBUT_DE_MOT = String.raw`(?<![^\\s\"'(<\\[{,;=])`;",
    suites: [PORTE_TESTS, REGISTRE_TESTS],
  },
  {
    name: "fin de ligne : LS et PS ne sont plus des fins de ligne, et le registre perd l'hôte qu'elles séparaient de son port",
    group: "fin de ligne",
    file: PDF_TEXT,
    from: "const FINS_DE_LIGNE = /\\r\\n|[\\r\\n\\u0085\\u2028\\u2029]/g;",
    to: "const FINS_DE_LIGNE = /\\r\\n|[\\r\\n\\u0085]/g;",
    suites: [PORTE_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
