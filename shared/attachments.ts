/**
 * What may be attached to a message, and how much of it.
 *
 * One declaration read from both sides, the same as `routine-firing.ts`: the composer refuses a
 * file before uploading it and the server refuses it again on arrival, and those two refusals have
 * to agree. A limit written twice is a limit that drifts, and the drift shows up as a file the
 * composer accepted and the server threw away with no explanation.
 */

export const MAX_ATTACHMENTS_PER_MESSAGE = 8;

/**
 * A hard ceiling, not a downscaling threshold: nothing in this path resizes
 * or re-encodes an image, so a file under this limit is stored and sent
 * whole. `resolvePart` (`server/src/channels/attachment-parts.ts`) then
 * base64-encodes those bytes into a single content part, which runs about
 * 4/3 the byte size — a file at this ceiling becomes a part of roughly
 * 10.7 MB.
 *
 * This deployment only ever targets `openai` (`tenant-package.ts` refuses
 * to load a package whose `model.provider` is anything else), and OpenAI's
 * vision input limit is 20 MB per image. 8 MB was chosen, not the 15 MB
 * that would sit exactly at that line, because it is the encoded form that
 * has to fit under the provider's number, not the stored one, and because
 * it is not certain from that number alone which side of the encoding it
 * was measured on — so this sits at roughly half of it either way.
 *
 * Downscaling is deliberately not built yet: a file over this ceiling is
 * refused at pick time rather than shrunk, and building the shrink step is
 * a known follow-up, not something this constant can stand in for.
 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * How large a text file may be UPLOADED. Not how much of it the model reads.
 *
 * Text files are not downscaled, so this is a hard refusal like `MAX_IMAGE_BYTES`.
 *
 * THIS IS NOT THE LIMIT THAT DECIDES WHAT REACHES THE MODEL, AND THE TWO NUMBERS ARE FAR APART.
 * `MAX_EXTRACTED_CHARACTERS` below is 120,000, and this is 1,048,576. A file accepted at this
 * ceiling is stored whole and then handed to the model as its first 120,000 characters — for
 * ASCII-ish text, where a byte is a character, roughly its first EIGHTH, with about 89% cut. Text
 * in a script that costs several bytes per character loses proportionally less, because the
 * ceilings are counted in different units, but a file anywhere near this size is cut.
 *
 * The two are deliberately different numbers because they bound different things, and neither can
 * stand in for the other:
 *
 *   - this one bounds what is UPLOADED, STORED and SERVED — bandwidth, disk, and the size of the
 *     response `/api/attachments/:id` has to produce;
 *   - `MAX_EXTRACTED_CHARACTERS` bounds what one attachment may spend of a shared CONTEXT WINDOW,
 *     which is a budget split with the conversation and with up to seven other attachments.
 *
 * REJECTED: lowering this to 120,000 so the two agree. It would refuse files the app can already
 * do something useful with — the first 120,000 characters of a large CSV usually answers the
 * question that was asked of it — and would trade a partial read for no read at all.
 *
 * REJECTED: raising `MAX_EXTRACTED_CHARACTERS` to match this. A megabyte of text is a few hundred
 * thousand tokens, which is the context window this deployment targets spent entirely on one
 * attachment. That is the outcome that constant exists to prevent.
 *
 * So the gap stays, and what it costs is stated here rather than left for somebody to derive by
 * dividing one constant by the other. What is NOT yet resolved is that the person who uploads the
 * file is not told — see `MAX_EXTRACTED_CHARACTERS`.
 */
export const MAX_FILE_BYTES = 1024 * 1024;

/**
 * How much extracted text may reach the model from one file.
 *
 * The real limit on a text attachment is tokens, not bytes: a one-megabyte file is a few hundred
 * thousand tokens and would fill the window on its own. 120,000 characters is roughly 30,000
 * tokens, which every model this deployment targets can hold alongside a conversation. Text past
 * this point is cut and the part says so, rather than being silently dropped.
 *
 * THE PART SAYS SO TO THE MODEL. NOBODY SAYS SO TO THE PERSON WHO ATTACHED THE FILE.
 *
 * `extractDocumentText` (`server/src/channels/attachment-parts.ts`) appends
 * `[attachment truncated at 120000 characters]` to what it sends, so the model is never left
 * answering questions about a file it read only part of without knowing. That is half the promise.
 * The other half is not kept: this ceiling is 120,000 while `MAX_FILE_BYTES` above is 1,048,576, so
 * a 1 MB CSV is accepted at pick time, uploaded whole, shown as a `1.0MB` tile — and then read by
 * the model as roughly its first eighth, with nothing anywhere in the UI saying so. Somebody who
 * asks "how many rows have status=failed" gets a confident answer about the part that fit.
 *
 * That is a real gap and it is recorded rather than fixed here, because the fix is a composer
 * change and this file is only where the number lives. What the composer needs is already exported:
 * a file whose SIZE IN BYTES exceeds this constant may be truncated, and one at or under it cannot
 * be. That direction is exact rather than approximate — UTF-8 spends at least one byte per code
 * point, so a file of N bytes can never decode to more than N characters — which makes
 * `file.size > MAX_EXTRACTED_CHARACTERS` a warning that never fires on a file that will arrive
 * whole. It is deliberately a "may", since the same byte count is fewer characters in any script
 * that costs more than a byte each.
 */
