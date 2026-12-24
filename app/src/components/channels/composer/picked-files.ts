import {
  type AttachmentKind,
  classifyAttachment,
  estCourriel,
  estEnregistrement,
  MARKDOWN_MIME,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  markdownUnderOldName,
  mayBeUntypedOffice,
  mediaTypeOf,
  namesNoFormat,
  textFileUnderExcelType,
  transcriptMimeType,
} from "@/lib/channels/attachments";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";
import { newId } from "@/lib/new-id";
import type { RejectedFile } from "./rejected-files";

/**
 * Escouade (#571) : les types de l'ancien format binaire de Word et d'Excel, et de PowerPoint (#1407),
 * refusés en le disant.
 */
const LEGACY_OFFICE_MIME: ReadonlySet<string> = new Set([
  "application/msword",
  "application/vnd.ms-word",
  "application/vnd.ms-excel",
  "application/x-msexcel",
  "application/vnd.ms-powerpoint",
  "application/mspowerpoint",
]);

/**
 * Pure boundary between a raw file pick (drag, paste, or the file dialog) and what the composer
 * is willing to stage. Nothing here touches state or the network: it only sorts files the caller
 * already has in hand into what to keep and what to refuse, and why.
 */

export type ScreenedFiles = {
  accepted: File[];
  rejected: RejectedFile[];
};

/**
 * Kind and size are judged before the per-message cap is ever consulted, and the cap only counts
 * files that already cleared both. A refused SVG (or an oversized image) must never eat a slot
 * that a real, acceptable file could have used — so a file that fails kind or size is rejected
 * before it can be charged against `MAX_ATTACHMENTS_PER_MESSAGE`, and the cap check only runs
 * against files that made it this far.
 */
