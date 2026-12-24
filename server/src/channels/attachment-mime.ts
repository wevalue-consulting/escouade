import {
  ACCEPTED_IMAGE_MIME,
  ACCEPTED_OFFICE_MIME,
  ACCEPTED_PDF_MIME,
  ACCEPTED_TEXT_MIME,
  MARKDOWN_MIME,
  MAX_FILE_BYTES,
  markdownUnderOldName,
  mayBeUntypedOffice,
  mediaTypeOf,
  namesNoFormat,
  SRT_MIME,
  textFileUnderExcelType,
  VTT_MIME,
} from "@openbot/shared/attachments";
import { codageUtf16 } from "@openbot/shared/codage-texte";
import { hasZipSignature } from "../documents/zip-archive";
import { decodeTextFile } from "../plugins/text-lines";

/**
 * Escouade (#571, revue de la PR 595) : un `.docx` ou un `.odt` que le poste n'a pas typé (sans type,
 * `application/octet-stream`, `application/zip`), et qui a la signature ZIP, est envoyé à la lecture :
 * elle décide d'après le contenu, et la route range le format trouvé. Sans cela, `sniffMimeType`
 * écarte le type et le fichier serait refusé comme « pas un document Word », ce qui serait faux.
 *
 * Bun 1.4.3 remplace aujourd'hui, en lisant un envoi multipart, le type de la partie par celui qu'il
 * déduit du nom du fichier : par la vraie route, un `.docx` sans type arrive donc déjà typé. Cette
 * porte ne dépend pas de ce comportement, qui n'est écrit nulle part et peut changer.
 */
export function untypedOfficeUpload(
  bytes: Uint8Array,
  claimed: string,
  name: string,
): boolean {
  return mayBeUntypedOffice(claimed, name) && hasZipSignature(bytes);
}

/**
 * Escouade (#742) : le type annoncé que la route fait juger à `sniffMimeType`.
 *
 * Un `.csv` ou un `.txt` qu'un poste Windows a typé classeur Excel ancien
 * (`textFileUnderExcelType`) s'annonce comme un texte : `text/csv` ou `text/plain`, d'après son
 * nom. Ses octets décident ensuite, comme pour tout texte annoncé : du texte est accepté, et un vrai
 * `.xls` renommé ne l'est pas. La route le refuse alors sur sa signature, avec la phrase de l'ancien
 * format. Toute autre annonce est rendue telle quelle.
 *
 * Bun 1.4.5 remplace aujourd'hui, en lisant un envoi multipart, le type de la partie par celui qu'il
 * déduit du nom : par la vraie route, ce fichier arrive déjà typé `text/csv`. Cette porte ne dépend
 * pas de ce comportement, qui n'est écrit nulle part et peut changer (voir `untypedOfficeUpload`).
 *
 * Escouade (#1518) : un envoi annoncé sous l'ancien nom du Markdown (`text/x-markdown`) s'annonce
 * `text/markdown`, et ses octets sont jugés comme ceux de tout texte annoncé. Sans cela,
 * `sniffMimeType` rendrait ce nom qu'il ne connaît pas, et la route le refuserait.
 */
export function uploadClaim(claimed: string, name: string): string {
  if (markdownUnderOldName(claimed)) return MARKDOWN_MIME;
  if (!textFileUnderExcelType(claimed, name)) return claimed;
  return /\.csv$/i.test(name) ? "text/csv" : "text/plain";
}