export const MAX_EXTRACTED_CHARACTERS = 120_000;

/**
 * Whether a file of this many BYTES may reach the model truncated.
 *
 * Exact in the safe direction: UTF-8 decodes N bytes to at most N characters,
 * so `size <= MAX_EXTRACTED_CHARACTERS` cannot be cut, and `size > ...` may be
 * (fewer characters for multi-byte scripts, hence "may"). Callers show a
 * warning, never a refusal — the server still accepts and reads the prefix.
 *
 * Fork Escouade : ne vaut que pour un fichier TEXTE. Le texte d'un PDF est compressé, si bien qu'un
 * PDF de 100 Ko peut donner plus de 120 000 caractères, et un PDF de 8 Mo fait d'images aucun. Le
 * composeur ne pose donc pas cet avertissement sur un PDF ; la coupe d'un PDF est dite au modèle par
 * `extractPdfText`, qui sait où il s'est arrêté.
 */
export function mayBeTruncatedForModel(sizeBytes: number): boolean {
  return sizeBytes > MAX_EXTRACTED_CHARACTERS;
}

/**
 * `image/svg+xml` is deliberately absent.
 *
 * An SVG is an image and can also carry script. Served inline from this app's own origin, one
 * pasted into a channel is stored XSS against everybody in it. Nobody pastes an SVG expecting a
 * model to read it, so it is refused at the door rather than sanitised.
 */
export const ACCEPTED_IMAGE_MIME = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

/** Escouade (#1048) : les transcriptions jointes suivent le chemin des fichiers texte. */
export const VTT_MIME = "text/vtt";
export const SRT_MIME = "application/x-subrip";

