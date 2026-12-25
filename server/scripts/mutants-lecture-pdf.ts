// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des suites de la revue de la PR 58 (#111), sur la lecture des PDF :
 *  - le texte d'un PDF perd ses caractères de format invisibles (étiquettes, forçages, isolats et
 *    marques de direction), et garde le trait d'union conditionnel et les liants (ZWJ, ZWNJ). Ses
 *    demi-paires isolées deviennent U+FFFD avant, pour qu'aucune ne se recolle en étiquette ;
 *  - un refus de lecture n'est jamais relancé comme une panne passagère, quoi que dise le nom du
 *    fichier qu'il porte ;
 *  - `read_file` ne lit aucun PDF sans la personne pour qui il lit ;
 *  - le nom d'un fichier OneDrive ou SharePoint arrive au modèle sans caractère de format. Depuis
 *    #328, il passe par `surUneLigne`, donc par `cleanText` : l'ordre (demi-paires d'abord) est
 *    celui de `cleanText`, et son mutant fait aussi tourner la suite de `read_file` ;
 *  - depuis #359, les ignorables par défaut partent avec les caractères de format, sauf le trait
 *    d'union conditionnel, les liants et les sélecteurs de variante (que leur règle de #335 trie),
 *    et le texte d'un fichier texte joint à une conversation passe par `cleanText`, avant la coupe ;
 *  - depuis #1591, les pages lues sans texte (une page scannée dans un document tapé) sont relevées
 *    par l'enfant, revérifiées par le parent, et nommées dans la note qui suit le texte ;
 *  - depuis #1592, deux morceaux d'une ligne séparés d'un blanc de plus d'une taille de police,
 *    mesuré dans l'espace de la page (deux cases d'un tableau, deux colonnes), le sont d'une
 *    tabulation ;
 *  - depuis #1660, ce blanc se compte en tailles de la plus grande des deux polices voisines (des
 *    petites capitales suivies d'un blanc justifié restent du texte courant), sur la direction du
 *    texte (un tableau tourné garde ses cases) ;
 *  - depuis #2219, un exposant ou un indice se distingue du nombre qu'il suit, à son corps, à sa place
 *    et à sa hauteur, sur la direction du texte ;
 *  - depuis #1746, un long PDF de OneDrive ou SharePoint se lit en plusieurs fois par
 *    `startCharacter` : lu avec la limite d'une pièce jointe, découpé en parts sans trou ni doublon,
 *    la note de coupe hors de l'enveloppe ; depuis #1747, de même dans Fichiers.
 *
 *   cd server && bun scripts/mutants-lecture-pdf.ts        # tous
 *   cd server && bun scripts/mutants-lecture-pdf.ts 2 5    # les numéros donnés
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. Le script sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît
 * pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant survit. Aucune de
 * ces suites ne demande de base.
 *
 * Le point 1 de #111 (l'en-tête de `pdf-text.ts`, qui disait qu'une faille de pdf.js ne donnait au
 * pire qu'un déni de service) est un commentaire : il n'a pas de mutant.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const PDF_TEXT = "server/src/documents/pdf-text.ts";
const TRANSIENT = "server/src/plugins/transient.ts";
const GRAPH = "server/src/plugins/microsoft-graph.ts";
const PARTS = "server/src/channels/attachment-parts.ts";
const PDF_PART = "server/src/documents/pdf-part.ts";
const DRIVE = "server/src/plugins/lasuite-drive.ts";
const DRIVE_SUITE = "server/tests/lasuite-drive.test.ts";

const PDF_TEXT_SUITE = "server/tests/pdf-text.test.ts";
const GRAPH_PDF_SUITE = "server/tests/microsoft-graph-pdf.test.ts";
const RELANCES_SUITE = "server/tests/relances-lecture.test.ts";
const PARTS_SUITE = "server/tests/attachment-parts.test.ts";
const PDF_CHILD = "server/src/documents/pdf-text-child.ts";
const PARTS_SUITE_PDF = "server/tests/pdf-attachments.test.ts";

/** La règle des caractères invisibles de `cleanText` (#111, #335, #359), telle que le code l'écrit. */
const INVISIBLES =
  "  /(?![\\u00AD\\u200C\\u200D\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}])[\\p{Cf}\\p{Default_Ignorable_Code_Point}]/gu;";

