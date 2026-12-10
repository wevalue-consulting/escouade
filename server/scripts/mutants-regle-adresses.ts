// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle qui tait au modèle et au registre un message qui porte une adresse
 * (`PORTE_UNE_ADRESSE`, `server/src/plugins/markdown-link.ts`), pour les suites de la PR 525
 * (#558) : une clé dont la valeur n'est qu'un paramètre de SQL, sans hôte, n'est pas une requête
 * (`UPDATE t SET a=?,b=? WHERE id=?` recopié), et rien de plus ne passe avec elle ; une colonne après
 * le port d'un nom sans point n'est pas un chemin (`line:12/col:5` recopié), et seuls `col:` et
 * `column:` le sont ; un caractère de contrôle (VT, FF et les autres, que `cleanText` change en
 * U+FFFD) entre un hôte et son port ou son chemin compte comme une fin de ligne, et chaque fin de
 * ligne (LF, CR, CRLF, NEL, LS, PS) devient une espace.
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
    name: "SQL : une clé dont la valeur n'est qu'un `?` redevient une requête, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "SQL",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?=${CLE_ET_VALEUR}(?!${PARAMETRE_SQL}))",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?=${CLE_ET_VALEUR})",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : toute valeur qui commence par `?` passe pour un paramètre, `?,code=?code-…` est recopié",
    group: "SQL",
    file: REGLE,
    from: "const PARAMETRE_SQL = String.raw`\\?(?:\\s|$)`;",
    to: "const PARAMETRE_SQL = String.raw`\\?`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "SQL : un `?` suivi d'une virgule passe pour un paramètre, et la valeur qui suit la virgule est recopiée",
    group: "SQL",
    file: REGLE,
    from: "const PARAMETRE_SQL = String.raw`\\?(?:\\s|$)`;",
    to: "const PARAMETRE_SQL = String.raw`\\?(?:[\\s,]|$)`;",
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
    from: "const FRACTION = String.raw`(?:col(?:umn)?:)?\\d+",
    to: "const FRACTION = String.raw`\\d+",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : n'importe quel mot avant les chiffres, et `minio:9000/jeton:5` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const FRACTION = String.raw`(?:col(?:umn)?:)?\\d+",
    to: "const FRACTION = String.raw`(?:[a-z]+:)?\\d+",
    suites: [PORTE_TESTS],
  },
  {
    name: "colonne : la colonne n'a plus à finir le mot, et `minio:9000/col:5/bucket/x?…` est recopié",
    group: "colonne",
    file: REGLE,
    from: "const FRACTION = String.raw`(?:col(?:umn)?:)?\\d+[.,;:!?)\\]}'\"]*(?:\\s|$)`;",
    to: "const FRACTION = String.raw`(?:col(?:umn)?:)?\\d+[.,;:!?)\\]}'\"]*`;",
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