export const ACCEPTED_TEXT_MIME = [
  VTT_MIME,
  SRT_MIME,
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

/*
 * Ajout du fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : les PDF.
 *
 * Le type annoncé ne suffit jamais : le serveur ne range un fichier sous ce type que si ses
 * premiers octets sont `%PDF-` (`sniffMimeType`, `server/src/channels/attachment-mime.ts`). Le texte
 * en est extrait dans le conteneur, hors du processus du serveur, par `extractPdfText`
 * (`server/src/documents/pdf-text.ts`), qui porte les autres limites : pages, délai, mémoire.
 */
export const ACCEPTED_PDF_MIME = "application/pdf";

/**
 * Taille maximale d'un PDF joint : 8 Mo, la même que celle d'une image.
 *
 * Un PDF qui a une couche texte dépasse rarement cette taille, même long de quelques centaines de
 * pages : ce qui le grossit, ce sont les images, dont on ne lit rien. Un PDF scanné, plus lourd, est
 * de toute façon refusé, puisqu'il n'a pas de texte.
 *
 * ÉGALE À `MAX_IMAGE_BYTES`, ET PAS PLUS GRANDE, à dessein. Toutes les portes de l'envoi se règlent
 * sur la plus grande des limites, et c'est aujourd'hui celle des images : le plafond du corps de la
 * requête (`UPLOAD_BODY_LIMIT_BYTES`, `server/src/app.ts`), le `maxSize` du composeur, la limite
 * lâche d'un fichier dont le navigateur ne dit pas le type (`picked-files.ts`), et la borne des
 * octets en attente d'envoi (32 x 8 Mo). Monter cette valeur au-dessus demande de changer ces quatre
 * endroits ensemble ; `shared/attachments.test.ts` échoue si on ne le fait qu'ici.
 */
export const MAX_PDF_BYTES = 8 * 1024 * 1024;

/**
 * Escouade (#108) : les pages d'un PDF scanné que l'OCR lit au plus, les premières. Au-delà, elles ne
 * sont ni lues ni facturées (`OCR_LIMITS.maxPages`, `server/src/documents/pdf-ocr.ts`). Ici parce
 * que la phrase d'un PDF que l'OCR ne reçoit pas (`attachment.pdf_ocr_not_sent`) conseille des
 * fichiers de cette longueur, et que `pdf-text.ts` ne peut pas importer `pdf-ocr.ts`, qui l'importe.
 */
export const MAX_OCR_PAGES = 30;

/*
 * Ajout du fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting, #571) : les documents de
 * traitement de texte, Word (`.docx`) et OpenDocument (`.odt`), les classeurs, Excel (`.xlsx`)
 * et OpenDocument (`.ods`), et les présentations, PowerPoint (`.pptx`) et OpenDocument (`.odp`,
 * #1407).
 *
 * Comme pour un PDF, le type annoncé ne suffit pas : le serveur ne range un fichier sous l'un de ces
 * types que si ses premiers octets sont ceux d'une archive ZIP (`sniffMimeType`), puis que sa
 * lecture, dans un processus à part (`server/src/documents/office-text.ts`), y trouve un document de
 * ce format. C'est le format trouvé dans l'archive qui est rangé, pas celui qu'annonçait le nom.
 */
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const ODT_MIME = "application/vnd.oasis.opendocument.text";
/** Escouade (#571, tableur) : les classeurs, Excel (`.xlsx`) et OpenDocument (`.ods`). */
export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";
/** Escouade (#1407) : les présentations, PowerPoint (`.pptx`) et OpenDocument (`.odp`). */
export const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const ODP_MIME = "application/vnd.oasis.opendocument.presentation";

export const ACCEPTED_OFFICE_MIME = [
  DOCX_MIME,
  ODT_MIME,
  XLSX_MIME,
  ODS_MIME,
  PPTX_MIME,
  ODP_MIME,
] as const;

/**
 * Taille maximale d'un document de bureau joint : 8 Mo, celle d'un PDF et d'une image, pour la même
 * raison (voir {@link MAX_PDF_BYTES}) : toutes les portes de l'envoi se règlent sur la plus grande.
 * Ce qui grossit un document Word, ce sont ses images, dont rien n'est lu.
 */
export const MAX_OFFICE_BYTES = 8 * 1024 * 1024;

/**
 * THE MEDIA TYPE ON ITS OWN: LOWER CASE, PARAMETERS GONE — AND THE ONLY FORM ANYTHING HERE COMPARES.
 *
 * A `File`'s type is whatever produced it. Bun's constructor appends `;charset=utf-8` to
 * `text/plain` and `application/json`, and a browser does the same for some clipboard entries; RFC
 * 2045 makes the type case-insensitive besides, and while `new File(...)` ASCII-lower-cases what it
 * is given, a `File` this app never built — one off a drop or a clipboard — carries whatever its
 * source wrote. `sniffMimeType` already normalises the same two ways before handing its answer to
 * `classifyAttachment`.
 *
 * Exported because the composer needs the identical normalisation for a different reason: the SDK's
 * own `accept` check is a case-sensitive `file.type === filter`, so anything handed to it has to
 * have been through here first or the two gates disagree about the same file.
 */
export function mediaTypeOf(mimeType: string): string {
  return mimeType.toLowerCase().split(";")[0].trim();
}

/**
 * CLAIMS THAT NAME NO FORMAT AT ALL, AND THE ONE COPY OF THAT LIST.
 *
 * A browser sends one of these for a file it has no mapping for — a `.txt` dragged out of an
 * editor, anything with an unfamiliar extension. Both sides have to treat them the same way and for
 * a while did not: `sniffMimeType` discards such a claim and reads the bytes, so the server accepts
 * the text file behind it, while the composer screened the claim alone and refused the same file at
 * pick time. That is the drift the note at the top of this file exists to prevent, so the list lives
 * here and `attachment-mime.ts` reads it from here rather than keeping its own.
 *
 * A blank claim, and anything not shaped like a MIME type, names nothing by the same reasoning.
 */
const MIME_NAMES_NOTHING: ReadonlySet<string> = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/force-download",
]);

export function namesNoFormat(mimeType: string): boolean {
  const mediaType = mediaTypeOf(mimeType);
  return !mediaType.includes("/") || MIME_NAMES_NOTHING.has(mediaType);
}

