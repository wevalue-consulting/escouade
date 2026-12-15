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
 * ligne, et chaque fin de ligne (LF, CR, CRLF, NEL, LS, PS) devient une espace. Depuis #1002 : une
 * adresse qu'une fin de ligne ou un contrôle coupe en deux mots dont aucun n'en porte une seul (un
 * hôte, puis, à la ligne, une ancre ou une requête sans clé ; une fin de ligne dans le nom ou dans
 * l'adresse IP ; un chemin, puis la suite de sa requête) est tue, et le registre lit chaque mot avec
 * celui qui le précède ; seule la barre d'une exception n'ouvre pas, et `depot/col:5`, une fin de
 * ligne, puis le jeton, est tu à côté d'une colonne. Depuis la revue de la PR 1026 : 0,4 Mo de
 * blancs ou de contrôles se lisent en moins de 50 ms ; une indentation après la fin de ligne, la
 * zone d'une IPv6, un domaine en punycode, un nom sans point coupé devant `_` ou `-`, deux barres
 * coupées ou encodées, un schéma coupé et un bloc suivi d'une ponctuation sont lus ; au registre, un
 * morceau fait seulement de contrôles ou d'invisibles ne sépare plus deux mots. Depuis #1031 :
 * un nom à point, une adresse IPv4 ou un nom sans point suivis de leur point final, celui de la
 * racine du DNS (`hote.fr./x?sig=…`, `minio.:9000/x#…`), sont lus à chaque forme qui lit un hôte,
 * avec ou sans fin de ligne, avant ou après le point. Depuis la revue de la PR 1036 : un point au
 * début de la ligne, suivi d'un chemin, d'une requête ou d'une ancre, n'est lu qu'après un nom à
 * point ou une adresse IPv4 sans port, ou un segment de chiffres (suivi d'un port, il se lit seul,
 * avec ce port au début d'un mot), et les mutants R1 à R3 du relecteur. Depuis #1037 : les trois
 * sosies du point que `URL` ramène à `.` (U+3002, U+FF0E, U+FF61) et le point encodé en
 * pourcentages (`%2E`, `%E3%80%82`, `%EF%BC%8E`, `%EF%BD%A1`, une fois ou plus) sont lus comme un
 * point, à chaque forme qui lit un nom, une adresse IPv4 ou un point final ; un nom ne commence ni
 * derrière le `%` du dernier octet d'un point encodé ni après un sosie qui suit une lettre ou un
 * chiffre, sauf un nom à points simples (la garde du temps linéaire).
 * Depuis #1040, les lettres et chiffres pleine chasse se lisent aussi en ASCII. Un nom à
 * plusieurs étiquettes précédé d'un point est lu devant une requête, une ancre ou le port
 * d'un compte avec secret.
 * Depuis la fusion de #1037 avec #1040 : ce point initial se lit aussi en sosie ou encodé
 * (`%2Estockage%2Eministere%2Etest/x?sig=…`, `nom:secret@。proxy。test:3128`).
 * Depuis la revue de la PR 1042 : derrière le `%` de tout autre caractère encodé, un nom à sosies
 * ou à points encodés commence (`next%3Dstockage%E3%80%82ministere%E3%80%82test%2Fx%3Fsig%3D…`,
 * `%E3%81%82stockage%2Eministere%2Etest/x?sig=…`), et une coupure dans les octets encodés d'un
 * sosie est lue ; chaque branche de la garde, et chaque `25` qu'elle lit, est tenue par un test de
 * temps.
 *
 * Sans mutant : la borne du registre, qui ne coupe en morceaux que les `2 * MAX_LU` premières
 * unités (`messageDuReseau`). Le premier morceau qui porte une adresse commence avant `MAX_LU`, et
 * le registre le trouve avec ou sans elle. Sans elle, il reste linéaire, mais deux fois plus lent
 * à 4 Mo (177 ms au lieu de 83, deuxième revue de la PR 1026) : un facteur constant, qu'un test de
 * temps ne distinguerait de la lenteur d'une machine de la CI qu'en échouant parfois à tort.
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
    from: "    EXCEPTION_ET_OUVERTURE,\n    SUITE_A_LA_LIGNE,\n",
    to: "    SUITE_A_LA_LIGNE,\n",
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
    name: "autre morceau : une barre inverse n'ouvre plus rien, et `partage\\jeton` passe avec une colonne",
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
    from: "|=(?!\\?)|(?<!",
    to: "|(?<!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : le `=` d'un paramètre de SQL ouvre, et `UPDATE t SET a=?,b=? WHERE id=?` est tu",
    group: "autre morceau",
    file: REGLE,
    from: "|=(?!\\?)|(?<!",
    to: "|=|(?<!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : un chemin n'ouvre plus rien, et `hote.fr`, une fin de ligne, puis `/depot/jeton`, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<!${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES})/|/(?!${COLONNE})|(?!",
    to: "|(?!",
    suites: [PORTE_TESTS],
  },
  {
    name: "autre morceau : une barre n'ouvre plus devant une colonne, même au début d'un mot (troisième revue de la PR 995), et `hote.fr`, une fin de ligne, `/col:5`, une fin de ligne, puis le jeton, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<!${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES})/|/(?!",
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
    name: "autre morceau : seuls `%2F`, `%5C`, `%3F` et `%23` ouvrent, et `%40` passe avec une colonne",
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
    from: "(avecException &&\n",
    to: "(false &&\n",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : sans exception, un `=` ou une barre coupent aussi, et la cause se perd",
    group: "registre",
    file: REGLE,
    from: "(avecException &&\n",
    to: "(true &&\n",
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
  {
    name: "barre : une barre au milieu d'un mot n'ouvre plus devant une colonne (#1002, dernière revue de la PR 995), et `depot/col:5`, une fin de ligne, puis le jeton, passe avec une colonne",
    group: "autre morceau",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<!${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES})/|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|${DEBUT_DE_MOT}/|",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : la forme est retirée de la règle, et `hote.fr`, une fin de ligne, puis `#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    from: '    SUITE_A_LA_LIGNE,\n  ].join("|")',
    to: '  ].join("|")',
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un hôte, puis, à la ligne, son chemin et son ancre ou sa requête sans clé, n'est plus lu, et `hote.fr`, une fin de ligne, puis `/f?jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  `${FIN_D_HOTE}${COUPURE}:?\\\\d{0,5}${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un hôte et son `#`, puis, à la ligne, un mot, n'est plus lu, et le jeton est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:#${COUPURE}[^\\s\\uFFFD]|\\?",
    to: "(?:\\?",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un hôte et son `?`, puis, à la ligne, une clé et `=`, n'est plus lu, et `hote.fr?`, une fin de ligne, puis `X-Amz-Signature=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|\\?[^\\s=<>!?]{0,63}${COUPURE}[^\\s=<>!?]{0,64}=(?!=)|%",
    to: "|%",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le début de la clé n'est plus lu avant la fin de ligne, et `hote.fr?,`, une fin de ligne, puis `sig=?jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|\\?[^\\s=<>!?]{0,63}${COUPURE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|\\?${COUPURE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un `%` coupé de ses chiffres après un hôte n'est plus lu, et `hote.fr%2`, une fin de ligne, puis `Ff%3Fjeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|%(?:25)*(?:${COUPURE}[235]|[23]${COUPURE}[f35]|5${COUPURE}c))`,",
    to: ")`,",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : deux barres séparées par une fin de ligne ne sont plus lues, et `/`, une fin de ligne, puis `/hote.fr/f?jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  `${BARRE}${COUPURE}${BARRE}[^\\\\s/\\\\\\\\]`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un port au début d'un mot, puis son ancre, n'est plus lu, et `minio`, une fin de ligne, puis `:9000/x#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  `${DEBUT_DE_MOT}${POINT_FINAL}:\\\\d{2,5}${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'un nom passé à la ligne avant un point n'est plus lu, et `stockage`, une fin de ligne, puis `.ministere.test/x?sig=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${COUPURE}(?:${POINT}[a-z0-9_-]+)+${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'un nom passé à la ligne après un point n'est plus lu, et `10.0.`, une fin de ligne, puis `0.5:8443/auth?state=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${POINT}(?:[a-z0-9_-]*[a-z_-]|xn--[a-z0-9-]*)?${COUPURE}[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)*${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'une adresse IPv4 passée à la ligne dans un nombre n'est plus lu, et `10.0.0.1`, une fin de ligne, puis `2:8443/auth?state=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${POINT}[a-z0-9_-]*\\d${COUPURE}(?:\\d[a-z0-9_-]*(?:${POINT}[a-z0-9_-]+)*|[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)+)${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : tout mot à point passe pour un morceau d'hôte, et `v1.2 issue#42` est tu",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "[a-z0-9_-]${POINT}(?:[a-z0-9_-]*[a-z_-]|xn--[a-z0-9-]*)?${COUPURE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "[a-z0-9_-]${POINT}[a-z0-9_-]*${COUPURE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : une adresse IPv6 coupée entre ses crochets n'est plus lue, et `[fd00::1`, une fin de ligne, puis `]:8443/auth?state=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${DEBUT_D_HOTE}\\[[0-9a-f:.]{0,45}(?:${COUPURE}[0-9a-f:.]{0,45}(?:%[\\w.~-]{0,32})?|%[\\w.~-]{0,32}${COUPURE}[\\w.~-]{0,32})\\](?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un chemin sans hôte, puis, à la ligne, sa clé et sa valeur, n'est plus lu, et `/depot/`, une fin de ligne, puis `x?X-Amz-Signature=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${DEBUT_DE_COUPURE}(?<=${DEBUT_DE_MOT}(?::?\\d{1,5}|${POINTS_RELATIFS})?${CHEMIN})${COUPURE}[^\\s?#\\uFFFD]{0,2048}(?!${PARAMETRE_SQL})${CLE_ET_VALEUR}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un chemin et le début de sa clé, puis, à la ligne, la fin de la clé, n'est plus lu, et `/x?X-Amz-`, une fin de ligne, puis `Signature=…`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${DEBUT_DE_COUPURE}(?<=${DEBUT_DE_MOT}(?::?\\d{1,5}(?:${CHEMIN})?|${POINTS_RELATIFS}?${CHEMIN})[?#][^\\s=<>!\\uFFFD]{0,63})${COUPURE}[^\\s=<>!\\uFFFD]{0,64}=(?!=)`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom sans point suivi de son port entier n'est plus une fin d'hôte, et `minio:9000`, une fin de ligne, puis `/x#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?=:(?:\\d{2}|\\d?${COUPURE}\\d))",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?=:(?:\\d?${COUPURE}\\d))",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom sans point suivi d'un seul chiffre de son port, l'un ou l'autre passé à la ligne, n'est plus une fin d'hôte, et `minio:9`, une fin de ligne, puis `000/x#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|\\d?${COUPURE}\\d))",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|${COUPURE}\\d))",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom sans point suivi d'un seul chiffre est une fin d'hôte, et `retry:1/3 #2` est tu",
    group: "suite à la ligne",
    file: REGLE,
    from: "(?=:(?:\\d{2}|",
    to: "(?=:(?:\\d|",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un bloc ou une fraction n'est plus lu après l'hôte, et `10.0.0.5/12`, une fin de ligne, puis `#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    from: "(?::\\d{0,5})?(?:[/\\\\]\\d{1,5}[.,;:!)\\]}'\"]*)?`;",
    to: "(?::\\d{0,5})?`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un port au début d'un mot n'est plus une fin d'hôte, et `:9000`, une fin de ligne, puis `/x#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${DEBUT_DE_MOT}(?=:\\d))",
    to: ")",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : U+FFFD ne coupe plus une adresse, et `hote.fr`, un VT, puis `#jeton`, est recopié",
    group: "suite à la ligne",
    file: REGLE,
    from: "const COUPURE = String.raw`[\\s\\uFFFD]+`;",
    to: "const COUPURE = String.raw`\\s+`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un `?` suivi de U+FFFD ouvre une requête après un port, et `\\u000B:99/?` répété est tu",
    group: "suite à la ligne",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:[?#][^\\s.,;:)\\]}'\"?\\uFFFD]|${CLE_ET_VALEUR}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${OUVERTURE}|${CLE_ET_VALEUR}",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un morceau n'est plus lu avec celui qui le précède (#1002), et le registre perd la cause et l'hôte",
    group: "registre",
    file: REGLE,
    from: "      (rang >= 2 &&\n",
    to: "      (false &&\n",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un morceau qui peut porter une adresse est lu sans le blanc qui le suit (#1002), et `hote.fr?`, une fin de ligne, puis le jeton, reste au registre avec une colonne",
    group: "registre",
    file: REGLE,
    from: 'commeLu(morceaux.slice(rang, rang + 2).join(""))',
    to: "lu",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le regard en avant relit la coupure entière à chacune de ses places, et 0,4 Mo de blancs ou de contrôles prennent plus de 50 ms",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "const DEBUT_DE_COUPURE = String.raw`(?=[\\s\\uFFFD])`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const DEBUT_DE_COUPURE = String.raw`(?=${COUPURE})`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "une coupure n'est plus qu'un caractère, et `hote`, une fin de ligne et une indentation, puis `#jeton`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "const COUPURE = String.raw`[\\s\\uFFFD]+`;",
    to: "const COUPURE = String.raw`[\\s\\uFFFD]`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "une clé et sa valeur n'ouvrent plus la suite, et `stockage`, une fin de ligne, puis `.ministere.test/x?.sig=…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const REQUETE_OU_ANCRE = String.raw`(?:${CHEMIN})?(?:[?#][^\\s.,;:)\\]}'\"?\\uFFFD]|${CLE_ET_VALEUR}|${SUITE_ENCODEE})`;\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const REQUETE_OU_ANCRE = String.raw`(?:${CHEMIN})?(?:[?#][^\\s.,;:)\\]}'\"?\\uFFFD]|${SUITE_ENCODEE})`;\n",
    suites: [PORTE_TESTS],
  },
  {
    name: "un bloc ou une fraction suivis d'une ponctuation ne finissent plus l'hôte, et `10.0.0.5/12.`, une fin de ligne, puis `#jeton`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "(?:[/\\\\]\\d{1,5}[.,;:!)\\]}'\"]*)?",
    to: "(?:[/\\\\]\\d{1,5})?",
    suites: [PORTE_TESTS],
  },
  {
    name: "deux barres, puis, à la ligne, un nom sans point et sa requête ne sont plus lus, et `%2F%2F`, une fin de ligne, puis `minio%2Fcb%3F…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${BARRE}${BARRE}${COUPURE}${NOM_SANS_POINT}${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "une barre encodée coupée n'est plus lue, et `%2F%`, une fin de ligne, puis `2Fminio%2F…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`(?:${BARRE}${BARRE_ENCODEE_COUPEE}|${BARRE_ENCODEE_COUPEE}${BARRE})[^\\s/\\\\]`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "deux barres inverses, puis, à la ligne, un nom et sa barre inverse ne sont plus lus, et `\\\\\\\\`, une fin de ligne, puis `srv.ministere.test\\\\partage…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`\\\\\\\\${COUPURE}[^\\s/\\\\]+\\\\`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "un schéma coupé n'est plus lu, et `http`, une fin de ligne, puis `s:minio/x?…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`(?<![a-z0-9])(?:h${COUPURE}ttps?|ht${COUPURE}tps?|htt${COUPURE}ps?|http${COUPURE}s?|https${COUPURE})(?::|%(?:25)*3a)`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom sans point coupé devant `_` ou `-` n'est plus lu, et `lasuite`, une fin de ligne, puis `_minio:9000/x?…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  `[a-z0-9_-]${COUPURE}[_-][a-z0-9_-]*${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}(?:[/\\\\\\\\](?!${FRACTION})|${OUVERTURE}|${SUITE_ENCODEE})`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "un domaine en punycode coupé après un chiffre n'est plus lu, et `stockage.xn--p1`, une fin de ligne, puis `ai/x?…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|xn--[a-z0-9-]*)?${COUPURE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: ")?${COUPURE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "la zone d'une IPv6 n'est plus lue entre les crochets, et `[fe80::1%25eth`, une fin de ligne, puis `0]:8443/…`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${COUPURE}[0-9a-f:.]{0,45}(?:%[\\w.~-]{0,32})?|%[\\w.~-]{0,32}${COUPURE}[\\w.~-]{0,32})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${COUPURE}[0-9a-f:.]{0,45}",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un morceau fait seulement de contrôles sépare l'hôte de son ancre, et `hote`, un blanc, un VT, un blanc, puis `#jeton`, est gardé",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "sansMorceauVide(dit.slice(0, 2 * MAX_LU).split(/(\\s+)/))",
    to: "dit.slice(0, 2 * MAX_LU).split(/(\\s+)/)",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un morceau fait seulement d'invisibles n'est plus vide, et `hote`, un blanc, ZWJ, un blanc, puis `#jeton`, est gardé",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "const MORCEAU_VIDE = /^[\\uFFFD\\p{Default_Ignorable_Code_Point}]+$/u;",
    to: "const MORCEAU_VIDE = /^\\uFFFD+$/u;",
    suites: [PORTE_TESTS],
  },
  {
    name: "registre : un blanc trouvé perd le mot qui le précède, et `UPDATE t SET a=?,b=?,c=? …` ne garde plus `SET`",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    from: "const garde = premier % 2 === 0 ? premier - 1 : premier;",
    to: "const garde = premier - 1;",
    suites: [PORTE_TESTS],
  },
  {
    name: "deux barres, puis, à la ligne, un nom sans point ne sont lus que devant un chemin, et `//`, une fin de ligne, puis `minio?jeton`, est recopié",
    group: "suite à la ligne (revue de la PR 1026)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${BARRE}${BARRE}${COUPURE}${NOM_SANS_POINT}${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}`,\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  String.raw`${BARRE}${BARRE}${COUPURE}${NOM_SANS_POINT}${POINT_FINAL}(?::\\d{0,5})?(?=${BARRE})${REQUETE_OU_ANCRE}`,\n",
    suites: [PORTE_TESTS],
  },
  {
    name: "barre inverse et segment numérique coupé, avant un point final",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "(?<=[/\\\\]\\d{1,5})",
    to: "(?<=/\\d{1,5})",
    suites: [PORTE_TESTS],
  },
  {
    name: "barre inverse et segment numérique coupé, fin de l’hôte",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "(?:[/\\\\]\\d{1,5}[.,;",
    to: "(?:/\\d{1,5}[.,;",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : barre inverse après le nom",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "const REQUETE = String.raw`(?:[/\\\\]|",
    to: "const REQUETE = String.raw`(?:/|",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : barre inverse encodée",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "(?:2f|5c|3f|23)",
    to: "(?:2f|3f|23)",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : barre inverse encodée coupée",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|5${COUPURE}c))`,",
    to: "))`,",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : port vide après un nom à point",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${POINT_FINAL}(?::\\d{0,5})?${REQUETE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${POINT_FINAL}(?::\\d{1,5})?${REQUETE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : port vide après une IPv4",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?::\\d{0,5}${REQUETE}|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?::\\d{1,5}${REQUETE}|",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : port vide après une IPv6",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${IPV6}(?::\\d{0,5})?${REQUETE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${IPV6}(?::\\d{1,5})?${REQUETE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : barre inverse après une coupure",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "const CHEMIN = String.raw`[/\\\\]",
    to: "const CHEMIN = String.raw`/",
    suites: [PORTE_TESTS],
  },
  {
    name: "forme ignorée : chemin relatif précédé de deux points",
    group: "adresses dans les erreurs (#1038)",
    file: REGLE,
    from: "const POINTS_RELATIFS = String.raw`(?:\\.{1,2}(?=/))`;",
    to: "const POINTS_RELATIFS = String.raw`(?:\\.(?=/))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à point suivi de son point final n'est plus lu, et `hote.fr./x?sig=…` est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_A_POINTS_SIMPLES})${POINT_FINAL}(?::",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_A_POINTS_SIMPLES})(?::",
    suites: [PORTE_TESTS],
  },
  {
    name: "une adresse IPv4 suivie de son point final n'est plus lue, et `10.0.0.5./auth?state=…` est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${IPV4}${POINT_FINAL}(?:",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${IPV4}(?:",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom sans point suivi de son point final et de son port n'est plus lu, et `minio.:9000/x?sig=…` est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_SANS_POINT}${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}",
    suites: [PORTE_TESTS],
  },
  {
    name: "un compte et son secret devant un hôte suivi de son point final ne sont plus lus, et `nom:secret@proxy.exemple.fr.:3128` est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_SANS_POINT})${POINT_FINAL}:",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_SANS_POINT}):",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom à point suivi de son point final ne finit plus l'hôte, et `hote.fr.`, une fin de ligne, puis `#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|xn--[a-z0-9-]+)${POINT_FINAL}|",
    to: "|xn--[a-z0-9-]+)|",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : une adresse IPv4 suivie de son point final ne finit plus l'hôte, et `10.0.0.5.`, une fin de ligne, puis `#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${IPV4}${POINT_FINAL}|${IPV6}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${IPV4}|${IPV6}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom sans point suivi de son point final ne finit plus l'hôte, et `minio.:`, une fin de ligne, puis `9000/x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_SANS_POINT}${POINT_FINAL}(?=:",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_SANS_POINT}(?=:",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le point final passé à la ligne n'est plus lu, et `hote.fr`, une fin de ligne, puis `./x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`${AVANT_UN_POINT_FINAL}${COUPURE}${POINT}:?\\d{0,5}${REQUETE_OU_ANCRE}`,\n",
    to: "",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : deux barres, puis, à la ligne, un nom sans point et son point final ne sont plus lus, et `//`, une fin de ligne, puis `minio./x?jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_SANS_POINT}${POINT_FINAL}(?::",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_SANS_POINT}(?::",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le point final et le port au début d'un mot ne sont plus lus, et `minio`, une fin de ligne, puis `.:9000/x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${DEBUT_DE_MOT}${POINT_FINAL}:",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${DEBUT_DE_MOT}:",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'un nom passé à la ligne avant un point ne finit plus par son point final, et `stockage`, une fin de ligne, puis `.test./x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${POINT}[a-z0-9_-]+)+${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${POINT}[a-z0-9_-]+)+",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'un nom passé à la ligne après un point ne finit plus par son point final, et `stockage.ministere.`, une fin de ligne, puis `test./x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${POINT}[a-z0-9_-]+)*${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${POINT}[a-z0-9_-]+)*",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'une adresse IPv4 passée à la ligne dans un nombre ne finit plus par son point final, et `10.0.0.1`, une fin de ligne, puis `2./x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${POINT}[a-z0-9_-]+)+)${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${POINT}[a-z0-9_-]+)+)",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : la suite d'un nom sans point coupé devant `_` ne finit plus par son point final, et `lasuite`, une fin de ligne, puis `_minio.:9000/x#jeton`, est recopié",
    group: "point final (#1031)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "[_-][a-z0-9_-]*${POINT_FINAL}",
    to: "[_-][a-z0-9_-]*",
    suites: [PORTE_TESTS],
  },
  {
    name: "un point passé à la ligne n'est plus lu après la dernière étiquette d'un nom à point, et `hote.fr`, une fin de ligne, puis `./x#jeton`, est recopié",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${POINT}(?:[a-z]{2,63}|xn--[a-z0-9-]+)|${DEBUT_D_HOTE}${IPV4}|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${DEBUT_D_HOTE}${IPV4}|",
    suites: [PORTE_TESTS],
  },
  {
    name: "un point passé à la ligne n'est plus lu après une adresse IPv4, et `10.0.0.5`, une fin de ligne, puis `./x#jeton`, est recopié",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${DEBUT_D_HOTE}${IPV4}|${FIN_D_HOTE}(?<=",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "|${FIN_D_HOTE}(?<=",
    suites: [PORTE_TESTS],
  },
  {
    name: "un point passé à la ligne n'est plus lu après un segment de chiffres, et `10.0.0.5/12`, une fin de ligne, puis `./x#jeton`, est recopié",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|${FIN_D_HOTE}(?<=[/\\\\]\\d{1,5}))",
    to: ")",
    suites: [PORTE_TESTS],
  },
  {
    name: "un point passé à la ligne est lu après toute fin d'hôte, port et IPv6 compris, et `listening on minio:9000 ./src/x.ts#L12` est tu",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${FIN_D_HOTE}(?<=[/\\\\]\\d{1,5})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${FIN_D_HOTE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "R1 : seul le nom à point du compte et de son secret lit son point final, et `nom:secret@minio.:3128` est recopié",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:${POINT}?${NOM_D_HOTE}|${IPV4}|${IPV6}|${NOM_SANS_POINT})${POINT_FINAL}:",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?:${POINT}?${NOM_D_HOTE}${POINT_FINAL}|${IPV4}|${IPV6}|${NOM_SANS_POINT}):",
    suites: [PORTE_TESTS],
  },
  {
    name: "R2 : un nom sans point suivi de son point, sans port, se lit comme un hôte, et `minio./x?sig=…` et `Done./x?y=1` sont tus",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // La ligne mutée n'est pas en `String.raw` : `\\.` y écrit `\.`, un point, et non n'importe quel
    // caractère (#1037, suite de la revue de la PR 1036).
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${NOM_SANS_POINT}${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_SANS_POINT}(?:${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}|\\\\.)",
    suites: [PORTE_TESTS],
  },
  {
    name: "R3 : un blanc après le nom compte comme son point final, et `Could not reach api.exemple.fr /health returned 503` est tu",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const POINT_FINAL = `${POINT}?`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const POINT_FINAL = `(?:${POINT}|\\\\s)?`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "plusieurs points finaux sont lus, et `hote.fr../x?sig=…` est tu",
    group: "point final (revue de la PR 1036)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const POINT_FINAL = `${POINT}?`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const POINT_FINAL = `(?:${POINT}){0,2}`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "le sosie U+3002 n'est plus un point, et `stockage。ministere。test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "const SOSIES_DU_POINT = String.raw`\\u3002\\uFF0E\\uFF61`;",
    to: "const SOSIES_DU_POINT = String.raw`\\uFF0E\\uFF61`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "le sosie U+FF0E n'est plus un point, et `stockage．ministere．test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "const SOSIES_DU_POINT = String.raw`\\u3002\\uFF0E\\uFF61`;",
    to: "const SOSIES_DU_POINT = String.raw`\\u3002\\uFF61`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "le sosie U+FF61 n'est plus un point, et `stockage｡ministere｡test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "const SOSIES_DU_POINT = String.raw`\\u3002\\uFF0E\\uFF61`;",
    to: "const SOSIES_DU_POINT = String.raw`\\u3002\\uFF0E`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "`%2E` n'est plus un point, et `stockage%2Eministere%2Etest/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "%(?:25)*(?:2e|e3%",
    to: "%(?:25)*(?:e3%",
    suites: [PORTE_TESTS],
  },
  {
    name: "`%E3%80%82` n'est plus un point, et `stockage%E3%80%82ministere%E3%80%82test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "(?:2e|e3%(?:25)*80%(?:25)*82|ef%",
    to: "(?:2e|ef%",
    suites: [PORTE_TESTS],
  },
  {
    name: "`%EF%BC%8E` n'est plus un point, et `stockage%EF%BC%8Eministere%EF%BC%8Etest/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "b(?:c%(?:25)*8e|d%(?:25)*a1)",
    to: "bd%(?:25)*a1",
    suites: [PORTE_TESTS],
  },
  {
    name: "`%EF%BD%A1` n'est plus un point, et `stockage%EF%BD%A1ministere%EF%BD%A1test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "b(?:c%(?:25)*8e|d%(?:25)*a1)",
    to: "bc%(?:25)*8e",
    suites: [PORTE_TESTS],
  },
  {
    name: "un point encodé deux fois n'est plus un point, et `stockage%252Eministere%252Etest/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    from: "const POINT_ENCODE = `%(?:25)*(?:2e|",
    to: "const POINT_ENCODE = `%(?:2e|",
    suites: [PORTE_TESTS],
  },
  {
    name: "aucun point encodé n'est plus un point, et `10%2E0%2E0%2E5/auth?state=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const POINT = `(?:${POINT_EN_CLAIR}|${POINT_ENCODE})`;",
    to: "const POINT = POINT_EN_CLAIR;",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à point ne lit plus que `.`, et `stockage。ministere。test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const NOM_D_HOTE = `(?:[a-z0-9_-]+${POINT})+",
    to: "const NOM_D_HOTE = `(?:[a-z0-9_-]+[.])+",
    suites: [PORTE_TESTS],
  },
  {
    name: "le point final ne lit plus que `.`, et `stockage.ministere.test。/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const POINT_FINAL = `${POINT}?`;",
    to: "const POINT_FINAL = String.raw`\\.?`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "une adresse IPv4 ne lit plus que `.`, et `10。0。0。5/auth?state=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const IPV4 = String.raw`(?:\\d{1,3}${POINT}){3}\\d{1,3}`;",
    to: "const IPV4 = String.raw`(?:\\d{1,3}\\.){3}\\d{1,3}`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : la fin d'un hôte ne lit plus que `.`, et `stockage。ministere。test`, une fin de ligne, puis `#jeton`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const FIN_D_HOTE = String.raw`(?:${POINT}(?:",
    to: "const FIN_D_HOTE = String.raw`(?:\\.(?:",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un sosie n'est plus le premier caractère de ce qu'un point continue, et `hote。fr`, une fin de ligne, puis `。/x#jeton`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?=[.${SOSIES_DU_POINT}%\\w\\[:])",
    to: "(?=[.%\\w\\[:])",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : `%` n'est plus le premier caractère de ce qu'un point continue, et `hote%2Efr`, une fin de ligne, puis `%2E/x#jeton`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?=[.${SOSIES_DU_POINT}%\\w\\[:])",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?=[.${SOSIES_DU_POINT}\\w\\[:])",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : la dernière étiquette qu'un point continue ne suit plus que `.`, et `hote。fr`, une fin de ligne, puis `。/x#jeton`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "%\\w\\[:])(?:${POINT}(?:[a-z]{2,63}",
    to: "%\\w\\[:])(?:\\.(?:[a-z]{2,63}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le point au début de la ligne ne lit plus que `.`, et `hote.fr`, une fin de ligne, puis `。/x#jeton`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${COUPURE}${POINT}:?\\d{0,5}${REQUETE_OU_ANCRE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${COUPURE}\\.:?\\d{0,5}${REQUETE_OU_ANCRE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : le reste d'un nom passé à la ligne avant un point ne lit plus que `.`, et `stockage。ministere`, une fin de ligne, puis `。test/x?sig=…`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${COUPURE}(?:${POINT}[a-z0-9_-]+)+${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  String.raw`[a-z0-9_-]${COUPURE}(?:\\.[a-z0-9_-]+)+${POINT_FINAL}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : un nom passé à la ligne après un point ne lit plus que `.`, et `stockage。ministere。`, une fin de ligne, puis `test/x?sig=…`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${POINT}(?:[a-z0-9_-]*[a-z_-]|xn--[a-z0-9-]*)?${COUPURE}[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)*${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  String.raw`[a-z0-9_-]\\.(?:[a-z0-9_-]*[a-z_-]|xn--[a-z0-9-]*)?${COUPURE}[a-z0-9_-]+(?:\\.[a-z0-9_-]+)*${POINT_FINAL}",
    suites: [PORTE_TESTS],
  },
  {
    name: "suite à la ligne : une adresse IPv4 passée à la ligne dans un nombre ne lit plus que `.`, et `10。0。0。1`, une fin de ligne, puis `2:8443/auth?state=…`, est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  String.raw`[a-z0-9_-]${POINT}[a-z0-9_-]*\\d${COUPURE}(?:\\d[a-z0-9_-]*(?:${POINT}[a-z0-9_-]+)*|[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)+)${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  String.raw`[a-z0-9_-]\\.[a-z0-9_-]*\\d${COUPURE}(?:\\d[a-z0-9_-]*(?:\\.[a-z0-9_-]+)*|[a-z0-9_-]+(?:\\.[a-z0-9_-]+)+)${POINT_FINAL}",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un nom à point commence après un sosie ou un `%`, et 0,4 Mo de `a。` ou de `a%2E` prennent plus de 50 ms",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "(?:(?<!${DANS_UN_NOM})${NOM_D_HOTE}|(?<=${DANS_UN_NOM})${NOM_A_POINTS_SIMPLES})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${NOM_D_HOTE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un nom à point commence après le `%` du dernier octet d'un point encodé, et 0,4 Mo de `a%2E` prennent plus de 50 ms",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|[a-z0-9_-][${SOSIES_DU_POINT}])`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const DANS_UN_NOM = `(?:[a-z0-9_-][${SOSIES_DU_POINT}])`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un nom à point commence après un sosie qui suit une lettre, et 0,4 Mo de `a。` prennent plus de 50 ms",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|[a-z0-9_-][${SOSIES_DU_POINT}])`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET})`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom ne commence plus après la fin d'une phrase japonaise, et `接続できません。stockage。ministere。test/x?sig=…` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|[a-z0-9_-][${SOSIES_DU_POINT}])`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|[${SOSIES_DU_POINT}])`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à points simples ne commence plus derrière le `%` du dernier octet d'un point encodé ou après un sosie, et `/depot。stockage.ministere.test#jeton-nu` est recopié",
    group: "sosies du point (#1037)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "|(?<=${DANS_UN_NOM})${NOM_A_POINTS_SIMPLES})",
    to: ")",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à sosies ne commence plus derrière le `%` d'un caractère encodé, et `next%3Dstockage%E3%80%82ministere%E3%80%82test%2Fx%3Fsig%3D…` est recopié",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|",
    to: "const DANS_UN_NOM = `(?:%|",
    suites: [PORTE_TESTS],
  },
  {
    name: "le `%` d'un caractère encodé qui finit par le dernier octet d'un sosie encodé garde aussi le temps, et `%E3%81%82stockage%E3%80%82ministere%E3%80%82test/x?sig=…` est recopié",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `%(?=(?:25)*(?:2e|82|8e|a1))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le `%` de `%2E` ne garde plus, et 0,4 Mo de `a%2E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le `%` de `%252E` ne garde plus, et 0,4 Mo de `a%252E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le `%` du dernier octet de `%E3%80%82` ne garde plus, et 0,4 Mo de `a%E3%80%82` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le `%` du dernier octet de `%EF%BC%8E` ne garde plus, et 0,4 Mo de `a%EF%BC%8E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*bd%(?=(?:25)*a1))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : le `%` du dernier octet de `%EF%BD%A1` ne garde plus, et 0,4 Mo de `a%EF%BD%A1` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*bc%(?=(?:25)*8e))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `E3` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25E3%2580%2582` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `80` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25E3%2580%2582` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `82` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25E3%2580%2582` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `EF` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25EF%25BC%258E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `BC` et `BD` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25EF%25BC%258E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `8E` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25EF%25BC%258E` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=8e)|d%(?=(?:25)*a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "temps : un `25` devant `A1` n'est plus lu dans un sosie encodé, et 0,4 Mo de `a%25EF%25BD%25A1` prennent plus de 50 ms",
    group: "après un caractère encodé (revue de la PR 1042)",
    file: REGLE,
    from: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;",
    to: "const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=a1)))`;",
    suites: [PORTE_TESTS],
  },
  {
    name: "les lettres minuscules de ｓｔｏｃｋａｇｅ et de .ｔｅｓｔ ne sont plus lues",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "/[Ａ-Ｚａ-ｚ０-９]/g",
    to: "/[Ａ-Ｚ０-９]/g",
    suites: [PORTE_TESTS],
  },
  {
    name: "l'étiquette ＭＩＮＩＳＴＥＲＥ n'est plus lue",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "/[Ａ-Ｚａ-ｚ０-９]/g",
    to: "/[ａ-ｚ０-９]/g",
    suites: [PORTE_TESTS],
  },
  {
    name: "le chiffre de sto１ et les chiffres d'une IPv4 ne sont plus lus",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "/[Ａ-Ｚａ-ｚ０-９]/g",
    to: "/[Ａ-Ｚａ-ｚ]/g",
    suites: [PORTE_TESTS],
  },
  {
    name: "seule la lecture ASCII reste, et ａhttps:secret est recopié",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "if (regle.test(texte)) return true;",
    to: "if (!/[Ａ-Ｚａ-ｚ０-９]/.test(texte)) return regle.test(texte);",
    suites: [PORTE_TESTS],
  },
  {
    name: "le registre ne reconnaît plus l'hôte en pleine chasse coupé avant #jeton",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "avecPleineChasse(SUITE_A_LA_LIGNE)",
    to: 'new RegExp(SUITE_A_LA_LIGNE, "i")',
    suites: [PORTE_TESTS],
  },
  {
    name: "le registre ne reconnaît plus la colonne après ｍｉｎｉｏ:9000 et garde un jeton",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    from: "avecPleineChasse(EXCEPTION)",
    to: 'new RegExp(EXCEPTION, "i")',
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à point initial et sa requête sont recopiés",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${DEBUT_D_HOTE}${POINT}${NOM_D_HOTE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${DEBUT_D_HOTE}${NOM_D_HOTE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "un nom à point initial et port vide est recopié",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${POINT}${NOM_D_HOTE}${POINT_FINAL}(?::\\d{0,5})?",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${POINT}${NOM_D_HOTE}${POINT_FINAL}(?::\\d{1,5})?",
    suites: [PORTE_TESTS],
  },
  {
    name: "un chemin seul après un nom à point initial fait taire .config.local/build",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${POINT}${NOM_D_HOTE}${POINT_FINAL}(?::\\d{0,5})?${REQUETE_OU_ANCRE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${POINT}${NOM_D_HOTE}${POINT_FINAL}(?::\\d{0,5})?${REQUETE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "le point initial se lit même après une barre et /tmp/.config.local/build#L12 est tu",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${DEBUT_D_HOTE}${POINT}${NOM_D_HOTE}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "(?<![\\w.-])${POINT}${NOM_D_HOTE}",
    suites: [PORTE_TESTS],
  },
  {
    name: "le compte et son secret devant .proxy.test:3128 sont recopiés",
    group: "noms en pleine chasse ou à point initial (#1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${COMPTE_ET_SECRET}(?:${POINT}?",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${COMPTE_ET_SECRET}(?:",
    suites: [PORTE_TESTS],
  },
  {
    name: "le point initial d'un nom suivi d'une requête ou d'une ancre ne se lit plus encodé, et `%2Estockage%2Eministere%2Etest/x?sig=…` est recopié",
    group: "point initial en sosie ou encodé (#1037, #1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${DEBUT_D_HOTE}${POINT}${NOM_D_HOTE}${POINT_FINAL}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${DEBUT_D_HOTE}${POINT_EN_CLAIR}${NOM_D_HOTE}${POINT_FINAL}",
    suites: [PORTE_TESTS],
  },
  {
    name: "le point initial d'un nom après un compte et son secret ne se lit plus en sosie, et `nom:secret@。proxy。test:3128` est recopié",
    group: "point initial en sosie ou encodé (#1037, #1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${COMPTE_ET_SECRET}(?:${POINT}?${NOM_D_HOTE}|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${COMPTE_ET_SECRET}(?:(?:\\.|${POINT_ENCODE})?${NOM_D_HOTE}|",
    suites: [PORTE_TESTS],
  },
  {
    name: "le point initial d'un nom après un compte et son secret ne se lit plus encodé, et `nom:secret@%2Eproxy%2Etest:3128` est recopié",
    group: "point initial en sosie ou encodé (#1037, #1040)",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "${COMPTE_ET_SECRET}(?:${POINT}?${NOM_D_HOTE}|",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "${COMPTE_ET_SECRET}(?:${POINT_EN_CLAIR}?${NOM_D_HOTE}|",
    suites: [PORTE_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
