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
 * Escouade (#742) : les mêmes règles pour une pièce jointe de la conversation, à partir du n° 19.
 *  - la zone de saisie laisse partir comme un texte un `.csv` typé classeur Excel ancien ;
 *  - la route le juge comme un texte annoncé, sur ses octets, et ne le refuse comme un `.xls` que
 *    sur sa signature ;
 *  - un texte annoncé en Windows-1252 est accepté, par la règle commune, sans caractère de contrôle ;
 *  - le tour le décode par la même règle et le dit au modèle, après la note de coupe.
 *
 * Escouade (#1683) : une transcription SRT ou VTT annoncée suit la même règle, à partir du n° 30.
 *
 * Escouade (#1685) : l'UTF-16 d'une marque d'ordre, au tour, à la relecture et à l'envoi, à partir
 * du n° 32.
 *
 * Escouade (#1748) : un SRT ou un WebVTT lu dans Fichiers par `read_file` (le type
 * `application/x-subrip` lu comme un texte s'il en est un, la note des repères), à partir du n° 40.
 *
 * Escouade (#1758) : un enregistrement audio ou vidéo refusé en disant de joindre sa transcription,
 * dans la zone de saisie et à la route, à partir du n° 54.
 *
 * Escouade (#957) : un binaire en UTF-8 valide refusé sur ses caractères de contrôle, la tabulation
 * verticale, et un fichier trop gros jugé sur son début, à la fin du banc.
 *
 *   cd server && bun scripts/mutants-lecture-texte.ts        # tous
 *   cd server && bun scripts/mutants-lecture-texte.ts 2 5    # les numéros donnés
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. Seule la suite de la route d'envoi demande une base (`TEST_DATABASE_URL`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const TEXT_LINES = "server/src/plugins/text-lines.ts";
/** Escouade (#742) : la règle du nom et du type vit ici, lue aussi par la zone de saisie. */
const SHARED = "shared/attachments.ts";
/** Escouade (#1685) : le codage d'un texte joint, lu par la relecture et l'en-tête de la route. */
const CODAGE_PARTAGE = "shared/codage-texte.ts";
/** Escouade (#1685) : le codage partagé et celui du tour, comparés. */
const CODAGE_PARTAGE_SUITE = "server/tests/codage-texte.test.ts";
const GRAPH = "server/src/plugins/microsoft-graph.ts";
const GOOGLE_DRIVE = "server/src/plugins/google-drive-rest.ts";
const FICHIERS = "server/src/plugins/lasuite-drive.ts";
const PICKED = "app/src/components/channels/composer/picked-files.ts";
const MIME = "server/src/channels/attachment-mime.ts";
const ROUTE = "server/src/channels/attachments.ts";
const PARTS = "server/src/channels/attachment-parts.ts";
/** Escouade (#1748) : la note des repères d'une transcription lue dans un service de fichiers. */
const REPERES = "server/src/channels/reperes-transcription.ts";
/** Escouade (#1748) : un SRT ou un WebVTT lu dans Fichiers, contre le faux Fichiers. */
const TRANSCRIPTION_GRAPH_GOOGLE_SUITE =
  "server/tests/transcription-microsoft-google.test.ts";
const FICHIERS_TRANSCRIPTION_SUITE =
  "server/tests/lasuite-drive-transcription.test.ts";

/** Le faux Graph, sur les fichiers d'exemple du guide. */
const BUDGET_SUITE = "server/tests/execution-budget.test.ts";
/** Le décodage, la note, Google Drive et Fichiers. */
const CODAGE_SUITE = "server/tests/lecture-texte-codage.test.ts";
/** Escouade (#742) : la zone de saisie. */
const PICKED_SUITE =
  "app/src/components/channels/composer/picked-files.test.ts";
/** Escouade (#742) : l'annonce, le codage et le tour d'une pièce jointe, sans base. */
const PIECE_CODAGE_SUITE = "server/tests/piece-jointe-texte-codage.test.ts";
/** Escouade (#742) : la vraie route d'envoi, avec la base. */
const PIECE_ROUTE_SUITE = "server/tests/piece-jointe-texte-route.test.ts";
/** Escouade (#1758) : la règle commune d'un enregistrement audio ou vidéo. */
const SHARED_SUITE = "shared/attachments.test.ts";
/** Escouade (#1758) : la vraie route d'envoi et ses refus, avec la base. */
const ROUTE_SUITE = "server/tests/attachment-routes.test.ts";
/** Les octets qu'une annonce de texte ne couvre pas. */
const MIME_SUITE = "server/tests/attachment-mime.test.ts";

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
    from: "      !textUnderExcelType &&\n      !srt &&\n      !isTextual(file.file.mimeType)",
    to: "      !srt &&\n      !isTextual(file.file.mimeType)",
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
    from: "      !textUnderExcelType &&\n      !srt &&\n      !isTextual(file.mimeType)",
    to: "      !srt &&\n      !isTextual(file.mimeType)",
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
    from: "        !textUnderExcelType &&\n        !srt &&\n        !isTextual(mimeType)",
    to: "        !srt &&\n        !isTextual(mimeType)",
    suites: [CODAGE_SUITE],
  },
  {
    name: "un .xls typé classeur Excel ancien passe pour un texte : il est téléchargé au lieu d'être refusé sur son nom",
    group: "type",
    file: SHARED,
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
    file: SHARED,
    from: '    LEGACY_EXCEL_TYPES.has(mediaTypeOf(claimedType ?? "")) &&',
    to: "    true &&",
    suites: [CODAGE_SUITE],
  },
  {
    name: "readLines ne s'arrête pas sur la signature : la suite d'un .xls renommé est lue comme un texte",
    group: "contenu",
    file: TEXT_LINES,
    from: '      if (decoder.legacyOffice)\n        return {\n          kind: "legacy-office",\n          reason: await compoundReason(decoder.compoundStart, reader, done),\n        };\n',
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
  // Escouade (#742) : une pièce jointe de la conversation.
  {
    name: "la zone de saisie refuse comme un .xls un .csv typé classeur Excel ancien",
    group: "pièce jointe",
    file: PICKED,
    from: '  if (textFileUnderExcelType(file.type, file.name)) return "text";\n',
    to: "",
    suites: [PICKED_SUITE],
  },
  {
    name: "l'envoi juge un .csv typé classeur Excel ancien sur son type, pas sur ses octets : il est refusé",
    group: "pièce jointe",
    file: MIME,
    from: "  if (!textFileUnderExcelType(claimed, name)) return claimed;",
    to: "  return claimed;",
    suites: [PIECE_CODAGE_SUITE, PIECE_ROUTE_SUITE],
  },
  {
    name: "la route d'envoi ne demande pas l'annonce d'un texte pour un .csv typé classeur Excel ancien",
    group: "pièce jointe",
    file: ROUTE,
    from: "uploadClaim(file.type, name)",
    to: "file.type",
    suites: [PIECE_ROUTE_SUITE],
  },
  {
    name: "un .csv typé classeur Excel ancien qui n'est pas du texte est refusé comme un .xls",
    group: "pièce jointe",
    file: ROUTE,
    from: "        : !textFileUnderExcelType(file.type, name) &&\n            claimsToBeLegacyOffice(file.type, name)",
    to: "        : claimsToBeLegacyOffice(file.type, name)",
    suites: [PIECE_ROUTE_SUITE],
  },
  {
    name: "un texte joint en Windows-1252 est refusé : seul l'UTF-8 passe pour du texte",
    group: "pièce jointe",
    file: MIME,
    from: "    return isUtf8Text(judged, cut) ||\n      isWindows1252Text(judged) ||",
    to: "    return isUtf8Text(judged, cut) ||",
    suites: [PIECE_CODAGE_SUITE, PIECE_ROUTE_SUITE],
  },
  {
    name: "des octets avec des caractères de contrôle passent pour un texte en Windows-1252",
    group: "pièce jointe",
    file: MIME,
    from: '    !NOT_IN_TEXT.test(decoded.text.replace(FIN_DE_FICHIER, ""))',
    to: "    true",
    suites: [PIECE_CODAGE_SUITE, MIME_SUITE],
  },
  {
    name: "un octet que Windows-1252 ne définit pas passe pour du texte",
    group: "pièce jointe",
    file: MIME,
    from: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u001f\\u007f-\\u009f]/;",
    to: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u001f\\u007f]/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "un fichier en UTF-8 abîmé plus loin passe pour du Windows-1252 : la règle commune ne décide plus",
    group: "pièce jointe",
    file: MIME,
    from: '    decoded.kind === "text" &&\n    decoded.encoding === "windows-1252" &&',
    to: '    decoded.kind === "text" &&',
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "le tour lit en UTF-8 un texte joint en Windows-1252 : chaque lettre accentuée devient U+FFFD",
    group: "pièce jointe",
    file: PARTS,
    from: '  const raw = decoded.kind === "text" ? decoded.text : "";',
    to: '  const raw = bytes.toString("utf8");',
    suites: [PIECE_CODAGE_SUITE, PIECE_ROUTE_SUITE],
  },
  {
    name: "le tour ne dit pas au modèle qu'un texte joint a été lu en Windows-1252",
    group: "pièce jointe",
    file: PARTS,
    from: '  if (decoded.kind !== "text" || decoded.encoding !== "windows-1252")',
    to: "  if (true)",
    suites: [PIECE_CODAGE_SUITE, PIECE_ROUTE_SUITE],
  },
  {
    name: "la note du codage passe avant la note de coupe d'un texte joint",
    group: "pièce jointe",
    file: PARTS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "      note === undefined ? WINDOWS_1252_NOTE : `${note}\\n${WINDOWS_1252_NOTE}`,",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "      note === undefined ? WINDOWS_1252_NOTE : `${WINDOWS_1252_NOTE}\\n${note}`,",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#1683, une transcription SRT ou VTT en Windows-1252 est refusée : seul l'UTF-8 passe",
    group: "transcription",
    file: MIME,
    from: "      ? decoded.text\n      : null;",
    to: "      ? null\n      : null;",
    suites: [MIME_SUITE],
  },
  {
    name: "#1683, une transcription en UTF-8 abîmée plus loin passe pour une transcription",
    group: "transcription",
    file: MIME,
    from: '    return decoded.kind === "text" && decoded.encoding === "windows-1252"',
    to: '    return decoded.kind === "text"',
    suites: [MIME_SUITE],
  },
  {
    name: "#1685, le tour ne reconnaît plus la marque d'ordre de l'UTF-16",
    group: "utf-16",
    file: TEXT_LINES,
    from: "      const utf16 = codageUtf16(bytes);\n      if (utf16) {",
    to: "      const utf16 = null;\n      if (utf16) {",
    suites: [CODAGE_PARTAGE_SUITE],
  },
  {
    name: "#1685, la relecture ne reconnaît plus la marque d'ordre de l'UTF-16",
    group: "utf-16",
    file: CODAGE_PARTAGE,
    from: "  if (utf16) return utf16;\n",
    to: "",
    suites: [CODAGE_PARTAGE_SUITE],
  },
  {
    name: "#1685, la relecture lit un UTF-16 invalide au lieu de le refuser",
    group: "utf-16",
    file: CODAGE_PARTAGE,
    from: 'fatal: codage !== "windows-1252"',
    to: 'fatal: codage === "utf-8"',
    suites: [CODAGE_PARTAGE_SUITE],
  },
  {
    name: "#1685, un texte joint en UTF-16 avec marque d'ordre est refusé",
    group: "utf-16",
    file: MIME,
    from: "      utf16Text(judged, cut) !== null",
    to: "      false",
    suites: [MIME_SUITE],
  },
  {
    name: "#1685, une transcription en UTF-16 avec marque d'ordre est refusée",
    group: "utf-16",
    file: MIME,
    from: "  if (codageUtf16(bytes)) return utf16Text(bytes);\n",
    to: "",
    suites: [MIME_SUITE],
  },
  {
    name: "#1685, un UTF-16 avec un octet de trop passe pour un texte",
    group: "utf-16",
    file: MIME,
    from: "    text = new TextDecoder(encoding, { fatal: true }).decode(bytes, {",
    to: "    text = new TextDecoder(encoding).decode(bytes, {",
    suites: [MIME_SUITE],
  },
  {
    name: "#1685, un caractère d'usage privé ou non attribué passe dans un texte UTF-16",
    group: "utf-16",
    file: MIME,
    from: "  if (NOT_IN_TEXT.test(text) || NOT_IN_UTF16_TEXT.test(text)) return null;",
    to: "  if (NOT_IN_TEXT.test(text)) return null;",
    suites: [MIME_SUITE],
  },
  {
    name: "#1685, des octets sans aucun blanc derrière la marque passent pour un texte",
    group: "utf-16",
    file: MIME,
    from: "  return /[ \\t\\r\\n]/.test(text) ? text : null;",
    to: "  return text;",
    suites: [MIME_SUITE],
  },
  {
    name: "#1748, Fichiers refuse comme binaire un .srt typé application/x-subrip",
    group: "transcription-fichiers",
    file: FICHIERS,
    from: "        !srt &&\n        !isTextual(mimeType)",
    to: "        !isTextual(mimeType)",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, un .srt sans aucune ligne de repères reçoit la note des repères",
    group: "transcription-fichiers",
    file: REPERES,
    from: ".some((ligne) => TIMING_LINE.test(ligne.trim()))",
    to: ".some(() => true)",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, un .srt typé text/plain ne reçoit pas la note des repères",
    group: "transcription-fichiers",
    file: REPERES,
    from: "type === SRT_MIME || (enTexte && /\\.srt$/i.test(name))",
    to: "type === SRT_MIME",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, un .vtt typé text/plain ne reçoit pas la note des repères",
    group: "transcription-fichiers",
    file: REPERES,
    from: "type === VTT_MIME || (enTexte && /\\.vtt$/i.test(name))",
    to: "type === VTT_MIME",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, un .txt aux lignes de repères reçoit la note d'un SRT",
    group: "transcription-fichiers",
    file: REPERES,
    from: "(enTexte && /\\.srt$/i.test(name))",
    to: "(enTexte && /\\.(?:srt|txt)$/i.test(name))",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, la note des repères passe avant celle de la coupe",
    group: "transcription-fichiers",
    file: FICHIERS,
    from: "[note, reperes].filter(Boolean)",
    to: "[reperes, note].filter(Boolean)",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, la note des repères n'atteint pas le collègue IA",
    group: "transcription-fichiers",
    file: FICHIERS,
    from: "      ...(notes ? { note: notes } : {}),",
    to: "      ...(note ? { note } : {}),",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  {
    name: "#1748, un PNG ou un ZIP typé application/x-subrip est lu en charabia au lieu d'être refusé",
    group: "transcription-fichiers",
    file: FICHIERS,
    from: "    if (mediaTypeOf(mimeType) === SRT_MIME && NOT_IN_TEXT.test(lines.text)) {",
    to: "    if (false) {",
    suites: [FICHIERS_TRANSCRIPTION_SUITE],
  },
  // Escouade (#1761) : la même lecture d'un SRT ou d'un WebVTT, dans Microsoft 365 et Google Drive.
  {
    name: "#1761, Microsoft 365 refuse comme binaire un vrai SRT typé application/x-subrip",
    group: "transcription-graph-google",
    file: GRAPH,
    from: "      !textUnderExcelType &&\n      !srt &&\n",
    to: "      !textUnderExcelType &&\n",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  {
    name: "#1761, Microsoft 365 lit en charabia un PNG typé application/x-subrip",
    group: "transcription-graph-google",
    file: GRAPH,
    from: "    if (srt && NOT_IN_TEXT.test(lu.text)) {",
    to: "    if (false) {",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  {
    name: "#1761, la note des repères n'atteint pas le collègue IA dans Microsoft 365",
    group: "transcription-graph-google",
    file: GRAPH,
    from: '    const note = [coupe, reperes].filter(Boolean).join("\\n");\n    // Lu en entier',
    to: "    const note = coupe;\n    // Lu en entier",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  {
    name: "#1761, Google Drive refuse comme binaire un vrai SRT typé application/x-subrip",
    group: "transcription-graph-google",
    file: GOOGLE_DRIVE,
    from: "      !textUnderExcelType &&\n      !srt &&\n",
    to: "      !textUnderExcelType &&\n",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  {
    name: "#1761, Google Drive lit en charabia un PNG typé application/x-subrip",
    group: "transcription-graph-google",
    file: GOOGLE_DRIVE,
    from: "    if (srt && !exportAs && NOT_IN_TEXT.test(read.text))",
    to: "    if (false)",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  {
    name: "#1761, la note des repères n'atteint pas le collègue IA dans Google Drive",
    group: "transcription-graph-google",
    file: GOOGLE_DRIVE,
    from: '    const note = [coupe, reperes].filter(Boolean).join("\\n");\n    if (!note) return asResult(shown);',
    to: "    const note = coupe;\n    if (!note) return asResult(shown);",
    suites: [TRANSCRIPTION_GRAPH_GOOGLE_SUITE],
  },
  // Escouade (#1758) : un enregistrement audio ou vidéo refusé en disant de joindre sa transcription.
  {
    name: "#1758, la zone de saisie refuse un enregistrement comme un type quelconque",
    group: "enregistrement",
    file: PICKED,
    from: '    if (kind === "unsupported" && estEnregistrement(mediaType, file.name)) {',
    to: "    if (false) {",
    suites: [PICKED_SUITE],
  },
  {
    name: "#1758, la route refuse un enregistrement comme un type quelconque",
    group: "enregistrement",
    file: ROUTE,
    from: "      if (estEnregistrement(file.type, name)) {",
    to: "      if (false) {",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#1758, un .ts de code typé video/mp2t passe pour un enregistrement",
    group: "enregistrement",
    file: SHARED,
    from: '  if (type === "video/mp2t") return false;\n',
    to: "",
    suites: [SHARED_SUITE, PICKED_SUITE],
  },
  {
    name: "#1758, le nom d'un enregistrement l'emporte sur un autre format annoncé",
    group: "enregistrement",
    file: SHARED,
    from: "  return namesNoFormat(type) && EXTENSION_ENREGISTREMENT.test(name);",
    to: "  return EXTENSION_ENREGISTREMENT.test(name);",
    suites: [SHARED_SUITE],
  },
  {
    name: "#957, un binaire en UTF-8 valide passe pour du texte malgré ses caractères de contrôle",
    group: "pièce jointe",
    file: MIME,
    from: "    return !NOT_IN_UTF8_TEXT.test(decoder.decode(bytes, { stream: cut }));",
    to: "    decoder.decode(bytes, { stream: cut });\n    return true;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, la tabulation verticale passe dans un texte en Windows-1252",
    group: "pièce jointe",
    file: MIME,
    from: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u001f\\u007f-\\u009f]/;",
    to: "  /[\\u0000-\\u0008\\u000e-\\u001f\\u007f-\\u009f]/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, la tabulation verticale passe dans un texte en UTF-8",
    group: "pièce jointe",
    file: MIME,
    from: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u0019\\u001c-\\u001f\\u007f]|\\u001a(?!$)/;",
    to: "  /[\\u0000-\\u0008\\u000e-\\u0019\\u001c-\\u001f\\u007f]|\\u001a(?!$)/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, un texte en UTF-8 réencodé deux fois est refusé",
    group: "pièce jointe",
    file: MIME,
    from: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u0019\\u001c-\\u001f\\u007f]|\\u001a(?!$)/;",
    to: "  /[\\u0000-\\u0008\\u000b\\u000e-\\u0019\\u001c-\\u001f\\u007f-\\u009f]|\\u001a(?!$)/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, un fichier plus gros que la limite d'un texte est décodé en entier",
    group: "pièce jointe",
    file: MIME,
    from: "  return bytes.subarray(0, MAX_FILE_BYTES);",
    to: "  return bytes;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, un texte trop gros coupé au milieu d'un caractère passe pour un binaire",
    group: "pièce jointe",
    file: MIME,
    from: "  const cut = judged.length < bytes.length;",
    to: "  const cut = false;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, le journal d'un terminal en couleurs est refusé",
    group: "pièce jointe",
    file: MIME,
    from: "\\u000e-\\u0019\\u001c-",
    to: "\\u000e-\\u0019\\u001b-",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, un export qui finit par la fin de fichier 0x1A est refusé",
    group: "pièce jointe",
    file: MIME,
    from: "|\\u001a(?!$)/;",
    to: "|\\u001a/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, 0x1A passe au milieu d'un texte",
    group: "pièce jointe",
    file: MIME,
    from: "|\\u001a(?!$)/;",
    to: "/;",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, un export en Windows-1252 qui finit par la fin de fichier 0x1A est refusé",
    group: "pièce jointe",
    file: MIME,
    from: 'decoded.text.replace(FIN_DE_FICHIER, "")',
    to: "decoded.text",
    suites: [PIECE_CODAGE_SUITE],
  },
  {
    name: "#957, 0x1A passe au milieu d'un texte en Windows-1252",
    group: "pièce jointe",
    file: MIME,
    from: "const FIN_DE_FICHIER = /\\u001a$/;",
    to: "const FIN_DE_FICHIER = /\\u001a/g;",
    suites: [PIECE_CODAGE_SUITE],
  },
];

await jouerLesMutants(MUTANTS, {
  needsDatabase: new Set([PIECE_ROUTE_SUITE, ROUTE_SUITE]),
});