/**
 * Le poste peut annoncer un texte simple ou ne pas connaître le type d'un export.
 * Un nom seul ne remplace jamais un autre format déclaré, tel que HTML ou SVG.
 * Le serveur vérifie ensuite les octets, même pour les deux types reconnus.
 */
export function transcriptMimeType(claimed: string, name: string) {
  const type = mediaTypeOf(claimed);
  if (type === VTT_MIME || type === SRT_MIME) return type;
  if (/\.srt$/i.test(name) && (type === "text/srt" || type === "text/x-srt"))
    return SRT_MIME;
  if (type !== "text/plain" && !namesNoFormat(type)) return undefined;
  if (/\.vtt$/i.test(name)) return VTT_MIME;
  if (/\.srt$/i.test(name)) return SRT_MIME;
  return undefined;
}

/**
 * Escouade (#1758) : les extensions d'un enregistrement audio ou vidéo, lues seulement quand le
 * poste n'a pas annoncé de format.
 */
const EXTENSION_ENREGISTREMENT =
  /\.(?:mp3|m4a|wav|ogg|oga|opus|weba|webm|aac|flac|wma|amr|mp4|m4v|mov|mkv|avi|3gp)$/i;

/**
 * Escouade (#1758) : un enregistrement audio ou vidéo, à son type annoncé (`audio/*`, `video/*`) ou,
 * quand le poste n'en annonce aucun, à son nom. Il n'est pas transcrit : la zone de saisie et la route
 * d'envoi le refusent avec la même phrase (`attachment.recording_refused`), qui dit de joindre sa
 * transcription.
 *
 * `video/mp2t` n'en est pas un : c'est le type qu'un poste donne à un fichier `.ts` de TypeScript.
 */
export function estEnregistrement(claimed: string, name: string): boolean {
  const type = mediaTypeOf(claimed);
  if (type === "video/mp2t") return false;
  if (type.startsWith("audio/") || type.startsWith("video/")) return true;
  return namesNoFormat(type) && EXTENSION_ENREGISTREMENT.test(name);
}

/**
 * Escouade (#2025) : un courriel enregistré (`.eml`, `.msg` d'Outlook), à son type annoncé ou, quand le
 * poste n'en annonce aucun, à son nom. Il n'est pas lu : son corps est souvent encodé, et un `.msg` a la
 * signature d'un ancien document Word. La zone de saisie et la route d'envoi le refusent avec la même
 * phrase (`attachment.email_refused`).
 */
export function estCourriel(claimed: string, name: string): boolean {
  const type = mediaTypeOf(claimed);
  if (type === "message/rfc822" || type === "application/vnd.ms-outlook")
    return true;
  return namesNoFormat(type) && /\.(?:eml|msg)$/i.test(name);
}

/** Escouade (#1518) : le type d'un fichier Markdown, sous le nom que le dépôt range et compare. */
export const MARKDOWN_MIME = "text/markdown";

/**
 * Escouade (#1518) : l'ancien nom du type Markdown, d'avant son enregistrement (RFC 7763). Des
 * éditeurs et des bases de types l'inscrivent encore pour `.md`, et un navigateur qui demande au
 * système le reprend : l'export Markdown de Transcripts était alors refusé à la sélection.
 *
 * Ce nom se TRADUIT en `text/markdown` à deux portes, la zone de saisie (`picked-files.ts`) et
 * l'annonce de la route d'envoi (`uploadClaim`, `server/src/channels/attachment-mime.ts`), et
 * nulle part ailleurs. `classifyAttachment` ne l'accepte pas : `sniffMimeType` rend sous son propre
 * nom, sans contrôle des octets, un type qu'il ne connaît pas, et l'accepter là rangerait comme texte
 * des octets que personne n'a lus. Traduit à l'annonce, il passe le contrôle de tout texte annoncé.
 */
const MARKDOWN_OLD_NAMES: ReadonlySet<string> = new Set(["text/x-markdown"]);

export function markdownUnderOldName(claimed: string | undefined): boolean {
  return MARKDOWN_OLD_NAMES.has(mediaTypeOf(claimed ?? ""));
}

/** Escouade (#571) : les types d'une archive ZIP, qu'un poste donne aussi à un document ou un classeur. */
const ZIP_MIME: ReadonlySet<string> = new Set([
  "application/zip",
  "application/x-zip",
  "application/x-zip-compressed",
]);