/**
 * The text claims this function will hand back under their own name.
 *
 * Built from `ACCEPTED_TEXT_MIME` rather than listed again, because the two
 * lists have to be the same list: a name returned here that `classifyAttachment`
 * does not accept is a file refused for a reason nobody can read, and a name
 * accepted there but missing here is a text file the byte guess relabels as
 * `text/plain` — a `.csv` silently becoming a `.txt`.
 *
 * THIS IS NOT DEAD CODE, AND THE BRANCH IT GUARDS IS NOT REDUNDANT WITH THE
 * `namesNoFormat` CHECK FURTHER DOWN. Two review rounds have now called it
 * dead, so the refutation is written down here rather than rediscovered a
 * third time.
 *
 * It is REACHED by every text claim: nothing between the top of
 * `sniffMimeType` and its use filters those out. `bytes.length === 0` returns
 * first, and `sniffImageType` returns first, but a `.csv` claiming `text/csv`
 * is neither empty nor an image, so it arrives here. The test "recognized
 * claims win outright once no image signature matches" walks that path.
 *
 * It also CHANGES THE ANSWER, which is the half that looks redundant and is
 * not. The tempting reading is that `if (!namesNoFormat(normalizedClaim))
 * return normalizedClaim` below would return `text/plain` for a `text/plain`
 * claim anyway, so this branch merely arrives at the same place early. That
 * is true for bytes that ARE text and false for bytes that are not, and the
 * false case is the whole point: delete this branch and a stripped executable
 * claiming `text/plain` falls through to that line, is returned as
 * `text/plain`, and is stored and served as accepted text from this app's own
 * origin on the client's word alone. With the branch it becomes
 * `application/octet-stream` and is refused. The test "bytes that are not
 * UTF-8 at all, claimed text/plain, are not text" fails the moment this is
 * removed.
 */
const MIME_BY_LOWER_CLAIM = new Set<string>(ACCEPTED_TEXT_MIME);

function hasSignature(
  bytes: Uint8Array,
  signature: number[],
  offset = 0,
): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