const MUTANTS: Mutant[] = [
  {
    name: "les caractères de format restent dans le texte d'un PDF",
    group: "format",
    file: PDF_TEXT,
    from: '    .replace(INVISIBLES, "")\n',
    to: "",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "les caractères de format partent avant que les demi-paires deviennent U+FFFD : deux demi-paires se recollent en étiquette",
    group: "format",
    file: PDF_TEXT,
    from: '    .toWellFormed()\n    .replace(INVISIBLES, "")\n',
    to: '    .replace(INVISIBLES, "")\n    .toWellFormed()\n',
    suites: [PDF_TEXT_SUITE, GRAPH_PDF_SUITE],
  },
  {
    name: "le trait d'union conditionnel et les liants partent avec les autres",
    group: "format",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /(?![\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}])[\\p{Cf}\\p{Default_Ignorable_Code_Point}]/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "seules les étiquettes partent, les commandes de direction restent",
    group: "format",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /[\\u{E0000}-\\u{E007F}]/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "les ignorables par défaut restent : CGJ, remplissages hangul, sélecteurs mongols, points non attribués (la règle de #335)",
    group: "ignorables",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /(?![\\u00AD\\u200C\\u200D\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}])\\p{Cf}/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "seuls les ignorables par défaut partent : les caractères de format qu'Unicode ne dit pas ignorables restent",
    group: "ignorables",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /(?![\\u00AD\\u200C\\u200D\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}])\\p{Default_Ignorable_Code_Point}/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "les sélecteurs de variante partent avec les ignorables, VS16 d'un emoji compris",
    group: "ignorables",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /(?![\\u00AD\\u200C\\u200D])[\\p{Cf}\\p{Default_Ignorable_Code_Point}]/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "tous les sélecteurs de variante sont mis à part, les sélecteurs mongols restent",
    group: "ignorables",
    file: PDF_TEXT,
    from: INVISIBLES,
    to: "  /(?![\\u00AD\\u200C\\u200D]|\\p{Variation_Selector})[\\p{Cf}\\p{Default_Ignorable_Code_Point}]/gu;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le texte d'un fichier texte joint arrive au modèle sans nettoyage",
    group: "fichier-texte",
    file: PARTS,
    // Escouade (#742) : le texte vient du décodage commun (`decodeTextFile`), puis passe au nettoyage.
    from: "  const { text, note } = cut(cleanText(raw));",
    to: "  const { text, note } = cut(raw);",
    suites: [PARTS_SUITE],
  },
  {
    name: "le texte d'un fichier texte joint est nettoyé après la coupe : ce qui part compte dans le plafond",
    group: "fichier-texte",
    file: PARTS,
    from: "  const { text, note } = cut(cleanText(raw));",
    to: "  const coupe = cut(raw);\n  const text = cleanText(coupe.text);\n  const note = coupe.note;",
    suites: [PARTS_SUITE],
  },
  {
    name: "le texte d'un fichier texte joint arrive au modèle hors de l'enveloppe des contenus non fiables (#381)",
    group: "fichier-texte",
    file: PARTS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "${markUntrusted(text, TEXT_ATTACHMENT)}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "${text}",
    suites: [PARTS_SUITE],
  },
  {
    name: "la note de coupe d'un fichier texte joint entre dans l'enveloppe (#381)",
    group: "fichier-texte",
    file: PARTS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '${markUntrusted(text, TEXT_ATTACHMENT)}${note ? `\\n\\n${note}` : ""}',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "${markUntrusted(note ? `${text}\\n\\n${note}` : text, TEXT_ATTACHMENT)}",
    suites: [PARTS_SUITE],
  },
  {
    name: "une réponse définitive est relancée quand son texte dit « timeout »",
    group: "relances",
    file: TRANSIENT,
    from: "  if (answer.definitive === true) return false;\n",
    to: "",
    suites: [RELANCES_SUITE, GRAPH_PDF_SUITE],
  },
  {
    name: "un PDF refusé à la lecture n'est pas marqué définitif",
    group: "relances",
    file: GRAPH,
    from: "  if (!read.ok) return refusal(pdfFileRefusal(read.reason, name));",
    to: "  if (!read.ok) return failure(pdfFileRefusal(read.reason, name));",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un fichier qu'on ne lit pas n'est pas marqué définitif",
    group: "relances",
    file: GRAPH,
    // Depuis #346, le nom en tête du refus est `atLineStart` et le type `type`, échappés.
    from: `        ...refusal(\n          \`\${atLineStart} is a \${type} file`,
    to: `        ...failure(\n          \`\${atLineStart} is a \${type} file`,
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un PDF trop gros d'après Graph n'est pas marqué définitif",
    group: "relances",
    file: GRAPH,
    // Depuis #346, le nom cité est `inline`, échappé.
    from: '      return { ...refusal(pdfFileRefusal("too-large", inline)), identifiers };',
    to: '      return { ...failure(pdfFileRefusal("too-large", inline)), identifiers };',
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un PDF trop gros à la réception n'est pas marqué définitif",
    group: "relances",
    file: GRAPH,
    from: '  if (bytes === null) return refusal(pdfFileRefusal("too-large", name));',
    to: '  if (bytes === null) return failure(pdfFileRefusal("too-large", name));',
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un téléchargement interrompu n'est pas marqué définitif",
    group: "relances",
    file: GRAPH,
    from: `    return refusal(\n      \`\${productName()} n'a pas lu « \${name} » : son téléchargement`,
    to: `    return failure(\n      \`\${productName()} n'a pas lu « \${name} » : son téléchargement`,
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "read_file lit un PDF sans personne",
    group: "personne",
    file: GRAPH,
    from: "    if (pdf && !pdfReader(connection)) {",
    to: "    if (false) {",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "le nom d'un fichier ne passe plus par la règle d'une ligne, et garde ses caractères de format",
    group: "format",
    file: GRAPH,
    from: "const name = cleanField(file?.name) || String(args.itemId);",
    to: "const name = file?.name || String(args.itemId);",
    suites: [GRAPH_PDF_SUITE],
  },
  // Escouade (#1591) : les pages lues sans texte sont relevées, revérifiées et nommées dans la note.
  {
    name: "l'enfant ne relève plus les pages lues sans texte : une page scannée arrive vide, sans note",
    group: "pages-sans-texte",
    file: PDF_CHILD,
    from: "    else pagesWithoutText.push(number);\n",
    to: "",
    suites: [PDF_TEXT_SUITE, GRAPH_PDF_SUITE],
  },
  {
    name: "le parent croit la liste des pages sans texte que donne l'enfant, sans la revérifier",
    group: "pages-sans-texte",
    file: PDF_TEXT,
    from: "      pagesWithoutTextFit(v.pagesWithoutText, v.pagesRead))",
    to: "      true)",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "la note ne nomme plus les pages lues sans texte",
    group: "pages-sans-texte",
    file: PDF_TEXT,
    from: '  if (sansTexte !== "") notes.push(sansTexte);',
    to: "",
    suites: [PDF_TEXT_SUITE, PARTS_SUITE_PDF, GRAPH_PDF_SUITE],
  },
  {
    name: "la note nomme toutes les suites de pages sans texte, sans borne",
    group: "pages-sans-texte",
    file: PDF_TEXT,
    from: "  const named = runs.slice(0, MAX_PAGE_RUNS);",
    to: "  const named = runs;",
    suites: [PDF_TEXT_SUITE],
  },
  // Escouade (#1592) : deux cases d'un tableau, deux colonnes, se lisent séparées d'une tabulation.
  {
    name: "deux cases d'un tableau se lisent séparées d'une espace, comme deux mots",
    group: "cases",
    file: PDF_CHILD,
    from: '    text += isCaseGap(part, parts[at - 1], parts[at + 1])\n      ? "\\t"\n      : scripted(part.str, isCents(text, part.str) ? undefined : script);',
    to: "    text += scripted(part.str, isCents(text, part.str) ? undefined : script);",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le seuil d'une case descend à une demi-taille de police : un paragraphe justifié se coupe en cases",
    group: "cases",
    file: PDF_CHILD,
    from: "const CASE_GAP = 1;",
    to: "const CASE_GAP = 0.5;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le seuil d'une case monte à une taille et demie : deux cases rapprochées se collent",
    group: "cases",
    file: PDF_CHILD,
    from: "const CASE_GAP = 1;",
    to: "const CASE_GAP = 1.5;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le blanc se mesure par sa largeur dans l'espace du texte, sans les échelles de cm et Tm : le seuil dépend de la façon d'écrire le PDF",
    group: "cases",
    file: PDF_CHILD,
    from: "  return gapInFontSizes(before, after) > CASE_GAP;",
    to: "  return blank.width > CASE_GAP * Math.hypot(blank.transform[2], blank.transform[3]);",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le blanc se mesure depuis le début du morceau qui le précède, pas depuis sa fin",
    group: "cases",
    file: PDF_CHILD,
    from: "  return (advance - before.width) / fontSize;",
    to: "  return advance / fontSize;",
    suites: [PDF_TEXT_SUITE],
  },
  // Escouade (#1660) : le blanc se divise par la plus grande des deux tailles voisines, et se
  // mesure sur la direction du texte.
  {
    name: "le blanc se divise par la taille du morceau de gauche seul : des petites capitales suivies d'un blanc justifié se coupent en cases",
    group: "cases",
    file: PDF_CHILD,
    from: "  const fontSize = Math.max(Math.hypot(c, d), Math.hypot(nextC, nextD));",
    to: "  const fontSize = Math.hypot(c, d);",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "le blanc se mesure sur l'horizontale de la page, pas sur la direction du texte : un tableau tourné perd ses cases",
    group: "cases",
    file: PDF_CHILD,
    from: "  const advance = ((nextX - x) * a + (nextY - y) * b) / Math.hypot(a, b);",
    to: "  const advance = nextX - x;",
    suites: [PDF_TEXT_SUITE],
  },
  // Escouade (#2219) : un exposant et un indice, reconnus à leur corps, à leur place et à leur hauteur.
  {
    name: "un exposant se lit collé à son nombre : « 10⁶ » se lit « 106 »",
    group: "exposants",
    file: PDF_CHILD,
    from: "      : scripted(part.str, isCents(text, part.str) ? undefined : script);",
    to: "      : part.str;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un petit corps se mesure sans plancher : la suite d'une lettrine devient un exposant",
    group: "exposants",
    file: PDF_CHILD,
    from: "const SCRIPT_MIN_SIZE = 0.45;",
    to: "const SCRIPT_MIN_SIZE = 0;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un exposant de Word (cinq sixièmes du corps) n'est plus reconnu",
    group: "exposants",
    file: PDF_CHILD,
    from: "const SCRIPT_MAX_SIZE = 0.9;",
    to: "const SCRIPT_MAX_SIZE = 0.8;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un texte monté de même taille devient un exposant",
    group: "exposants",
    file: PDF_CHILD,
    from: "const SCRIPT_MAX_SIZE = 0.9;",
    to: "const SCRIPT_MAX_SIZE = 1.1;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un petit texte écarté du nombre devient son exposant",
    group: "exposants",
    file: PDF_CHILD,
    from: "  if (!before || !base || isBlank(before)) return undefined;",
    to: "  if (!before || !base) return undefined;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un petit corps à peine monté devient un exposant",
    group: "exposants",
    file: PDF_CHILD,
    from: "const RAISED = { from: 0.2, to: 0.75 };",
    to: "const RAISED = { from: 0.05, to: 0.75 };",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un indice n'est plus reconnu : « CO₂ » se lit « CO2 »",
    group: "exposants",
    file: PDF_CHILD,
    from: "const LOWERED = { from: 0.08, to: 0.4 };",
    to: "const LOWERED = { from: 0.3, to: 0.4 };",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un petit corps sur la ligne devient un indice",
    group: "exposants",
    file: PDF_CHILD,
    from: "const LOWERED = { from: 0.08, to: 0.4 };",
    to: "const LOWERED = { from: 0, to: 0.4 };",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un renvoi en début de ligne devient l'indice du nombre qui finit la ligne précédente",
    group: "exposants",
    file: PDF_CHILD,
    from: "const SCRIPT_MIN_GAP = -0.5;",
    to: "const SCRIPT_MIN_GAP = -100;",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "l'élévation se mesure sur la verticale de la page : un texte tourné perd ses exposants",
    group: "exposants",
    file: PDF_CHILD,
    from: "  const rise = ((ownY - y) * a - (ownX - x) * b) / (a * d - b * c);",
    to: "  const rise = (ownY - y) / Math.hypot(c, d);",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "l'élévation se mesure sur la pente des lettres : dans une italique penchée, un petit corps sur la ligne devient un exposant",
    group: "exposants",
    file: PDF_CHILD,
    from: "  const rise = ((ownY - y) * a - (ownX - x) * b) / (a * d - b * c);",
    to: "  const rise = ((ownX - x) * c + (ownY - y) * d) / (c * c + d * d);",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "les centimes montés d'un prix se lisent en exposant : « 9,⁹⁹ »",
    group: "exposants",
    file: PDF_CHILD,
    from: "scripted(part.str, isCents(text, part.str) ? undefined : script)",
    to: "scripted(part.str, script)",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un appel de note après « 1 250 000 € » passe pour des centimes : « €12 »",
    group: "exposants",
    file: PDF_CHILD,
    from: "/\\d[.,€]$/",
    to: "/\\d\\s?[.,€]$/",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un appel de note après une virgule passe pour des centimes : « 2027,³ » se lit « 2027,3 »",
    group: "exposants",
    file: PDF_CHILD,
    from: "/^\\d\\d(?:\\s?€)?$/",
    to: "/^\\d+(?:\\s?€)?$/",
    suites: [PDF_TEXT_SUITE],
  },
  {
    name: "un exposant en deux morceaux se mesure au premier : « 10⁻⁶ » perd son chiffre",
    group: "exposants",
    file: PDF_CHILD,
    from: "    if (!script && !isBlank(part)) base = part;",
    to: "    if (!isBlank(part)) base = part;",
    suites: [PDF_TEXT_SUITE],
  },
  // Escouade (#1746) : la suite d'un long PDF de OneDrive ou SharePoint, par startCharacter.
  {
    name: "Microsoft 365 refuse encore startCharacter pour un PDF",
    group: "suite",
    file: GRAPH,
    from: "      askedText.start !== undefined &&\n      !pdf &&\n",
    to: "      askedText.start !== undefined &&\n",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "Microsoft 365 ne passe pas startCharacter à la lecture d'un PDF : chaque appel relit le début",
    group: "suite",
    file: GRAPH,
    from: "          pdfReader(connection),\n          askedText.start,\n",
    to: "          pdfReader(connection),\n",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un PDF de Microsoft 365 se lit avec la limite d'un appel : sa suite ne se lit pas",
    group: "suite",
    file: GRAPH,
    from: "    maxCharacters: MAX_EXTRACTED_CHARACTERS,\n    reader,\n",
    to: "    maxCharacters: PDF_RESULT_CHARACTERS,\n    reader,\n",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "la note d'un PDF donne pour reprise le dernier caractère lu : un doublon",
    group: "suite",
    file: PDF_PART,
    from: `Pour lire la suite : startCharacter \${part.to + 1}.`,
    to: `Pour lire la suite : startCharacter \${part.to}.`,
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un PDF coupé au plafond d'une pièce jointe se dit lu en entier (truncated faux)",
    group: "suite",
    file: PDF_PART,
    from: "    truncated: part.rest || part.ceiling,",
    to: "    truncated: part.rest,",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "la note de coupe d'un PDF reste dans le texte, dans l'enveloppe",
    group: "suite",
    file: PDF_PART,
    from: "    text: [input.head, text, pagesNote]",
    to: "    text: [input.head, text, pagesNote, cut]",
    suites: [GRAPH_PDF_SUITE],
  },
  {
    name: "un départ après la fin d'un PDF se dit lu jusqu'au bout",
    group: "suite",
    file: PDF_PART,
    from: "  if (part.to < part.from && part.from > 1)\n",
    to: "  if (false)\n",
    suites: [GRAPH_PDF_SUITE],
  },
  // Escouade (#1747) : la même suite d'un long PDF, dans Fichiers.
  {
    name: "Fichiers refuse encore startCharacter pour un PDF",
    group: "suite",
    file: DRIVE,
    from: "        askedText.start !== undefined &&\n        !pdf &&\n",
    to: "        askedText.start !== undefined &&\n",
    suites: [DRIVE_SUITE],
  },
  {
    name: "Fichiers ne passe pas startCharacter à la lecture d'un PDF : chaque appel relit le début",
    group: "suite",
    file: DRIVE,
    from: "          from: askedText.start ?? 1,\n",
    to: "          from: 1,\n",
    suites: [DRIVE_SUITE],
  },
  {
    name: "un PDF de Fichiers se lit avec la limite d'un appel : sa suite ne se lit pas",
    group: "suite",
    file: DRIVE,
    from: "        maxCharacters: MAX_EXTRACTED_CHARACTERS,\n        reader: connection.actorId,\n",
    to: "        maxCharacters: PDF_RESULT_CHARACTERS,\n        reader: connection.actorId,\n",
    suites: [DRIVE_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
