// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle qui tait au modèle et au registre un message qui porte une adresse
 * (`PORTE_UNE_ADRESSE`, `server/src/plugins/markdown-link.ts`), pour les suites de la PR 525
 * (#558) : des paramètres de SQL après une clé qui commence par une virgule, sans hôte, ne sont pas
 * une requête (`UPDATE t SET a=?,b=? WHERE id=?` recopié), et rien de plus ne passe avec eux ; une
 * colonne après le port d'un nom sans point n'est pas un chemin (`line:12/col:5` recopié), et seuls
 * `col:` et `column:` le sont ; aucune de ces deux exceptions ne vaut quand un autre morceau du
 * message peut porter une adresse (revue de la PR 995) ; un caractère de contrôle (VT, FF et les
 * autres, que `cleanText` change en U+FFFD) entre un hôte et son port ou son chemin compte comme une
 * fin de ligne, et chaque fin de ligne (LF, CR, CRLF, NEL, LS, PS) devient une espace.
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
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const COLONNE = `col(?:umn)?:${NOMBRE_FINAL}`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const COLONNE = `[a-z]+:${NOMBRE_FINAL}`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : la colonne n'a plus à finir le mot, et `minio:9000/col:5jeton` est recopié",
    group: "colonne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const COLONNE = `col(?:umn)?:${NOMBRE_FINAL}`;",
    to: "const COLONNE = String.raw`col(?:umn)?:\\d+`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : le deux-points de `col:` devient facultatif (revue de la PR 995, R3), et `minio:9000/col123` est recopié",
    group: "colonne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const COLONNE = `col(?:umn)?:${NOMBRE_FINAL}`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const COLONNE = `col(?:umn)?:?${NOMBRE_FINAL}`;",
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
    name: "autre morceau : la colonne n'est plus cherchée, et elle passe avec un `?=jeton`",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}|${PARAMETRE_SQL}))",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${PARAMETRE_SQL}))",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : les paramètres de SQL ne sont plus cherchés, et ils passent avec un `?=jeton`",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}|${PARAMETRE_SQL}))",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}))",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `#` n'ouvre plus rien, et une ancre sans clé passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@]|/(?!",
    to: "const OUVRE = String.raw`(?:@|/(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un `@` n'ouvre plus rien, et `nom:secret@hote.fr` passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    from: "const OUVRE = String.raw`(?:[#@]|/(?!",
    to: "const OUVRE = String.raw`(?:#|/(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un chemin n'ouvre plus rien, et `hote.fr`, une fin de ligne, puis `/depot/jeton`, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "[#@]|/(?!${FRACTION})|",
    to: "[#@]|",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la barre de la colonne ouvre un chemin, et `line:12/col:5` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "[#@]|/(?!${FRACTION})|",
    to: "[#@]|/|",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : la barre d'une fraction ouvre un chemin, et `retry:1/3 at line:12/col:5` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "[#@]|/(?!${FRACTION})|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "[#@]|/(?!${COLONNE})|",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : une suite encodée n'ouvre plus rien, et `%3Fsig%3D…` passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${SUITE_ENCODEE}|(?!${QUESTION_SEULE})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|(?!${QUESTION_SEULE})",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : chaque `?` ouvre une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?!${QUESTION_SEULE})\\?)`;",
    to: "\\?)`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : le premier `?` des paramètres de SQL ouvre une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const QUESTION_SEULE = `(?:${PARAMETRE_SQL}|${QUESTION_FINALE})`;",
    to: "const QUESTION_SEULE = QUESTION_FINALE;",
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