export function screenPickedFiles(
  files: readonly File[],
  options: { alreadyStaged: number },
): ScreenedFiles {
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];

  for (const file of files) {
    /*
     * The same normalisation `classifyAttachment` runs, because the wording below has to be about
     * the same string the kind was decided from. It used to compare `file.type` raw, so an SVG off
     * a clipboard (`image/svg+xml;charset=utf-8`) was still refused — but with the generic image
     * sentence rather than the one that says why this format in particular is not accepted. The
     * server gives the specific reason for the same file, so the two refusals disagreed.
     */
    const mediaType = mediaTypeOf(file.type);
    const kind = pickedKind(file);

    if (kind === "unsupported-image") {
      rejected.push(
        reject(
          file,
          mediaType === "image/svg+xml"
            ? t(
                `« ${file.name} » ne peut pas être joint. Les fichiers SVG ne sont pas acceptés.`,
                `'${file.name}' can't be attached. SVG files aren't accepted.`,
              )
            : t(
                `« ${file.name} » n'est pas un format d'image pris en charge.`,
                `'${file.name}' isn't a supported image format.`,
              ),
        ),
      );
      continue;
    }

    /*
     * THE BROWSER TOLD US NOTHING, SO THE SERVER GETS TO LOOK — AND ONLY THEN.
     *
     * A claim that names no format is not a refusal, it is an absence: `sniffMimeType` throws
     * exactly these claims away and reads the bytes, so the server accepts the plain text file
     * behind an `application/octet-stream` that this screen used to turn away with "not a file type
     * this chat accepts" — a sentence written by the half of the system that had not looked at it.
     *
     * A claim that DOES name a format is still refused here, because there the two halves already
     * agree: `sniffMimeType` hands such a name straight back for the server to refuse by name.
     *
     * The cost, stated because it is real: a genuinely unreadable file the browser could not name
     * now takes a round trip to be refused, in the server's words rather than ours. That is the
     * right way round. The server has the bytes; this screen has a string somebody else wrote.
     */
    const unnamed = kind === "unsupported" && namesNoFormat(mediaType);

    // Escouade (#1758) : un enregistrement audio ou vidéo n'est pas transcrit. La phrase est celle du
    // catalogue, que la route d'envoi dit aussi : joindre sa transcription.
    if (kind === "unsupported" && estEnregistrement(mediaType, file.name)) {
      rejected.push(
        reject(
          file,
          personMessage({
            code: "attachment.recording_refused",
            params: { name: file.name },
          }) ??
            t(
              `« ${file.name} » est un enregistrement audio ou vidéo, qui ne peut pas être transcrit ici.`,
              `'${file.name}' is an audio or video recording, which can't be transcribed here.`,
            ),
        ),
      );
      continue;
    }

    // Escouade (#2025) : un courriel enregistré n'est pas lu, et un `.msg` n'est pas un ancien document
    // Word. La phrase est celle du catalogue, que la route d'envoi dit aussi.
    if (kind === "unsupported" && estCourriel(mediaType, file.name)) {
      rejected.push(
        reject(
          file,
          personMessage({
            code: "attachment.email_refused",
            params: { name: file.name },
          }) ??
            t(
              `« ${file.name} » est un courriel enregistré, qui n'est pas lu.`,
              `'${file.name}' is a saved email, which isn't read.`,
            ),
        ),
      );
      continue;
    }

    // Escouade (#571) : l'ancien format binaire de Word, d'Excel ou de PowerPoint (#1407) n'est pas lu,
    // et la phrase le dit, comme celle du serveur (`attachment.office_legacy`), plutôt qu'un refus
    // générique.
    if (
      kind === "unsupported" &&
      (LEGACY_OFFICE_MIME.has(mediaType) ||
        /\.(?:doc|xls|ppt)$/i.test(file.name))
    ) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est dans un ancien format de Word ou d'Excel (.doc, .xls) ou de PowerPoint (.ppt), qui n'est pas lu. Enregistrez-le en .docx ou en .odt (un classeur en .xlsx ou en .ods, une présentation en .pptx ou en .odp), puis joignez-le à nouveau.`,
            `'${file.name}' is in an old Word or Excel format (.doc, .xls) or an old PowerPoint format (.ppt), which isn't read. Save it as .docx or .odt (a workbook as .xlsx or .ods, a presentation as .pptx or .odp), then attach it again.`,
          ),
        ),
      );
      continue;
    }

    if (kind === "unsupported" && !unnamed) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » n'est pas un type de fichier que vous pouvez joindre.`,
            `'${file.name}' isn't a file type you can attach.`,
          ),
        ),
      );
      continue;
    }

    if (kind === "image" && file.size > MAX_IMAGE_BYTES) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est trop volumineux pour une image. La limite est de ${formatBytes(MAX_IMAGE_BYTES)}.`,
            `'${file.name}' is too large for an image. The limit is ${formatBytes(MAX_IMAGE_BYTES)}.`,
          ),
        ),
      );
      continue;
    }

    if (kind === "text" && file.size > MAX_FILE_BYTES) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est trop volumineux pour un fichier texte. La limite est de ${formatBytes(MAX_FILE_BYTES)}.`,
            `'${file.name}' is too large for a text file. The limit is ${formatBytes(MAX_FILE_BYTES)}.`,
          ),
        ),
      );
      continue;
    }

    // Fork Escouade : un PDF a sa propre limite. Le serveur la revérifie, puis lit le PDF : c'est
    // lui qui dira s'il est scanné, chiffré ou endommagé, ce qu'on ne peut pas savoir ici.
    if (kind === "pdf" && file.size > MAX_PDF_BYTES) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est trop volumineux pour un PDF. La limite est de ${formatBytes(MAX_PDF_BYTES)}.`,
            `'${file.name}' is too large for a PDF. The limit is ${formatBytes(MAX_PDF_BYTES)}.`,
          ),
        ),
      );
      continue;
    }

    // Escouade (#571) : un document Word ou OpenDocument a sa propre limite, celle d'un PDF. Le serveur
    // la revérifie, puis lit le document : c'est lui qui dira s'il est chiffré ou endommagé.
    if (kind === "office" && file.size > MAX_OFFICE_BYTES) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est trop volumineux pour un document. La limite est de ${formatBytes(MAX_OFFICE_BYTES)}.`,
            `'${file.name}' is too large for a document. The limit is ${formatBytes(MAX_OFFICE_BYTES)}.`,
          ),
        ),
      );
      continue;
    }

    // The LOOSE ceiling for a file nobody has named yet, because this screen does not know which
    // of the two limits applies to it. Guessing the tight one would put back exactly the refusal
    // this branch exists to remove; the server applies the right limit once it has the bytes.
    if (unnamed && file.size > MAX_IMAGE_BYTES) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » est trop volumineux. La limite est de ${formatBytes(MAX_IMAGE_BYTES)}.`,
            `'${file.name}' is too large. The limit is ${formatBytes(MAX_IMAGE_BYTES)}.`,
          ),
        ),
      );
      continue;
    }

    if (
      options.alreadyStaged + accepted.length >=
      MAX_ATTACHMENTS_PER_MESSAGE
    ) {
      rejected.push(
        reject(
          file,
          t(
            `« ${file.name} » n'a pas été ajouté. Un message peut contenir au plus ${MAX_ATTACHMENTS_PER_MESSAGE} pièces jointes.`,
            `'${file.name}' wasn't added. A message can take at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
          ),
        ),
      );
      continue;
    }

    accepted.push(underCurrentName(file));
  }

  return { accepted, rejected };
}

/**
 * Escouade (#1518) : un `.md` que le poste a typé sous l'ancien nom du Markdown (`text/x-markdown`)
 * est joint sous `text/markdown`, le seul nom que le reste du chemin compare : la reconnaissance de
 * l'export de Transcripts, la tuile, le serveur. Le contenu est le même `Blob`, sans copie. Le
 * serveur traduit aussi l'annonce de son côté (`uploadClaim`), pour un envoi qui ne passe pas ici.
 */
function underCurrentName(file: File): File {
  if (!markdownUnderOldName(file.type)) return file;
  return new File([file], file.name, {
    type: MARKDOWN_MIME,
    lastModified: file.lastModified,
  });
}

/**
 * Ce que la zone de saisie fait d'un fichier, d'après son type annoncé et son nom, sans lire ses
 * octets : le serveur les lit à l'envoi.
 */
function pickedKind(file: File): AttachmentKind {
  // Escouade (#571) : un `.docx` ou un `.odt` que le poste n'a pas typé part au serveur comme un
  // document, avec sa limite de taille ; le serveur exige sa signature ZIP, puis le lit.
  if (mayBeUntypedOffice(file.type, file.name)) return "office";
  /*
   * Escouade (#742) : un `.csv` ou un `.txt` que le poste a typé classeur Excel ancien part au
   * serveur comme un texte, avec la limite d'un fichier texte. Firefox, jusqu'à sa version 152, donne
   * ce type à un `.csv` sous Windows quand Excel est installé. Cet écran ne peut pas savoir si le
   * fichier est un texte ou un vrai `.xls` renommé : le refuser ici, c'était refuser à tort chaque
   * export CSV de ces postes. Le serveur tranche sur les octets : il lit le texte, et refuse un `.xls`
   * renommé avec la phrase de l'ancien format, celle que cet écran aurait dite.
   */
  if (textFileUnderExcelType(file.type, file.name)) return "text";
  // Escouade (#1518) : l'ancien nom du type Markdown, joint sous le nom actuel (`underCurrentName`).
  if (markdownUnderOldName(file.type)) return "text";
  if (transcriptMimeType(file.type, file.name)) return "text";
  return classifyAttachment(file.type);
}

/**
 * `newId()` RATHER THAN `crypto.randomUUID()`, AND THE DIFFERENCE HERE IS NOT COSMETIC.
 *
 * `crypto.randomUUID` exists only in a secure context. On a deployment reached at plain
 * `http://<address>` it is not there at all, so the call does not return a worse id — it THROWS.
 * The throw comes out of `screenPickedFiles`, the single door every drag, paste and file dialog
 * goes through, and it takes the WHOLE PASS with it: one SVG in a drop of eight and the seven good
 * files beside it are never staged either, with no chip, no refusal, and nothing on screen saying
 * why the gesture did nothing. The one function whose entire purpose is that a refused file still
 * gets a sentence would be the function that swallowed the drop in silence. See `lib/new-id.ts`.
 */
function reject(file: File, reason: string): RejectedFile {
  return { id: newId(), name: file.name, reason };
}

function formatBytes(bytes: number): string {
  const mb = Math.round(bytes / (1024 * 1024));
  return t(`${mb} Mo`, `${mb}MB`);
}