/**
 * Escouade (#571) : un document, un classeur ou une présentation (#1407), Word, Excel, PowerPoint ou
 * OpenDocument, que le poste n'a pas su typer. Un poste qui n'associe aucun type à `.docx`, `.odt`,
 * `.xlsx`, `.ods`, `.pptx` ou `.odp` (Windows sans Office,
 * par exemple) l'envoie sans type, avec
 * un type qui ne dit rien, ou comme une simple archive ZIP. Son nom suffit alors à le faire LIRE, pas
 * à le faire accepter : le serveur exige encore la signature ZIP, et c'est la lecture, dans un
 * processus à part, qui dit si l'archive est un document et lequel. Un type qui nomme un autre format
 * (`image/png`) n'est pas couvert : il est refusé comme ce qu'il dit être.
 */
export function mayBeUntypedOffice(mimeType: string, name: string): boolean {
  return (
    /\.(?:docx|odt|xlsx|ods|pptx|odp)$/i.test(name) &&
    (namesNoFormat(mimeType) || ZIP_MIME.has(mediaTypeOf(mimeType)))
  );
}

/*
 * Ajout du fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting, #654, #742) : un `.csv`
 * ou un `.txt` qu'un poste Windows type classeur Excel ancien.
 */

/**
 * Escouade (#654) : les types d'un classeur Excel ancien qu'un poste Windows où Excel est installé
 * peut donner à un `.csv`. Excel inscrit ce type pour `.csv` dans le registre de Windows, et un
 * navigateur qui demande au système le reprend : Firefox jusqu'à sa version 152 (bug 2038901 de
 * Mozilla), pas Chrome ni Edge depuis leur version 100 (crbug 139105). Celui que OneDrive et
 * SharePoint donnent vraiment n'a pas été relevé sur un vrai compte.
 */
const LEGACY_EXCEL_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.ms-excel",
  "application/x-msexcel",
]);

/**
 * Escouade (#654) : un fichier nommé `.csv` ou `.txt` que son type annoncé dit classeur Excel
 * ancien. Le nom l'emporte alors sur le type : le fichier se lit comme un texte, au lieu d'être
 * refusé comme un `.xls` (`claimsToBeLegacyOffice`) ou comme un type qui n'est pas du texte. Son
 * contenu décide ensuite : un classeur binaire, même renommé, n'est pas lu. Un `.xls`, lui, reste
 * refusé sur son nom.
 *
 * Escouade (#742) : la règle commune des connecteurs de fichiers (`readLines`,
 * `server/src/plugins/text-lines.ts`) et des pièces jointes. La zone de saisie (`picked-files.ts`)
 * laisse passer un tel fichier sans lire ses octets, et le serveur tranche à l'envoi, sur ses octets
 * (`uploadClaim`, `server/src/channels/attachment-mime.ts`).
 */
export function textFileUnderExcelType(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    LEGACY_EXCEL_TYPES.has(mediaTypeOf(claimedType ?? "")) &&
    /\.(?:csv|txt)$/i.test(name)
  );
}

export type AttachmentKind =
  | "image"
  | "text"
  | "pdf"
  /**
   * Escouade (#571) : un document, un classeur ou une présentation (#1407), Word, Excel, PowerPoint ou
   * OpenDocument, dont le serveur extrait le texte.
   */
  | "office"
  | "unsupported-image"
  | "unsupported";

/**
 * `unsupported-image` is a separate answer from `unsupported` so the refusal can name the real
 * problem. "That is not a supported image type" tells somebody with a HEIC photo what to do;
 * "unsupported file" leaves them guessing whether images work at all.
 *
 * THE MIME TYPE AND NOTHING ELSE, WHICH IS WHY THE FILENAME IS NO LONGER ASKED FOR. This took
 * `{ name, mimeType }` and read only the second, and the dead argument was not merely untidy: it
 * read as a promise that a file called `notes.txt` would be given the benefit of the doubt, which
 * is exactly the doubt the composer's callers had. It must not be kept, either. The server calls
 * this with the type `sniffMimeType` earned from the BYTES, and letting an extension override that
 * answer is how a binary blob named `.txt` — or an empty file, which sniffs to
 * `application/octet-stream` on purpose — would be stored and served from this origin as text.
 * Where a name does deserve the benefit of the doubt the door is `namesNoFormat`, and it is the
 * client's alone: it is asked of a claim nobody has corroborated yet, not of an answer the bytes
 * have already given.
 */
