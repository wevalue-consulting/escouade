// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#654) : les mutants des gardes de la lecture d'un fichier texte par les connecteurs de
 * fichiers (Microsoft 365, Google Drive, Fichiers), dans `plugins/text-lines.ts` et chez chacun
 * d'eux. Un mutant par garde, comme le demande l'issue :
 *  - le type : un `.csv` ou un `.txt` typé classeur Excel ancien se lit comme un texte, dans les
 *    trois connecteurs, ni refusé comme un `.xls` ni comme un type qui n'est pas du texte ; un
 *    `.xls`, lui, reste refusé sur son nom, avant tout téléchargement, et un `.csv` d'un autre type
 *    qui n'est pas du texte sur son type ;
 *  - le contenu : un classeur binaire (signature d'un fichier composite), même renommé en `.csv` et
 *    même sa signature coupée entre deux morceaux, n'est pas lu, ni par le décodeur ni par
 *    `readLines` ;
 *  - le codage : un fichier dont le premier caractère hors ASCII n'est pas de l'UTF-8 est lu en
 *    Windows-1252, même loin dans le fichier, même ce caractère en 0x80 (« € ») ; un caractère
 *    UTF-8 coupé entre deux morceaux ne le fait pas lire en Windows-1252 ; un UTF-8 tronqué en fin
 *    de fichier garde son U+FFFD ; la note dit la conversion, après la note de coupe.
 *
 *   cd server && bun scripts/mutants-lecture-texte.ts        # tous
 *   cd server && bun scripts/mutants-lecture-texte.ts 2 5    # les numéros donnés
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. Aucune de ces suites ne demande de base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const TEXT_LINES = "server/src/plugins/text-lines.ts";
const GRAPH = "server/src/plugins/microsoft-graph.ts";
const GOOGLE_DRIVE = "server/src/plugins/google-drive-rest.ts";
const FICHIERS = "server/src/plugins/lasuite-drive.ts";

/** Le faux Graph, sur les fichiers d'exemple du guide. */
const BUDGET_SUITE = "server/tests/execution-budget.test.ts";
/** Le décodage, la note, Google Drive et Fichiers. */
const CODAGE_SUITE = "server/tests/lecture-texte-codage.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "Microsoft 365 refuse comme un .xls un .csv typé classeur Excel ancien",
    group: "type",
    file: GRAPH,
    from: "      !textUnderExcelType &&\n      claimsToBeLegacyOffice(file.file.mimeType, name)",
    to: "      claimsToBeLegacyOffice(file.file.mimeType, name)",
    suites: [BUDGET_SUITE],
  },
  {
    name: "Microsoft 365 refuse un .csv typé classeur Excel ancien comme un type qui n'est pas du texte",
    group: "type",
    file: GRAPH,
    from: "      !textUnderExcelType &&\n      !isTextual(file.file.mimeType)",
    to: "      !isTextual(file.file.mimeType)",
    suites: [BUDGET_SUITE],
  },
  {
    name: "Google Drive refuse comme un .xls un .csv typé classeur Excel ancien",
    group: "type",
    file: GOOGLE_DRIVE,
    from: '      !textUnderExcelType &&\n      claimsToBeLegacyOffice(file.mimeType, file.name ?? "")',
    to: '      claimsToBeLegacyOffice(file.mimeType, file.name ?? "")',
    suites: [CODAGE_SUITE],
  },
  {
    name: "Google Drive refuse un .csv typé classeur Excel ancien comme un type qui n'est pas du texte",
    group: "type",
    file: GOOGLE_DRIVE,
    from: "      !textUnderExcelType &&\n      !isTextual(file.mimeType)",
    to: "      !isTextual(file.mimeType)",
    suites: [CODAGE_SUITE],
  },
  {
    name: "Fichiers refuse comme un .xls un .csv typé classeur Excel ancien",
    group: "type",
    file: FICHIERS,
    from: "        !textUnderExcelType &&\n        claimsToBeLegacyOffice(mimeType, name)",
    to: "        claimsToBeLegacyOffice(mimeType, name)",
    suites: [CODAGE_SUITE],
  },
  {
    name: "Fichiers refuse un .csv typé classeur Excel ancien comme un type qui n'est pas du texte",
    group: "type",
    file: FICHIERS,
    from: "      if (!pdf && !office && !textUnderExcelType && !isTextual(mimeType)) {",
    to: "      if (!pdf && !office && !isTextual(mimeType)) {",
    suites: [CODAGE_SUITE],
  },
  {
    name: "un .xls typé classeur Excel ancien passe pour un texte : il est téléchargé au lieu d'être refusé sur son nom",
    group: "type",
    file: TEXT_LINES,
    from: '    LEGACY_EXCEL_TYPES.has(mediaTypeOf(claimedType ?? "")) &&\n    /\\.(?:csv|txt)$/i.test(name)',
    to: '    LEGACY_EXCEL_TYPES.has(mediaTypeOf(claimedType ?? ""))',
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  {
    name: "un .xls renommé en .csv est lu comme un texte",
    group: "contenu",
    file: TEXT_LINES,
    from: "      if (hasCompoundFileSignature(bytes)) {",
    to: "      if (false) {",
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  {
    name: "la signature d'un .xls coupée entre deux morceaux n'est pas reconnue : il est lu comme un texte",
    group: "contenu",
    file: TEXT_LINES,
    from: "      if (bytes.length < SIGNATURE_BYTES && !done) {",
    to: "      if (false) {",
    suites: [CODAGE_SUITE],
  },
  {
    name: "un export en Windows-1252 est décodé en UTF-8 : chaque lettre accentuée devient U+FFFD",
    group: "codage",
    file: TEXT_LINES,
    from: '      this.encoding = validUtf8(bytes.subarray(at, end))\n        ? "utf-8"\n        : "windows-1252";',
    to: '      this.encoding = "utf-8";',
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  {
    name: "un morceau tout en ASCII décide du codage : un export en Windows-1252 dont le premier accent est loin est lu en UTF-8",
    group: "codage",
    file: TEXT_LINES,
    from: "      if (at === -1) return this.utf8.decode(bytes, { stream: !done });",
    to: '      if (at === -1) {\n        this.encoding = "utf-8";\n        return this.utf8.decode(bytes, { stream: !done });\n      }',
    suites: [CODAGE_SUITE],
  },
  {
    name: "un caractère UTF-8 coupé entre deux morceaux fait lire le fichier en Windows-1252",
    group: "codage",
    file: TEXT_LINES,
    from: "      if (end > bytes.length && !done) {",
    to: "      if (false) {",
    suites: [CODAGE_SUITE],
  },
  {
    name: "la note ne dit pas qu'un fichier a été lu en Windows-1252",
    group: "codage",
    file: TEXT_LINES,
    from: '  if (read.encoding !== "windows-1252") return lines;',
    to: "  return lines;",
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  {
    name: "la conversion passe avant la note de coupe, qui ne commence plus par [truncated",
    group: "codage",
    file: TEXT_LINES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: '  return lines === "" ? WINDOWS_1252_NOTE : `${lines}\\n${WINDOWS_1252_NOTE}`;',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: '  return lines === "" ? WINDOWS_1252_NOTE : `${WINDOWS_1252_NOTE}\\n${lines}`;',
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  // Revue de la PR 741 : les deux gardes qui n'avaient pas leur mutant, et deux mutants faits à la
  // main qui survivaient aux suites.
  {
    name: "un .csv de n'importe quel type passe pour un texte : il est téléchargé au lieu d'être refusé sur son type",
    group: "type",
    file: TEXT_LINES,
    from: '    LEGACY_EXCEL_TYPES.has(mediaTypeOf(claimedType ?? "")) &&',
    to: "    true &&",
    suites: [CODAGE_SUITE],
  },
  {
    name: "readLines ne s'arrête pas sur la signature : la suite d'un .xls renommé est lue comme un texte",
    group: "contenu",
    file: TEXT_LINES,
    from: '      if (decoder.legacyOffice) return { kind: "legacy-office" };\n',
    to: "",
    suites: [BUDGET_SUITE, CODAGE_SUITE],
  },
  {
    name: "un « € » (0x80), seul hors ASCII de son morceau, passe pour de l'ASCII : il devient U+FFFD",
    group: "codage",
    file: TEXT_LINES,
    from: "    if ((bytes[at] ?? 0) >= 0x80) return at;",
    to: "    if ((bytes[at] ?? 0) > 0x80) return at;",
    suites: [CODAGE_SUITE],
  },
  {
    name: "la fin du corps ne vide pas le décodeur : le U+FFFD final d'un UTF-8 tronqué se perd",
    group: "codage",
    file: TEXT_LINES,
    from: "    return decoder.decode(bytes, { stream: !done });",
    to: "    return decoder.decode(bytes, { stream: true });",
    suites: [CODAGE_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