function sniffImageType(bytes: Uint8Array): string | null {
  if (hasSignature(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (hasSignature(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (hasSignature(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (
    hasSignature(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    hasSignature(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : la signature d'un PDF.
 *
 * `%PDF-` au tout premier octet, et nulle part ailleurs. La norme tolère des octets avant l'en-tête
 * et certains lecteurs le cherchent dans le premier kilo-octet ; ici, non. Un fichier qui commence
 * par autre chose puis contient `%PDF-` plus loin est le polyglotte classique (une image, une page
 * HTML qui est aussi un PDF), et le servir sous un nom que ses premiers octets ne portent pas est
 * exactement ce que cette fonction existe pour empêcher. Le coût : un PDF rare, précédé d'octets
 * parasites, est refusé ; il suffit de l'enregistrer à nouveau.
 */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Exporté pour `extractPdfText`, qui revérifie avant d'analyser quoi que ce soit. */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  return hasSignature(bytes, PDF_SIGNATURE);
}

// TextDecoder in "fatal" mode throws on invalid UTF-8 instead of substituting
// U+FFFD, which is what lets the checks below tell "genuinely UTF-8 text"
// apart from "bytes that happen to decode without error but were never text."
// Every caller depends on that: `isUtf8Text`, which answers both the guess at
// the end of `sniffMimeType` and the corroboration of a text claim before it,
// and the reading of a transcript.
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Escouade (#742) : les caractères de contrôle qu'un texte ne porte pas. Tous ceux de C0, sauf la
 * tabulation, le saut de ligne, le retour chariot et le saut de page ; DEL ; et ceux de C1, que
 * Windows-1252 ne donne qu'aux cinq octets qu'il ne définit pas (0x81, 0x8D, 0x8F, 0x90, 0x9D).
 */
export const NOT_IN_TEXT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on cherche.
  /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/;

/**
 * Escouade (#957) : les mêmes, moins ceux qu'un vrai texte en UTF-8 porte. Un binaire dont les octets
 * forment de l'UTF-8 (l'en-tête d'un exécutable ELF) en a d'autres, à commencer par l'octet nul.
 *  - Ceux de C1 : un texte réencodé deux fois (« d’accord » devenu « dâ\u0080\u0099accord »), qui se
 *    lit encore, ou un saut de ligne d'ordinateur central (U+0085).
 *  - L'échappement (0x1B) : le journal d'un terminal, avec ses couleurs.
 *  - 0x1A en dernier caractère seulement : la fin de fichier que d'anciens logiciels écrivent.
 */
const NOT_IN_UTF8_TEXT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on cherche.
  /[\u0000-\u0008\u000b\u000e-\u0019\u001c-\u001f\u007f]|\u001a(?!$)/;

/** Escouade (#957) : la fin de fichier que d'anciens logiciels écrivent, en dernier caractère. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: c'est lui qu'on cherche.
const FIN_DE_FICHIER = /\u001a$/;

/**
 * Escouade (#957) : le début d'un fichier trop gros pour être joint comme un texte, ou le fichier
 * entier. `sniffMimeType` ne décode jamais plus que la limite d'un fichier texte : au-delà, le type
 * rendu ne vaut que pour ce début, et la route refuse le fichier sur sa taille.
 */
function textToJudge(bytes: Uint8Array): Uint8Array {
  return bytes.subarray(0, MAX_FILE_BYTES);
}

/** Du texte en UTF-8, sans caractère de contrôle (#957). `cut` : la fin peut couper un caractère. */
function isUtf8Text(bytes: Uint8Array, cut: boolean): boolean {
  try {
    const decoder = cut
      ? new TextDecoder("utf-8", { fatal: true })
      : strictUtf8Decoder;
    return !NOT_IN_UTF8_TEXT.test(decoder.decode(bytes, { stream: cut }));
  } catch {
    return false;
  }
}

/**
 * Escouade (#1048) : vérifier qu'il y a de la matière à citer, sans réécrire
 * les repères, les noms ou les mentions de passages manquants. Les heures
 * sont facultatives en VTT, la virgule sépare les millisecondes en SRT.
 * Une indication de position peut suivre la fin du passage.
 */
export const TIMING_LINE =
  /^(?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3}[ \t]+-->[ \t]+(?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3}(?:[ \t]|$)/;

/**
 * Un passage dure jusqu'à la ligne vide. Une nouvelle ligne de repères ne
 * compte jamais pour une parole. Une voix ou une mise en forme peut occuper
 * seule la première ligne, avec le texte sur les suivantes.
 *
 * Pour ce seul contrôle, écarter tous les invisibles de `cleanText`, même
 * les liants et sélecteurs qu'il garde dans certaines écritures. Les octets
 * stockés et le texte du tour ne subissent pas ce filtrage.
 */
function hasTimedText(text: string, type: string): boolean {
  let inPassage = false;
  let metadata = false;
  let possibleIndex = false;
  // Une ligne à la fois, sans matérialiser un tableau de toutes les lignes.
  for (const [, raw] of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    if (!raw.trim()) {
      if (possibleIndex) return true;
      inPassage = false;
      metadata = false;
      continue;
    }
    if (metadata) continue;
    const line = raw
      .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, "")
      .trim();
    if (
      !inPassage &&
      type === VTT_MIME &&
      /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(line)
    ) {
      metadata = true;
      continue;
    }
    if (TIMING_LINE.test(line)) {
      possibleIndex = false;
      inPassage = true;
      continue;
    }
    if (!inPassage) continue;
    // Si la ligne vide a été omise, le numéro du prochain passage SRT
    // précède immédiatement ses repères. Ailleurs, un nombre suffit.
    if (possibleIndex) return true;
    if (type === SRT_MIME && /^\d+$/.test(line)) {
      possibleIndex = true;
      continue;
    }
    // Exclure aussi le chevron ouvrant du corps d'une balise. Ainsi une
    // longue suite de « < » sans fermeture ne fait pas relire toute la ligne.
    const words = line.replace(
      /<[^<>]*>|\{\\[^{}]*\}|&(?:nbsp|lrm|rlm|zwnj|zwj|shy);/gi,
      "",
    );
    if (/[^\s\p{M}]/u.test(words)) return true;
  }
  return possibleIndex;
}

/**
 * Escouade (#1683) : une transcription se décode comme tout texte annoncé (#742), en UTF-8, ou en
 * Windows-1252 quand son premier caractère hors ASCII n'est pas de l'UTF-8 : un SRT d'un ancien
 * logiciel de sous-titres, ou corrigé dans un ancien Bloc-notes. Le tour la décode par la même règle
 * et le dit au modèle (`attachment-parts.ts`), et **Relire** aussi (`shared/codage-texte.ts`, #1618).
 * Un fichier dont ce caractère est de l'UTF-8 et qu'un octet plus loin rend invalide reste refusé,
 * comme un fichier qui porte un caractère de contrôle (`NOT_IN_TEXT`).
 *
 * Escouade (#1685) : ou en UTF-16, quand il commence par sa marque d'ordre (`utf16Text`).
 */
function transcriptText(bytes: Uint8Array): string | null {
  if (codageUtf16(bytes)) return utf16Text(bytes);
  try {
    return strictUtf8Decoder.decode(bytes);
  } catch {
    const decoded = decodeTextFile(bytes);
    return decoded.kind === "text" && decoded.encoding === "windows-1252"
      ? decoded.text
      : null;
  }
}

function isTranscript(bytes: Uint8Array, type: string): boolean {
  const text = transcriptText(bytes);
  if (text === null || NOT_IN_TEXT.test(text)) return false;
  if (type === VTT_MIME && !/^WEBVTT(?:[ \t]|[\r\n])/.test(text)) return false;
  return hasTimedText(text, type);
}

/**
 * Escouade (#742) : un texte en Windows-1252 (« ANSI »), comme en exporte Excel sous Windows dans
 * son format « CSV (séparateur : point-virgule) ». Le codage se décide par la règle des connecteurs
 * de fichiers (`decodeTextFile`, #654) : au premier caractère hors ASCII, s'il n'est pas de l'UTF-8.
 * Un fichier dont ce caractère est de l'UTF-8 et qu'un octet plus loin rend invalide n'en est pas :
 * il reste refusé, comme avant.
 *
 * Windows-1252 donne un caractère à presque chaque octet : sans autre garde, n'importe quels octets
 * passeraient pour du texte sous une annonce de texte, et la vérification de cette annonce (plus
 * bas, `sniffMimeType`) ne vaudrait plus rien. Le texte décodé ne doit donc porter aucun caractère
 * de contrôle (`NOT_IN_TEXT`) : un exécutable ou des octets chiffrés en ont presque toujours, à
 * commencer par l'octet nul, et un export de tableur jamais. Un fichier en UTF-16 sans marque
 * d'ordre aussi, dont chaque caractère ASCII a son octet nul : il reste refusé.
 */
function isWindows1252Text(bytes: Uint8Array): boolean {
  const decoded = decodeTextFile(bytes);
  return (
    decoded.kind === "text" &&
    decoded.encoding === "windows-1252" &&
    !NOT_IN_TEXT.test(decoded.text.replace(FIN_DE_FICHIER, ""))
  );
}

/**
 * Escouade (#1685) : les caractères qu'un texte UTF-16 ne porte pas, une fois décodé : ceux qu'aucune
 * version d'Unicode n'attribue (`Cn`) et ceux d'usage privé (`Co`). Des octets quelconques derrière
 * une marque d'ordre en donnent presque toujours.
 */
const NOT_IN_UTF16_TEXT = /[\p{Cn}\p{Co}]/u;

/**
 * Escouade (#1685) : le texte d'un fichier en UTF-16 qui commence par sa marque d'ordre
 * (`codageUtf16`, la règle du navigateur et du tour), ou `null` s'il n'en est pas un.
 *
 * La marque rend le codage certain, mais deux octets ne prouvent pas un texte : tout fichier peut
 * commencer par `FF FE`. Le décodage est donc strict (un octet en trop, une moitié de paire de
 * substitution : refusé), et le texte décodé ne doit porter ni caractère de contrôle (`NOT_IN_TEXT`),
 * ni caractère non attribué ou d'usage privé (`NOT_IN_UTF16_TEXT`), et doit avoir au moins un blanc
 * (espace, tabulation ou fin de ligne), comme tout texte qu'une personne écrit. Un fichier sans
 * marque d'ordre n'est jamais lu en UTF-16. `cut` (#957) : la fin peut couper un caractère.
 */
function utf16Text(bytes: Uint8Array, cut = false): string | null {
  const encoding = codageUtf16(bytes);
  if (encoding === null) return null;
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes, {
      stream: cut,
    });
  } catch {
    return null;
  }
  if (NOT_IN_TEXT.test(text) || NOT_IN_UTF16_TEXT.test(text)) return null;
  return /[ \t\r\n]/.test(text) ? text : null;
}

/**
 * A file's `type` field is whatever the uploading client said it was, and
 * this app turns around and serves that string back as the `Content-Type`
 * header on its own origin. This function *resolves* that claim rather than
 * trusting it, but how much the bytes can settle differs sharply between the
 * two families of type this app accepts, and it is worth being exact about
 * which is which.
 *
 * For the four ACCEPTED IMAGE types the bytes decide outright. Each one has a
 * magic number in `sniffImageType`, so the bytes name the format, and the
 * claim is only ever a tie-breaker that the bytes can overrule — a JPEG
 * claiming `image/png` comes back `image/jpeg`.
 *
 * For the ordinary ACCEPTED TEXT types the bytes decide much less. There is no
 * signature that distinguishes Markdown from CSV from JSON from prose; every
 * one of them is just UTF-8. So the bytes can only answer whether the file is
 * text AT ALL, never which text format it is, and the format that comes back
 * is the CLIENT'S CLAIM — corroborated by the UTF-8 check, but not verified.
 * A `.csv` uploaded as `text/markdown` is stored and served as Markdown, and
 * nothing here can tell. What the corroboration buys is narrower than
 * verification and still worth having: bytes that are not text cannot wear a
 * text name, so a binary blob can no longer be stored and served as
 * `text/plain` on this origin just by saying so.
 *
 * The corroboration is real content or nothing: a zero-byte file is refused
 * outright, because "these bytes decode as UTF-8" is trivially true of no
 * bytes and would otherwise wave an empty file through as accepted text.
 *
 * A claim that names nothing (blank, or a generic
 * "I don't know what this is" like `application/octet-stream`) is
 * discarded and the bytes are sniffed instead. But a claim that names a
 * specific format — `image/svg+xml`, `text/html` — comes back by name on
 * purpose, even though it is not verified against the bytes, because the
 * caller needs that name to refuse it (an inline SVG is valid UTF-8 text,
 * and laundering it into `text/plain` here would erase the one signal
 * that lets the caller block it). Identifying a format is not the same as
 * authorizing it: the caller MUST run this function's result through
 * `classifyAttachment` before anything is stored or served.
 *
 * The exceptions to "a specific claim comes back by name" are the
 * claims naming a type this app ACCEPTS. Naming a format the caller will
 * refuse is harmless; naming one it will store and serve is not, so those
 * names have to be earned from the bytes rather than asserted — the
 * four image names in full, from a signature, and the ordinary text names as far
 * as bytes can go, from the UTF-8 check. Those two lists are
 * `ACCEPTED_IMAGE_MIME`, imported from `shared/attachments.ts` because the
 * composer screens against the same one, and `MIME_BY_LOWER_CLAIM`, at the top
 * of this file.
 *
 * Escouade (#957) : un texte en UTF-8 ne porte pas non plus de caractère de contrôle, et au plus
 * `MAX_FILE_BYTES` octets sont décodés. Un type de texte rendu pour un fichier plus gros n'a été
 * vérifié que sur son début : l'appelant doit appliquer cette limite, comme la route. Une transcription,
 * elle, est décodée en entier : la route vérifie sa taille avant.
 *
 * Escouade (#742) : le contrôle des quatre types texte accepte aussi un texte
 * en Windows-1252 sans caractère de contrôle (`isWindows1252Text`).
 * Escouade (#1048) : les transcriptions exigent de l'UTF-8 sans caractère
 * de contrôle binaire et un passage horodaté (`isTranscript`).
 */
export function sniffMimeType(bytes: Uint8Array, claimed: string): string {
  /*
   * A file with no bytes corroborates nothing, and every accepted answer
   * below is earned from content: an image signature, or bytes that decode
   * as UTF-8. The second of those is trivially true of an empty file —
   * an empty string decodes without error — so without this line an
   * empty upload came back `text/plain` and was stored and served as an
   * accepted text attachment, whether it claimed a text type or claimed
   * nothing at all. Refused once here rather than in each branch, so no
   * later path can hand back an accepted name for a file that isn't there.
   */
  if (bytes.length === 0) return "application/octet-stream";

  const sniffedImage = sniffImageType(bytes);
  if (sniffedImage) return sniffedImage;

  /*
   * Fork Escouade : la signature d'un PDF décide, comme celle d'une image, avant tout ce que dit le
   * client. Placée AVANT la branche des types texte, parce qu'un PDF tout en ASCII est de l'UTF-8
   * valide : annoncé `text/plain`, il serait rangé comme texte et lu brut, objets et flux compris,
   * au lieu d'être analysé.
   */
  if (hasPdfSignature(bytes)) return ACCEPTED_PDF_MIME;

  /*
   * `mediaTypeOf`, NOT A LOCAL COPY OF WHAT IT DOES.
   *
   * This line used to be `claimed.toLowerCase().split(";")[0].trim()` —
   * character for character the body of `mediaTypeOf`, and the two stayed in
   * agreement only by coincidence. `shared/attachments.ts` calls that form
   * "THE ONLY FORM ANYTHING HERE COMPARES" and its doc names this function as
   * a caller that "already normalises the same two ways", which was a claim
   * about a duplicate rather than a reference to the original.
   *
   * The cost of the duplicate is the drift the shared file exists to prevent.
   * RFC 2045 also allows quoted parameters and whitespace before the `;`, so
   * if `mediaTypeOf` ever grows a third step the composer would start reading
   * a file one way and this server another — one side taking a file the other
   * turns away, which is exactly the failure the top-of-file note describes.
   *
   * `namesNoFormat` below normalises again internally. That is deliberate
   * redundancy, not waste: it is exported for callers holding a raw claim, so
   * it cannot assume it has been through here first, and the operation is
   * idempotent.
   */
  const normalizedClaim = mediaTypeOf(claimed);

  const judged = textToJudge(bytes);
  const cut = judged.length < bytes.length;

  if (normalizedClaim === VTT_MIME || normalizedClaim === SRT_MIME) {
    return isTranscript(bytes, normalizedClaim)
      ? normalizedClaim
      : "application/octet-stream";
  }

  /*
   * A text claim this app accepts is corroborated the only way text can be:
   * the bytes are asked whether this is text at all, not which text format
   * it is, because no signature tells Markdown from CSV from JSON. So the
   * claim survives the check rather than being replaced by it.
   *
   * Unverified is not the same as untested. Before this check, `text/plain`
   * was returned on the client's word alone, which meant any bytes at all —
   * a stripped executable, an encrypted blob — could be stored and served
   * from this origin under a text name simply by claiming one. Bytes that
   * are not text now fail here.
   *
   * The failure drops to the generic "just bytes" type, which
   * `classifyAttachment` refuses, exactly as the accepted-image branch below
   * does and for the same reason: falling through to the guesses further
   * down would let a refused claim try its luck under a different name.
   *
   * Escouade (#742) : un texte annoncé se reconnaît aussi en Windows-1252, le
   * codage des exports « ANSI » d'Excel et de bien des logiciels de gestion,
   * à la condition qu'il ne porte aucun caractère de contrôle
   * (`isWindows1252Text`). Ses octets sont rangés tels quels, et le tour les
   * décode par la même règle, en le disant au modèle (`attachment-parts.ts`).
   * Un fichier sans annonce de texte, plus bas, reste reconnu à l'UTF-8 seul,
   * sans caractère de contrôle lui non plus (#957).
   */
  if (MIME_BY_LOWER_CLAIM.has(normalizedClaim)) {
    return isUtf8Text(judged, cut) ||
      isWindows1252Text(judged) ||
      utf16Text(judged, cut) !== null
      ? normalizedClaim
      : "application/octet-stream";
  }

  /*
   * An image claim this app accepts is the one claim the bytes have to
   * corroborate. `sniffImageType` knows a signature for every member of
   * `ACCEPTED_IMAGE_MIME`, so reaching this line with such a claim means
   * the bytes are NOT that image — and returning the name anyway is what
   * let arbitrary bytes (an SVG, most of all) be labelled `image/png` and
   * come back as an accepted image. The SVG refusal in
   * `shared/attachments.ts` is keyed on this function's answer, so a claim
   * that is never checked is a refusal that can be renamed around.
   *
   * The claim is dropped for the generic "just bytes" type, which
   * `classifyAttachment` refuses, rather than falling through to the
   * UTF-8 guess below — an SVG decodes as valid UTF-8, and turning it into
   * `text/plain` would store and serve the very file that was being
   * smuggled, just under a different label.
   *
   * Only the ACCEPTED names are dropped. An image claim this app does not
   * accept (`image/svg+xml`, `image/heic`) still comes back verbatim below,
   * because the caller refuses it by name and that name is what makes the
   * refusal say something useful. The coupling runs one way: adding a type
   * to `ACCEPTED_IMAGE_MIME` without adding its signature to
   * `sniffImageType` refuses every file of that type outright — a loud
   * failure, which is the right direction for this to break in.
   */
  if ((ACCEPTED_IMAGE_MIME as readonly string[]).includes(normalizedClaim)) {
    return "application/octet-stream";
  }

  /*
   * Fork Escouade : même règle pour un PDF. La signature a été cherchée plus haut ; arriver ici avec
   * `application/pdf` veut dire que les octets ne sont pas un PDF. Rendre le nom tel quel le ferait
   * passer pour un PDF accepté (la branche `namesNoFormat` juste en dessous rend un type nommé sans
   * le vérifier), et c'est le type usurpé que `server/tests/pdf-attachments.test.ts` essaie.
   */
  if (normalizedClaim === ACCEPTED_PDF_MIME) {
    return "application/octet-stream";
  }

  /*
   * Escouade (#571) : un document Word ou OpenDocument se dit par son type, et ses octets doivent
   * être ceux d'une archive ZIP (`PK\x03\x04` au premier octet). Les octets ne peuvent pas en dire
   * plus ici : DOCX, XLSX, ODT, EPUB et un simple `.zip` commencent tous ainsi. Le type gardé n'est
   * donc qu'un candidat : la route le fait lire (`extractOfficeText`), dans un processus à part, et
   * range le format que la lecture a trouvé dans l'archive, ou refuse. Sans signature ZIP, le type
   * annoncé est écarté, comme celui d'un PDF ou d'une image qui n'en a pas les octets, et la route
   * le refuse en le disant.
   */
  if ((ACCEPTED_OFFICE_MIME as readonly string[]).includes(normalizedClaim)) {
    return hasZipSignature(bytes)
      ? normalizedClaim
      : "application/octet-stream";
  }

  // A claim shaped like a real MIME type (e.g. "image/svg+xml") names a
  // specific format the caller may need to refuse by name — an inline SVG
  // is valid UTF-8 text, but laundering it into "text/plain" here would
  // erase the one signal ("this claims to be SVG") the caller needs to
  // block it. A claim that names nothing (blank, not shaped like a MIME
  // type, or a generic placeholder such as "application/octet-stream")
  // falls through to content-guessing instead. `namesNoFormat` is that
  // question, and it lives in `shared/attachments.ts` because the composer
  // asks the identical one before it refuses a pick: a list kept twice is a
  // list that drifts, and the drift here is a file one side takes and the
  // other turns away.
  if (!namesNoFormat(normalizedClaim)) {
    return normalizedClaim;
  }

  if (isUtf8Text(judged, cut)) return "text/plain";

  /*
   * Neither an image signature, a trusted claim, nor guessable UTF-8 text.
   *
   * THE CLAIM IS NOT HANDED BACK HERE, AND THE REASON IS THE LINE ABOVE THIS
   * BLOCK RATHER THAN ANYTHING ABOUT THESE BYTES. The only way to reach this
   * line is for `namesNoFormat` to have already judged the claim to name no
   * format — blank, not shaped like a MIME type, or one of the generic
   * placeholders. Returning it would be returning a non-answer under the
   * pretence that it is a media type.
   *
   * That mattered because this function's answer is read aloud. `attachments.ts`
   * builds `'x.bin' is not a file type this app can read (<answer>).` from it,
   * and a browser that claimed nothing at all made `normalizedClaim` the empty
   * string — so the sentence came out `... can read ().`, a parenthetical that
   * names nothing because there was nothing to name. The generic sentence it
   * was meant to improve on was better than that.
   *
   * `application/octet-stream` is the name this file already uses for "these
   * are just bytes" in three other places (the empty file above, the
   * uncorroborated text claim, the uncorroborated image claim), so the caller
   * sees one name for one situation rather than a different spelling of "I
   * don't know" for each browser — `application/unknown` and
   * `binary/octet-stream` reach here too, and used to produce three different
   * refusals for the same unreadable file.
   *
   * REJECTED: leaving this alone and having `attachments.ts` drop the
   * parenthetical when the string is empty. That puts the repair in the caller
   * and leaves the hole here for the next caller to fall into, and this
   * function's contract is better stated as "always returns a media type" than
   * as "returns a media type, or sometimes not, mind how you print it".
   *
   * A claim that DOES name a format never reaches this line — it returned
   * verbatim above, which is what keeps `image/svg+xml` and `text/html`
   * refusable by name.
   */
  return "application/octet-stream";
}