export function classifyAttachment(mimeType: string): AttachmentKind {
  // The media type is what decides here — see `mediaTypeOf`. Without this the composer refused a
  // file the server then accepted, which is the drift the note at the top of this file exists to
  // prevent.
  const mediaType = mediaTypeOf(mimeType);
  if ((ACCEPTED_IMAGE_MIME as readonly string[]).includes(mediaType)) {
    return "image";
  }
  if (mediaType.startsWith("image/")) return "unsupported-image";
  if ((ACCEPTED_TEXT_MIME as readonly string[]).includes(mediaType)) {
    return "text";
  }
  if (mediaType === ACCEPTED_PDF_MIME) return "pdf";
  if ((ACCEPTED_OFFICE_MIME as readonly string[]).includes(mediaType))
    return "office";
  return "unsupported";
}

/**
 * Whether a paste is an attachment or an ordinary text paste.
 *
 * Text wins whenever the clipboard carries any. A file is ours only when there is no text to
 * prefer.
 *
 * This is the one rule here that is NOT T3 Code's. Theirs claims an image even when text came with
 * it, on the reasoning that an image is unambiguously what was meant. It is not: copying a cell
 * from a spreadsheet, or a block from a word processor, puts an `image/png` rendering of the
 * selection on the clipboard ALONGSIDE the text. Under "an image always wins" that paste attached a
 * screenshot of the cell and typed nothing — verified in Chrome against the real app, not
 * theorised.
 *
 * A screenshot carries no text at all, so the case this rule exists for is untouched.
 *
 * DECLINING A PASTE IS NOT THE SAME AS THE TEXT BEING TYPED, AND FOR SOME SOURCES IT IS NOT WHAT
 * HAPPENS. This function only says "not ours". What the paste then does is PromptArea's rule, and
 * that rule is: if the clipboard carries an image AND the `text/html` is Microsoft Office markup —
 * it looks for `urn:schemas-microsoft-com:office`, a `ProgId` name, a `Mso` class, or an `mso-*`
 * property — the text is inserted and the image ignored. Anything else with an image on the
 * clipboard calls `onImagePaste` and RETURNS, having already called `preventDefault` and inserted
 * nothing.
 *
 * So the two halves of the spreadsheet case land differently, and it is worth being exact about
 * which is which:
 *
 *   - Word and Excel put Office markup in the `text/html`. Their text is typed. Handled.
 *   - Google Sheets, Numbers, and every other source that behaves like Office without being it,
 *     take the second branch. Their IMAGE is attached and THEIR TEXT IS NOT TYPED — the same
 *     outcome "an image always wins" gave, arrived at by a different route.
 *
 * That second bullet is a known defect and is being kept for now rather than fixed, so this comment
 * says so instead of implying the spreadsheet case is covered. Fixing it means teaching this rule
 * or PromptArea's the difference between an image that IS the selection and an image that merely
 * accompanies it, which no clipboard flag reports.
 *
 * The other trade-off, stated because it is also real: copying an image from a web page can put the
 * image's URL in `text/plain`, and that pastes the URL rather than attaching the image. Drag or the
 * `+` button still attach it, and a URL landing in the box is visible and undoable — where a
 * swallowed paste is neither.
 */
export function shouldClaimPaste(input: {
  kinds: readonly AttachmentKind[];
  plainText: string;
}): boolean {
  if (input.plainText.length > 0) return false;
  return input.kinds.length > 0;
}

/**
 * What a sent message carries instead of the bytes.
 *
 * This is an AG-UI `image`/`document` part with a URL source, NOT a part type of our own. AG-UI has
 * no reference member: `RunAgentInputSchema.parse` rejects `{type:"attachment"}` outright and the
 * runtime answers 400, verified against the installed 0.0.59 schema. The union is
 * `text | image | audio | video | document | binary`, and a source is `{type:"data"|"url"}` — there
 * is no `base64` literal and no `media_type` key anywhere.
 *
 * The URL is relative and is never fetched by a provider. `copilot.ts` swaps the source for
 * `{type:"data", value:<base64>}` as the run is built, which is what keeps the bytes out of the
 * stored thread while still putting the image in front of the model. `metadata` carries the id
 * because it is `z.unknown().optional()` and survives the parse; a sibling key would be silently
 * stripped.
 */
export type AttachmentSource =
  | { type: "data"; value: string; mimeType: string }
  | { type: "url"; value: string; mimeType?: string };

export type AttachmentPart = {
  type: "image" | "document";
  source: AttachmentSource;
  metadata?: { attachmentId: string; filename?: string };
};

/** The relative URL form stored in a sent message. Resolved server-side, never by a provider. */
export function attachmentUrl(attachmentId: string): string {
  return `/api/attachments/${attachmentId}`;
}
