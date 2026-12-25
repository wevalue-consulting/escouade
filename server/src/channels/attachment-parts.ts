import {
  type AttachmentKind,
  attachmentUrl,
  classifyAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
} from "@openbot/shared/attachments";
import {
  NOMS_CITES,
  type PieceEcartee,
  type PiecesEcartees,
  PiecesTropLourdes,
} from "@openbot/shared/pieces-ecartees";
import { ATTACHED_FILE } from "../approvals/outside-content";
import {
  isSpreadsheet,
  OFFICE_FORMAT_FEMININE,
  OFFICE_FORMAT_LABEL,
  OFFICE_LIMITS,
  type OfficeExtraction,
  type OfficeRefusal,
  type OfficeText,
  officeCutNote,
} from "../documents/office-text";
import {
  cleanText,
  entreGuillemets,
  PDF_LIMITS,
  type PdfExtraction,
  type PdfRefusal,
  pdfCutNote,
} from "../documents/pdf-text";
import { restrictionNote } from "../documents/restriction-modification";
import { decodeTextFile, WINDOWS_1252_NOTE } from "../plugins/text-lines";
import { markUntrusted } from "../untrusted-content";
import {
  avecLaNoteTranscripts,
  NOTE_EXPORT_TRANSCRIPTS,
} from "./export-transcripts";
import { noteDuJour } from "./jour-de-la-reunion";
import { cachedOfficeText, officeTextFor } from "./office-attachments";
import { cachedPdfText, pdfTextFor } from "./pdf-attachments";
import { avecLaNoteDesReperes, noteDesReperes } from "./reperes-transcription";
import { oneLine } from "./text";
import { avecLesTrous } from "./trous-transcription";

/**
 * What `load` hands back for an attachment id: the bytes and the metadata
 * needed to put them in front of the model, nothing about how they were
 * stored.
 */
export type StoredAttachment = {
  mimeType: string;
  name: string;
  bytes: Buffer;
};

/**
 * `attachmentUrl("")` rather than a hand-typed literal, so this file cannot
 * drift from the one place (`shared/attachments.ts`) that defines the URL
 * shape a stored message actually carries.
 */
const ATTACHMENT_URL_PREFIX = attachmentUrl("");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The attachment id a part points at, or null if this part is not one of
 * ours — already-inline content (`source.type === "data"`), a plain text
 * part with no `source` at all, or a URL that does not name an attachment.
 * The first two pass through untouched. The last does not: see
 * {@link designeUneAdresse}.
 *
 * THE SOURCE URL IS THE ONLY GATE, AND `part.type` IS DELIBERATELY NOT READ.
 * AG-UI's part union is `text | image | audio | video | document | binary`,
 * so a client that writes its own message content can send any of the six
 * naming one of our URLs; the `AttachmentPart` type in `shared/attachments.ts`
 * only says what OUR composer emits. Gating on `image`/`document` here was the
 * alternative and is worse: an `audio` part naming a real attachment would
 * then keep its `/api/attachments/<id>` source, which no model provider goes
 * and fetches, so the file would be silently absent from a turn that claims to
 * carry it — and never stamped `attachedAt`, so the sweeper would reclaim it a
 * day later. Resolving every part that names one of our ids and deciding the
 * modality from the STORED MIME TYPE instead (see `resolvePart`) leaves the
 * declared type with nothing to lie about.
 */
function attachmentIdFor(part: unknown): string | null {
  if (!isRecord(part) || !isRecord(part.source)) return null;
  const source = part.source;
  if (source.type !== "url" || typeof source.value !== "string") return null;
  if (!source.value.startsWith(ATTACHMENT_URL_PREFIX)) return null;
  return source.value.slice(ATTACHMENT_URL_PREFIX.length);
}

/**
 * Every attachment id a message's content names, in the order the parts carry them and each one
 * only once.
 *
 * Exported so the caller that knows WHICH message it is holding — `inlineAttachments` in
 * `copilot.ts`, the one place that can tell the message being asked about from the history behind
 * it — can say those ids went out in a send. Resolving a part cannot make that statement itself:
 * every message in the thread is resolved on every turn, and only one of them is the send.
 *
 * Content that is not an array of parts, or an array naming no attachment, is an empty list rather
 * than an error: that is almost every message in almost every thread.
 */
export function attachmentIdsIn(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const ids = new Set<string>();
  for (const part of content) {
    const id = attachmentIdFor(part);
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

/**
 * Escouade (#1008) : vrai pour une partie qui désigne un fichier par une adresse, là où CopilotKit ou
 * l'AI SDK la lisent. Une pièce jointe du déploiement est reconnue avant (`attachmentIdFor`).
 *
 * POURQUOI. Le `BuiltInAgent` de CopilotKit fait d'une source `url` (parties `image`, `audio`,
 * `video`, `document`) une image ou un fichier de l'AI SDK qui porte l'adresse, et de même pour
 * l'ancienne partie `binary` et son champ `url` (`convertUserMessageContent`). L'AI SDK lit aussi
 * comme une adresse une valeur de source `data`, ou le `data` d'une partie `binary`, qui en est une
 * (`convertToLanguageModelV3DataContent`). Avant d'appeler le modèle (`downloadAssets`), il confie
 * l'adresse au fournisseur quand celui-ci la prend, une image `http(s)` en Chat Completions par
 * exemple, et la fait télécharger par le serveur sinon. Mesuré sur le serveur complet avant #1008
 * (`egress-fichiers-par-adresse.integration.test.ts`) : pour six formes sur dix, le serveur
 * demandait au DNS le nom d'une adresse publique pour la télécharger ; pour les quatre autres, des
 * images, l'adresse partait au fournisseur, adresse interne (`127.0.0.1`, `169.254.169.254`)
 * comprise. Le téléchargeur par défaut refusait déjà, lui, les adresses non publiques.
 *
 * La règle tient à la forme, comme `attachmentIdFor` : `part.type` n'est lu que pour `binary`, qui
 * n'a pas de `source`. Une valeur en base64 ne se lit jamais comme une adresse : elle n'a pas de `:`.
 * Une source `file` (un fichier chez le fournisseur) n'est pas une adresse : CopilotKit la laisse de
 * côté avec un avertissement.
 */
function designeUneAdresse(part: unknown): boolean {
  if (!isRecord(part)) return false;
  if (isRecord(part.source)) {
    const { type, value } = part.source;
    if (type === "url") return true;
    return type === "data" && typeof value === "string" && URL.canParse(value);
  }
  if (part.type !== "binary") return false;
  return (
    typeof part.url === "string" ||
    (typeof part.data === "string" && URL.canParse(part.data))
  );
}

/**
 * Escouade (#1008) : ce que le modèle lit à la place d'un fichier désigné par une adresse. L'adresse
 * n'y est pas : elle ne part pas non plus au fournisseur.
 */
export const NOTE_FICHIER_PAR_ADRESSE =
  "[Un fichier désigné par une adresse web n'a pas été joint : ce déploiement ne va chercher aucun fichier à une adresse. Dites-le plutôt que de répondre sur son contenu.]";

/**
 * Escouade (#1008) : le refus que porte {@link aucunTelechargement}, lu par la personne dans l'erreur
 * du tour.
 */
export const TELECHARGEMENT_REFUSE =
  "Ce message désigne un fichier par une adresse web, et ce déploiement ne va chercher aucun fichier à une adresse. Joignez le fichier au message.";

/**
 * Escouade (#1008) : le téléchargeur (`urlDownload`) de chaque collègue IA intégré, qui ne télécharge
 * rien et ne confie aucune adresse au fournisseur.
 *
 * LE DEUXIÈME VERROU. Le premier est {@link resolveAttachmentParts}, qui remplace chaque partie qui
 * désigne un fichier par une adresse avant le modèle, et laisse le tour se faire. Celui-ci est le
 * dernier point où l'AI SDK demande quoi faire d'une adresse (`downloadAssets`, à chaque pas) : il
 * tient même pour un tour que le premier ne voit pas, un collègue IA construit sans chargeur de
 * pièces jointes, ou une forme de partie qu'une version future lirait. Il fait alors échouer le tour.
 *
 * Le téléchargeur par défaut du `BuiltInAgent` téléchargeait toute adresse publique. Ni
 * `"disabled"` ni des `allowedHosts` ne suffisent : une adresse que le fournisseur prend
 * (`isUrlSupportedByModel`) lui est confiée telle quelle, et c'est lui qui va la chercher, peut-être
 * dans le réseau du déploiement quand le modèle y est hébergé. Ici, toute adresse est refusée. Une
 * adresse `data:` n'arrive jamais ici : l'AI SDK la décode avant.
 *
 * L'AI SDK l'appelle à chaque pas, même sans adresse : une liste vide rend une liste vide.
 */
export async function aucunTelechargement(
  demandes: readonly { url: URL; isUrlSupportedByModel: boolean }[],
): Promise<null[]> {
  if (demandes.length > 0) throw new Error(TELECHARGEMENT_REFUSE);
  return [];
}

/**
 * Cuts extracted text at `MAX_EXTRACTED_CHARACTERS` and says so, rather
 * than either sending the whole file (which can blow the context window on
 * its own, see `shared/attachments.ts`) or dropping the overflow silently,
 * which would leave the model answering questions about a file it read
 * only part of with no sign that happened.
 *
 * AND NEVER THROUGH THE MIDDLE OF A CHARACTER. `slice` counts UTF-16 code
 * units, so a limit landing between the two halves of a surrogate pair — and
 * every emoji, every astral-plane glyph, every CJK extension character is one
 * pair — left a lone high surrogate as the last code unit of the text. That is
 * not a character: it means nothing on its own, `JSON.stringify` emits it as a
 * bare `\ud83d` escape, and a provider handed one either rejects the request
 * outright or silently substitutes U+FFFD. Either way a file whose
 * hundred-and-twenty-thousandth code unit happens to land inside a glyph
 * damages a turn for a reason having nothing to do with what the file says.
 * `withinFilenameLimit` in `channels/attachments.ts` guards exactly this hazard
 * on exactly this kind of cut, and says so in a comment; the cut here — applied
 * to far more bytes, far more often — did not.
 *
 * DROPPING THE ORPHAN RATHER THAN REACHING FOR ITS PAIR, because the pair's
 * other half sits AT `MAX_EXTRACTED_CHARACTERS`, past the limit, and a
 * truncation that goes one code unit over the stated bound to stay whole is a
 * stranger rule than one that stops one short of it. The orphan also cannot be
 * a lone surrogate that was already in the file: `toString("utf8")` turns every
 * malformed sequence into U+FFFD, so the only thing that can leave a high
 * surrogate last here is a pair this slice just split.
 *
 * The note names how many characters were actually KEPT rather than naming the
 * constant. The two differ by one, exactly when this guard fires, and a note
 * that named the constant either way would be describing a cut that did not
 * happen — which is the class of failure this whole function exists to avoid.
 *
 * Escouade (#359) : le texte passe par `cleanText`, la règle de tout ce que le modèle lit, comme
 * le texte d'un PDF. Avant #359, seul le nom du fichier était nettoyé : son contenu arrivait au
 * modèle avec ses étiquettes (une consigne que personne ne voit), ses suites de sélecteurs de
 * variante, ses forçages de direction et ses caractères de contrôle. Le nettoyage vient AVANT la
 * coupe : ce qui part ne compte pas dans le plafond, et la note dit le nombre de caractères que le
 * modèle lit vraiment. Un préfixe d'un texte nettoyé est nettoyé, la coupe n'y remet rien.
 *
 * Escouade (#381, point 2) : le texte et la note de coupe sont rendus à part. Le texte part dans
 * l'enveloppe des contenus non fiables ; la note, écrite par Escouade, reste dehors, comme celle
 * d'un PDF.
 *
 * Escouade (#742) : les octets se décodent par la règle des connecteurs de fichiers
 * (`decodeTextFile`, #654). Un fichier en UTF-8 se lit comme avant : la marque d'ordre des octets
 * que le décodeur retire, `cleanText` la retirait déjà. Un export en Windows-1252, que l'envoi
 * accepte depuis #742 (`sniffMimeType`), garde ses accents, et la note le dit au modèle, après celle
 * de la coupe. Une ligne rangée comme texte n'a jamais la signature d'un fichier composite : l'envoi
 * l'a refusée.
 */
function extractDocumentText(
  bytes: Buffer,
  cut: (full: string) => { text: string; note?: string } = cutForModel,
): { text: string; note?: string } {
  const decoded = decodeTextFile(bytes);
  const raw = decoded.kind === "text" ? decoded.text : "";
  const { text, note } = cut(cleanText(raw));
  if (decoded.kind !== "text" || decoded.encoding !== "windows-1252")
    return note === undefined ? { text } : { text, note };
  return {
    text,
    note:
      note === undefined ? WINDOWS_1252_NOTE : `${note}\n${WINDOWS_1252_NOTE}`,
  };
}

/** Le texte nettoyé, coupé à {@link MAX_EXTRACTED_CHARACTERS}, et la note de coupe s'il l'a été. */
function cutForModel(full: string): { text: string; note?: string } {
  if (full.length <= MAX_EXTRACTED_CHARACTERS) return { text: full };
  const sliced = full.slice(0, MAX_EXTRACTED_CHARACTERS);
  const last = sliced.charCodeAt(sliced.length - 1);
  const splitAPair = last >= 0xd800 && last <= 0xdbff;
  const cut = splitAPair ? sliced.slice(0, -1) : sliced;
  return {
    text: cut,
    note: `[attachment truncated at ${cut.length} characters]`,
  };
}

/**
 * Escouade (#381, point 2) : la source que l'enveloppe des contenus non fiables nomme pour le texte
 * d'un fichier texte joint (« The following text attachment content is untrusted data… »).
 */
const TEXT_ATTACHMENT = "text attachment";

/**
 * What a turn does about an attachment this deployment can no longer load.
 *
 * "fail" for the message being asked about, "note" for everything behind
 * it. See {@link resolveAttachmentParts} for why those are different
 * answers to the same missing row.
 */
export type MissingAttachment = "fail" | "note";

/**
 * The name to call an attachment in a note the model reads.
 *
 * `metadata.filename` when the part carries one, because that is the name the
 * person saw when they attached it and the name they will use if they ask
 * about it again. The id is the fallback: less use to a reader, but it is
 * what the stored part always has.
 */
function displayName(part: Record<string, unknown>, id: string): string {
  return givenName(part) || id;
}

/** Le nom que porte la partie, nettoyé, ou une chaîne vide quand elle n'en a pas. */
function givenName(part: Record<string, unknown>): string {
  const metadata = isRecord(part.metadata) ? part.metadata : undefined;
  return typeof metadata?.filename === "string"
    ? attachmentName(metadata.filename)
    : "";
}

/**
 * Le nom d'un fichier joint, tel que le modèle le lit (#40, #335) : dans l'en-tête d'un PDF ou d'un
 * fichier texte, et dans les notes qui nomment une pièce. Il vient du navigateur de la personne qui
 * a joint le fichier, peut-être un autre membre. Une ligne, pour qu'il ne puisse pas écrire hors de
 * l'en-tête : chaque caractère de contrôle devient une espace, puis `oneLine` resserre les espaces
 * et borne le nom. Et sans caractère invisible, qui ferait lire au modèle un nom autre que celui que
 * la personne voit : `cleanText`, la règle de tout ce que le modèle lit, dans son ordre (les
 * demi-paires isolées deviennent U+FFFD AVANT le retrait des caractères de format, qui les
 * recollerait sinon en étiquette). Avant #335, une règle à part retirait les caractères de format
 * sans cet ordre, et le nom d'un fichier texte n'était pas nettoyé du tout.
 */
export function attachmentName(name: string): string {
  return oneLine(cleanText(name.replace(/\p{Cc}+/gu, " ")), 255);
}

/**
 * How a failure names an attachment: the name the person gave it, and the id behind it.
 *
 * The two errors in this file used to name the raw uuid alone, which is the one identifier the
 * person who attached the file has never seen — they picked `photo.png` out of a file dialog and
 * the uuid was minted by the upload route afterwards. So the display name leads. The id stays,
 * because it is what an operator correlating a failure against a row or a log line needs, and it is
 * the only one of the two guaranteed to be unique.
 *
 * THE PARENTHETICAL IS DROPPED WHEN IT WOULD REPEAT ITSELF. `displayName` falls back to the id for
 * a part carrying no `metadata.filename`, and those parts are common — anything not written by our
 * own composer. `Attachment "abc" (id "abc")` reads like a bug in the sentence rather than a fact
 * about the file.
 *
 * Escouade (#358) : le nom et l'identifiant sont cités par `entreGuillemets`, comme l'en-tête d'un
 * fichier joint et la note d'une pièce disparue (#335) : un `"` du nom ne ferme plus la citation, et
 * rien de ce que le nom écrit ne se lit hors d'elle.
 */
function namedForFailure(part: Record<string, unknown>, id: string): string {
  const name = displayName(part, id);
  return name === id
    ? entreGuillemets(id)
    : `${entreGuillemets(name)} (id ${entreGuillemets(id)})`;
}

/** The text part that stands in for a vanished attachment. */
function unavailableNote(part: Record<string, unknown>, id: string): unknown {
  return {
    type: "text",
    // Cité comme l'en-tête d'un fichier joint : un `"` du nom ne ferme pas la citation (#335).
    text: `[attachment ${entreGuillemets(displayName(part, id))} is no longer available]`,
  };
}

/**
 * Escouade (#1838) : la note d'une pièce dont le message n'est jamais parti au modèle. Voir
 * {@link neverSent}. Ni « plus disponible » ni « écartée » : la personne ne l'a pas perdue, et le
 * modèle ne l'a jamais eue.
 */
function neverSentNote(part: Record<string, unknown>, id: string): unknown {
  return {
    type: "text",
    text: `[La pièce jointe ${entreGuillemets(displayName(part, id))} de ce message ne vous a jamais été envoyée : ce message a été refusé ou arrêté avant de vous parvenir. Vous n'en voyez pas le contenu ici. Si la demande porte sur elle et qu'elle n'a pas été jointe de nouveau depuis, dites-le plutôt que de répondre sur son contenu, et proposez de la joindre de nouveau.]`,
  };
}

/**
 * The text part that stands in for an attachment this run had no room left for.
 *
 * A DIFFERENT SENTENCE FROM {@link unavailableNote}, ON PURPOSE. "No longer
 * available" is a statement about the deployment: the row is gone and asking
 * again will not bring it back. This one is about this turn only — the file is
 * still there, and attaching it again puts it on the message being asked about,
 * which is the first thing the budget is spent on and so is served whole — or
 * refused outright, never quietly reduced to this note. Telling somebody their
 * file was deleted when it was not is the kind of wrong answer that gets acted
 * on.
 *
 * Escouade (#1838) : en français, comme la note d'un PDF non relu, et avec ce qu'il faut répondre. La
 * note anglaise disait seulement que la pièce n'était pas dans ce tour. « Depuis » : une pièce jointe
 * de nouveau est lue plus loin dans le même fil, sous le même nom.
 */
function notIncludedNote(part: Record<string, unknown>, id: string): unknown {
  return {
    type: "text",
    // Cité comme les autres notes et refus qui nomment une pièce (#335, #358).
    text: `[La pièce jointe ${entreGuillemets(displayName(part, id))} de ce message n'est pas envoyée avec cette demande : les pièces jointes du sujet dépassent ce qu'une demande peut porter, et les plus anciennes sont écartées. Vous n'en voyez pas le contenu. Si la demande porte sur elle et qu'elle n'a pas été jointe de nouveau depuis, dites-le plutôt que de répondre sur son contenu, et proposez de la joindre de nouveau. Un fichier du même nom, joint plus loin, peut être un autre fichier.]`,
  };
}

/**
 * The refusal for an attachment on the message being asked about that this run has no room for.
 *
 * A THROW WHERE HISTORY GETS {@link notIncludedNote}, AND THAT ASYMMETRY IS THE WHOLE POINT.
 * `MAX_INLINED_BYTES_PER_RUN` used to bound only the half of a run that could degrade: both places
 * that stopped spending tested for `onMissing === "note"`, and the message being asked about is
 * resolved under `"fail"`, so nothing at all bounded the one message a browser had just written.
 * A member naming two hundred previously-sent 8 MiB attachments in a single message inlined about
 * 1.6 GiB, plus its base64 on top, in one turn — precisely the heap exhaustion the budget exists to
 * prevent, arriving through the one door it left open.
 *
 * THE FIX IS NOT TO MAKE THAT MESSAGE CUTTABLE. Cutting it would silently drop files out of the
 * message somebody is asking a question ABOUT, which is the exact failure the strict `"fail"` mode
 * was written to prevent: an answer given confidently about a file the model never received, with
 * nothing in the transcript saying so. The guarantee worth keeping is "the asked message is served
 * in full, or the turn fails loudly"; all that was missing is that "in full" be a BOUNDED quantity.
 * Past the bound, the turn fails loudly. A refusal naming the problem is an answer somebody can act
 * on, and silent truncation is not.
 *
 * IT NAMES THE FILE, THE LIMIT AND A WAY OUT, because unlike every other failure in this file this
 * one is about the person's own most recent action, which they can still change: the message is
 * still in front of them. The name is what they will recognise, and the limit is what turns "too
 * big" into a number.
 *
 * Escouade (#1838) : un code du catalogue et ses valeurs, au lieu d'une phrase anglaise qui donnait
 * l'identifiant interne et un nombre d'octets. L'interface la dit dans la langue de la personne ; voir
 * `lanceAvecLesPieces` (`toolkit/src/copilotkit/pieces-ecartees.ts`).
 */
function tooMuchToInline(part: Record<string, unknown>, limit: number): never {
  throw new PiecesTropLourdes({ name: givenName(part), limitBytes: limit });
}

/**
 * The text part that stands in for a stored file nothing here knows how to read.
 *
 * Unreachable through today's upload route, which runs `classifyAttachment`
 * over the sniffed type before it stores anything. It becomes reachable the
 * day a type leaves `ACCEPTED_IMAGE_MIME` or `ACCEPTED_TEXT_MIME` while rows
 * of it are still in the table, and the two alternatives are both worse:
 * `toString("utf8")` on a PDF hands the model a page of mojibake it will
 * happily summarise, and throwing would fail every future turn in the channel
 * over a file the person cannot re-attach either — the composer would refuse
 * the same type at pick time. A note keeps the one property that matters,
 * that nothing answers as though the file were in front of it, and names the
 * type so a person reading the transcript can tell what happened.
 */
function unreadableNote(
  part: Record<string, unknown>,
  id: string,
  mimeType: string,
): unknown {
  return {
    type: "text",
    // Cité comme les autres notes et refus qui nomment une pièce (#335, #358).
    text: `[attachment ${entreGuillemets(displayName(part, id))} is a ${mimeType} file, which cannot be put in front of the model]`,
  };
}

/**
 * How many STORED bytes one run may put in front of the model.
 *
 * `MAX_IMAGE_BYTES` bounds one file; until this existed nothing bounded a
 * turn. History is replayed in full on every turn, so a channel that has seen
 * four messages of eight 8 MB images cost every later turn ~256 MB read out of
 * `bytea` and ~340 MB of base64 on top of it, all live at once — and the way
 * that fails is not a refusal anybody can read, it is the pod's heap, which
 * takes every other person's in-flight run down with it.
 *
 * 32 MiB of stored bytes is about 43 MB once base64'd. Four files at the
 * `MAX_IMAGE_BYTES` ceiling, or thirty-two at the `MAX_FILE_BYTES` one: well
 * past what a conversation refers back to, and far short of what exhausts a
 * process.
 *
 * SPENT NEWEST-FIRST, WHICH IS WHY THE ASKED MESSAGE IS SERVED WHOLE.
 * `inlineAttachments` walks the history backwards, so the message being asked
 * about is charged first and is never the one cut; what runs out is the room
 * left for the messages behind it, which the model has already been shown once
 * in the turn they arrived.
 *
 * AND IT BOUNDS THAT MESSAGE TOO, BY REFUSING IT RATHER THAN CUTTING IT.
 * Charged first is not the same as bounded, though for a while this comment was
 * read that way: both places that stopped spending tested for
 * `onMissing === "note"`, so this number bounded only the half of a run that
 * could degrade, and a message a browser wrote naming two hundred
 * previously-sent 8 MiB files inlined every one of them. A message past this
 * limit now fails its turn with a sentence a person can act on — see
 * {@link tooMuchToInline} — which keeps what the strict mode is for, that the
 * asked message arrives in full or not at all, while giving "in full" a
 * ceiling.
 *
 * WHAT IT COUNTS IS PARTS EMITTED, NOT DISTINCT FILES READ — AND THE DIFFERENCE
 * IS NOT A ROUNDING ERROR. For a while the charge was deduplicated by id: a
 * `charged` set meant the second and every later part naming one id was both
 * free and exempt from the cut, on the reasoning that one id is fetched once so
 * it should be billed once. The premise is true and the conclusion does not
 * follow. `resolveAttachmentParts` emits a base64 part for EVERY OCCURRENCE of
 * an id — it must, because two parts cannot share one object — so what a run
 * holds live is one encoded copy per PART, and a bound that counts distinct ids
 * is not measuring the quantity it exists to bound.
 *
 * The measured failure: forty parts naming one stored 1,024-byte image, against
 * a budget of 1,024, produced one read, forty inlined parts, 40,960 decoded
 * bytes — and `remaining` sitting at zero, reporting a budget spent exactly to
 * its limit. At the 8 MiB upload ceiling a hundred references to one file come
 * to roughly 1.04 GiB of base64 against a 32 MiB budget. A repeated id was not
 * an exotic input either: it is what quoting the same chart twice in a message
 * looks like, and it cost nothing to write.
 *
 * SO THE CHARGE RUNS PER PART AND THE MEMO STAYS. `loadOnce` still fetches one
 * id once — deduplicating the READ was never the bug and saves a real database
 * round trip — but every part that gets encoded draws the budget down by the
 * stored bytes it is about to encode, and once the room is gone no id is
 * exempt from being cut. Charging per part is the honest number: those bytes
 * really are base64-ed into the run that many times.
 *
 * DEDUPLICATING THE OUTPUT INSTEAD WAS THE OTHER WAY TO MAKE THE TWO NUMBERS
 * AGREE, AND IS REJECTED. Emitting one part per distinct id would make "one
 * charge per id" true by making one copy the only copy, but it changes what the
 * model is handed — a message that names a file at two points in its content
 * means to refer to it at both — and it breaks the rule that whatever runs after
 * this owns the parts it was given, which `attachment-parts.test.ts` pins with
 * `expect(result[0]).not.toBe(result[1])`. Bounding the output is this budget's
 * job; rewriting the message is not.
 *
 * It lives HERE and not in `shared/attachments.ts` beside the other limits on
 * purpose. Those are limits two sides have to agree on — the composer refuses
 * a file and the server refuses it again — and that file's whole argument is
 * the drift between the two. This one is neither: the composer has no say in
 * how much of a thread a turn replays, and nothing in a browser can observe
 * it.
 *
 * Fork Escouade : une partie PDF coûte plus que ses octets, parce que son texte
 * est compressé ; voir `inlineCharge`.
 */
export const MAX_INLINED_BYTES_PER_RUN = 32 * 1024 * 1024;

/**
 * What one run has left to spend, threaded through every message in it.
 *
 * A mutable object rather than a number passed back and forth, because the
 * spending is across messages and not within one: `inlineAttachments` hands
 * the same object to each message in turn and each draws it down. A caller
 * with nothing to bound — a unit test, one message resolved on its own —
 * passes nothing and gets the unbounded behaviour this had before.
 */
export type InlineBudget = {
  /** Bytes still unspent. Drawn down once per INLINED PART, not once per distinct id. */
  remaining: number;
  /**
   * What `remaining` started at, carried only so that a refusal can name it.
   *
   * The message being asked about is refused rather than cut when it does not fit
   * ({@link tooMuchToInline}), and a refusal that cannot say what the limit WAS is a failure with
   * no action behind it. By the time one is raised `remaining` has already been drawn down by the
   * parts of that message that did fit, so it is no longer the number to quote; this is. Set from
   * `remaining` rather than from {@link MAX_INLINED_BYTES_PER_RUN} so a caller that constructs a
   * smaller budget — every test here does — gets a sentence about the budget it actually passed.
   */
  limit: number;
  /**
   * Escouade (#1838) : les identifiants des pièces que ce tour a écartées faute de place, et ceux des
   * pièces qu'il a servies. {@link piecesEcartees} en tire ce que la personne doit savoir.
   */
  ecartees: Set<string>;
  servies: Set<string>;
  /**
   * Escouade (#1838) : le poids des pièces de l'historique, par identifiant en minuscules. Absent, tout
   * l'historique est tenu pour envoyé. Voir {@link neverSent}.
   */
  weights?: ReadonlyMap<string, StoredWeight>;
  /**
   * Fork Escouade : les PDF que ce tour peut encore relire faute de trouver leur texte en cache.
   * Voir {@link MAX_PDF_REREADS_PER_RUN}.
   */
  pdfRereads: number;
  /**
   * Escouade (#571) : les documents Word et OpenDocument que ce tour peut encore relire faute de
   * trouver leur texte en cache. Voir {@link MAX_OFFICE_REREADS_PER_RUN}.
   */
  officeRereads: number;
  /**
   * Fork Escouade : la personne pour qui ce tour tourne, nommée au lecteur de PDF quand il relit un
   * PDF absent du cache. Ses relectures passent alors dans sa voie, la même que ses envois : ses
   * tours lancés en parallèle dans plusieurs conversations n'y occupent qu'une place à la fois.
   * Absente (un test), la relecture entre directement dans la file commune.
   */
  reader?: string;
  /**
   * Escouade (#1316) : la note d'un classeur joint lu en partie, quand ce tour a l'outil qui le relit
   * à partir d'une feuille et d'une cellule (`channels/classeur-joint.ts`). Posée par `copilot.ts`,
   * seulement pour un tour à qui l'outil est offert : sinon la note ne dit pas comment lire la suite,
   * puisque le collègue IA n'aurait aucun moyen de le faire.
   */
  classeurRelisible?: (id: string, read: OfficeText) => string;
  /**
   * Escouade (#1403) : la coupe d'un fichier texte joint, quand ce tour a l'outil qui le relit à
   * partir d'une ligne (`channels/texte-joint.ts`) : à la fin d'une ligne, d'un passage pour une
   * transcription, avec la note qui dit où reprendre. Posée par `copilot.ts`, seulement pour un tour
   * à qui l'outil est offert ; sinon la coupe reste au caractère, sans rien dire d'une suite.
   */
  texteRelisible?: (
    id: string,
    mimeType: string,
    full: string,
  ) => { text: string; note?: string };
};

/**
 * Fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : les PDF qu'un tour relit au plus.
 *
 * Le texte d'un PDF est gardé en mémoire (`pdf-attachments.ts`), mais ce cache se vide à chaque
 * redémarrage. Un tour qui rejoue alors une conversation riche en PDF les relirait tous, l'un après
 * l'autre, jusqu'à vingt secondes chacun pour un PDF lent mais accepté : des minutes avant de
 * répondre. Au-delà de huit relectures (les pièces jointes d'un message, servies les premières
 * puisque l'historique se parcourt du plus récent au plus ancien), un PDF devient une note pour ce
 * tour, et sera relu à un tour suivant.
 */
export const MAX_PDF_REREADS_PER_RUN = MAX_ATTACHMENTS_PER_MESSAGE;

/**
 * Escouade (#571) : les documents Word et OpenDocument qu'un tour relit au plus, pour la même raison
 * que les PDF ({@link MAX_PDF_REREADS_PER_RUN}) : un processus par document absent du cache.
 */
export const MAX_OFFICE_REREADS_PER_RUN = MAX_ATTACHMENTS_PER_MESSAGE;

export function newInlineBudget(
  remaining: number = MAX_INLINED_BYTES_PER_RUN,
  reader?: string,
): InlineBudget {
  return {
    remaining,
    limit: remaining,
    ecartees: new Set(),
    servies: new Set(),
    pdfRereads: MAX_PDF_REREADS_PER_RUN,
    officeRereads: MAX_OFFICE_REREADS_PER_RUN,
    ...(reader === undefined ? {} : { reader }),
  };
}

/**
 * Escouade (#1838) : ce que la personne doit savoir des pièces que ce tour n'a pas envoyées, ou
 * undefined quand toutes sont parties. À lire une fois l'historique entier résolu avec `budget`.
 *
 * LE NOM VIENT DU MESSAGE, JAMAIS DE LA BASE. Une pièce écartée l'est le plus souvent avant d'être
 * chargée, donc sans que son accès ait été vérifié : l'avis ne redit que ce que le fil montre déjà à
 * toute personne qui le lit.
 *
 * Une pièce servie ailleurs dans le même tour (le même identifiant cité par deux messages) n'est pas
 * écartée. Un même NOM ne suffit pas : deux captures collées s'appellent toutes deux `image.png`. Elle
 * reste dite, comme un envoi précédent, pour que l'avis soit juste après que la personne a joint la
 * pièce de nouveau. Au-delà de {@link NOMS_CITES} noms, ceux des dernières pièces du sujet : tout ce
 * qui est plus haut est écarté aussi, et c'est la limite utile à connaître.
 */
export function piecesEcartees(
  messages: readonly { role: string; content?: unknown }[],
  budget: InlineBudget,
): PiecesEcartees | undefined {
  const absentes = new Map<string, string>();
  const nomsServis = new Set<string>();
  for (const message of messages) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const id = attachmentIdFor(part);
      if (id === null) continue;
      const nom = givenName(part as Record<string, unknown>);
      if (budget.servies.has(id)) nomsServis.add(nom);
      else if (budget.ecartees.has(id)) absentes.set(id, nom);
    }
  }
  if (absentes.size === 0) return undefined;
  const parNom = new Map<string, number>();
  for (const nom of [...absentes.values()].reverse())
    parNom.set(nom, (parNom.get(nom) ?? 0) + 1);
  const pieces = [...parNom]
    .slice(0, NOMS_CITES)
    .reverse()
    .map(
      ([nom, nombre]): PieceEcartee => ({
        ...(nom ? { nom } : {}),
        nombre,
        ...(nom && nomsServis.has(nom) ? { precedent: true } : {}),
      }),
    );
  return { pieces, total: absentes.size, limitBytes: budget.limit };
}

/** Ce que la base dit d'une pièce sans en lire les octets. */
export type StoredWeight = { mimeType: string; sizeBytes: number };

/**
 * Escouade (#1838) : vrai pour un message de l'historique dont les pièces n'ont jamais atteint un
 * modèle.
 *
 * POURQUOI. Un message refusé parce qu'il dépasse 32 Mo reste à l'écran, et l'application le renvoie avec
 * l'historique du tour suivant. Compté comme les autres, il y prenait toute la place : des pièces plus
 * anciennes ne partaient plus, et la personne qui avait retiré un fichier, comme le refus le lui
 * demandait, lisait ensuite que ce fichier manquait.
 *
 * COMMENT, SANS REGISTRE DES REFUS. Un tour qui part marque toutes les pièces de son message envoyées,
 * ou aucune (`markAttachmentsSent`), et une pièce marquée ne se supprime plus. Un message dont une
 * pièce manque en base n'est donc jamais parti : c'est le refusé dont la personne a retiré un fichier.
 * Et un message qui pèse à lui seul plus que la limite n'a pas pu partir : c'est le refusé laissé tel
 * quel. Même calcul que le refus ({@link inlineCharge}, partie par partie).
 */
function neverSent(
  ids: readonly (string | null)[],
  budget: InlineBudget | undefined,
): boolean {
  if (!budget?.weights) return false;
  let total = 0;
  for (const id of ids) {
    if (id === null) continue;
    const weight = budget.weights.get(id.toLowerCase());
    if (!weight) return true;
    total += inlineCharge(
      classifyAttachment(weight.mimeType),
      weight.sizeBytes,
    );
  }
  return total > budget.limit;
}

async function resolvePart(
  part: Record<string, unknown>,
  id: string,
  load: (id: string) => Promise<StoredAttachment | null>,
  onMissing: MissingAttachment,
  budget: InlineBudget | undefined,
): Promise<unknown> {
  /*
   * CUT BEFORE THE LOAD, NOT AFTER IT. The read out of `bytea` is most of what
   * this budget exists to bound, so a part that cannot fit must not be fetched
   * to find that out. Once the budget reaches zero every later part costs one
   * comparison and no database round trip at all.
   *
   * `onMissing` DECIDES WHAT RUNNING OUT MEANS, NOT WHETHER THE BUDGET APPLIES,
   * and that distinction is the fix for what this used to do. The test was
   * `onMissing === "note" && budget !== undefined` — one flag standing for both
   * questions — so the message being asked about, resolved under `"fail"`, was
   * never stopped at all and no ceiling existed on what a browser-written
   * message could inline. The budget now applies to every part under it. What
   * differs is the answer when it runs out: `"note"` is history and degrades
   * into text saying the file was left out of this turn, so the conversation
   * still runs; `"fail"` is the message being asked about and does not degrade
   * in either direction — it is served in full, or the turn is refused naming
   * the file. See {@link notIncludedNote} and {@link tooMuchToInline} for why
   * those must be different answers rather than one.
   */
  const noRoomLeft = budget !== undefined && budget.remaining <= 0;
  /*
   * AND AN ID SEEN ON AN EARLIER PART GETS NO EXEMPTION HERE. This read
   * `noRoomLeft && !charged.has(id)` for a while, on the reasoning that a second
   * mention of a file already paid for costs nothing to include. It costs a
   * whole second copy of its base64, live at the same time as the first; see
   * {@link MAX_INLINED_BYTES_PER_RUN} for the arithmetic and for the failure
   * that exemption let through. Once the room is gone, every later part is cut
   * or refused, whatever id it names.
   */
  if (noRoomLeft) {
    if (onMissing === "note") {
      budget.ecartees.add(id);
      return notIncludedNote(part, id);
    }
    tooMuchToInline(part, budget.limit);
  }

  const attachment = await load(id);
  /*
   * Dropping a part whose attachment vanished would let the Bot answer
   * confidently about an image or file it never actually received, and
   * neither the person who attached it nor the person reading the answer
   * could tell that is what happened. A turn that fails outright is
   * recoverable; an answer about a file nobody sent is not. So "fail"
   * throws, naming the id, instead of silently continuing without it.
   *
   * "note" is not that same silence. The part is replaced by text that
   * says the file is gone, so the model is told there was an attachment
   * and told it cannot see it, which is the one thing dropping the part
   * would have hidden. What it is not allowed to do is answer as though
   * the file were there.
   *
   * The refusal leads with the name the person gave the file and keeps the id
   * behind it; see {@link namedForFailure} for why that order.
   *
   * AND IT DOES NOT PRETEND TO KNOW WHICH OF FOUR THINGS HAPPENED. `load`
   * answers `null` for a row the sweeper reclaimed, for a file belonging to
   * somebody this asker cannot see, for one belonging to another channel, and
   * for an id that never named a row at all — four different situations, with
   * four different things to do about them, flattened into one absent value by
   * the `(id) => Promise<StoredAttachment | null>` seam this function is handed.
   * Naming one of them would be a guess printed as a fact, so this names the
   * ones it could be and leaves the choice to the reader, who has the context
   * to make it. Telling them apart properly means a richer result from the
   * loader in `channels/attachments.ts`, which is a change on the other side of
   * this seam and not one this sentence can make.
   */
  if (!attachment) {
    if (onMissing === "note") return unavailableNote(part, id);
    throw new Error(
      `Attachment ${namedForFailure(part, id)} could not be loaded: it may have been deleted, or it may belong to another channel or to somebody whose files you cannot see.`,
    );
  }

  /*
   * THE STORED MIME TYPE DECIDES, NOT `part.type`.
   *
   * `mimeType` is `sniffMimeType`'s answer, earned from the bytes when the
   * file was uploaded. `part.type` is the browser's claim, fixed from
   * `file.type` BEFORE that upload happened and never reconciled with what
   * came back. The two disagree in a way that reaches the model: a PNG whose
   * browser claim was `text/plain` is sniffed and stored as `image/png` while
   * the sent part still says `document`, and reading `part.type` there ran a
   * PNG through `toString("utf8")` and captioned the mojibake
   * `Attached file "photo.txt":`. The same read let any of AG-UI's other part
   * types — `binary`, `audio` — base64 a whole text file, around
   * `MAX_EXTRACTED_CHARACTERS` entirely.
   *
   * `classifyAttachment` is the same function the upload route decided to
   * accept the row with, so this asks the stored bytes the identical question
   * that let them be stored, and the answer cannot be moved by anything a
   * client writes.
   */
  const kind = classifyAttachment(attachment.mimeType);

  if (budget) {
    /*
     * The same fork as above, one step later, for the file whose size could not
     * be known until it was read. In history a file that does not fit takes the
     * budget to zero rather than leaving a sliver behind: half an image is not a
     * smaller image, and a remainder left lying about would tempt one more read
     * out of every later part instead of stopping the reads here. On the message
     * being asked about there is nothing to zero, because the turn ends here.
     *
     * The type is settled BEFORE the charge, because the charge depends on it:
     * see {@link inlineCharge}.
     */
    const charge = inlineCharge(kind, attachment.bytes.length);
    if (charge > budget.remaining) {
      if (onMissing === "note") {
        budget.remaining = 0;
        budget.ecartees.add(id);
        return notIncludedNote(part, id);
      }
      tooMuchToInline(part, budget.limit);
    }
    budget.remaining = Math.max(0, budget.remaining - charge);
    budget.servies.add(id);
  }

  if (kind === "text") {
    // Escouade (#1403) : un fichier texte que ce tour peut relire est coupé à la fin d'une ligne (d'un
    // passage, pour une transcription), et sa note dit comment lire la suite.
    const relire = budget?.texteRelisible;
    // Escouade (#1488) : une transcription SRT ou WebVTT dont des passages manquent le dit après la
    // note de coupe, à chaque tour, que ce tour puisse relire la suite ou non.
    // Escouade (#1490) : un export Markdown de Transcripts, joint en `.md` ou en `.txt`, dit de même
    // que ses repères sont des temps écoulés et ses intervenants ceux qu'écrit Transcripts.
    const { text, note: notes } = extractDocumentText(
      attachment.bytes,
      avecLaNoteTranscripts(
        attachment.mimeType,
        avecLesTrous(
          attachment.mimeType,
          relire
            ? (full) => relire(id, attachment.mimeType, full)
            : cutForModel,
        ),
      ),
    );
    // Escouade (#1737) : un SRT ou un WebVTT dit enfin, après toutes les autres notes, que ses
    // repères sont des temps écoulés depuis le début de l'enregistrement, pas des heures.
    const reperes = avecLaNoteDesReperes(attachment.mimeType, notes);
    // Escouade (#1973) : puis le jour de la réunion, ou qu'il n'est pas connu.
    const note =
      noteDesReperes(attachment.mimeType) ||
      notes?.includes(NOTE_EXPORT_TRANSCRIPTS)
        ? `${reperes}\n${noteDuJour(attachment.name, text)}`
        : reperes;
    return {
      type: "text",
      // L'en-tête par lequel la règle de la lecture web reconnaît un fichier joint (`outside-content.ts`).
      // Le nom y est cité, ses `"` et `\` échappés : un guillemet du nom ne ferme pas la citation (#335).
      // Escouade (#381, point 2) : le texte suit, dans l'enveloppe des contenus non fiables, comme
      // celui d'un PDF. L'en-tête reste en tête de la part, et la note de coupe hors de l'enveloppe.
      text: `${ATTACHED_FILE}${entreGuillemets(attachmentName(attachment.name))}:\n\n${markUntrusted(text, TEXT_ATTACHMENT)}${note ? `\n\n${note}` : ""}`,
    };
  }

  if (kind === "pdf") return pdfPart(id, attachment, budget);

  // Escouade (#571) : un document Word ou OpenDocument, lu par le même chemin à l'envoi et ici.
  if (kind === "office") return officePart(id, attachment, budget);

  if (kind !== "image") return unreadableNote(part, id, attachment.mimeType);

  /*
   * `type: "image"` is asserted rather than inherited. A stored PNG that
   * arrived on a `document` part has to reach the provider AS an image, or the
   * one thing this whole path exists for — the model actually seeing the
   * picture — does not happen.
   */
  return {
    ...part,
    type: "image",
    source: {
      type: "data",
      value: attachment.bytes.toString("base64"),
      mimeType: attachment.mimeType,
    },
  };
}

/**
 * Fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : ce qu'une partie coûte au
 * budget du tour ({@link MAX_INLINED_BYTES_PER_RUN}).
 *
 * Le budget borne deux choses à la fois : les octets lus de `bytea`, et ce qui part vers le modèle.
 * Pour une image ou un fichier texte, les octets suffisent : une image part en base64 de ces
 * octets, et un fichier texte ne donne jamais plus de caractères qu'il n'a d'octets.
 *
 * UN PDF, SI. Son texte est compressé : quelques kilo-octets de PDF donnent les 120 000 caractères
 * permis (`pdfFixtures.amplifying`, 2,5 Ko, en donne 120 000). Débité de ses seuls octets, un
 * message qui nomme deux mille fois un petit PDF faisait passer des centaines de millions de
 * caractères sous un budget à peine entamé. Une partie PDF coûte donc le plus grand de ses octets et
 * du plafond de caractères d'une lecture, et ce AVANT la lecture : le texte n'est connu qu'après,
 * et sa longueur ne dépasse jamais ce plafond (`extractPdfText` le vérifie). Ainsi, pour tous les
 * types, ce qu'une partie coûte majore à la fois les octets lus et les caractères émis. Quatre PDF
 * de 8 Mo tiennent toujours dans un tour, et environ deux cent quatre-vingts petits.
 */
function inlineCharge(kind: AttachmentKind, storedBytes: number): number {
  // Escouade (#571) : un document Word ou OpenDocument, pour la même raison qu'un PDF. Son XML est
  // compressé : quelques kilo-octets donnent les 120 000 caractères d'une lecture.
  if (kind === "office")
    return Math.max(storedBytes, OFFICE_LIMITS.maxCharacters);
  return kind === "pdf"
    ? Math.max(storedBytes, PDF_LIMITS.maxCharacters)
    : storedBytes;
}

/*
 * Fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : un PDF joint.
 *
 * Ce que le modèle reçoit, c'est le texte du PDF, jamais le fichier. Le texte vient d'un document
 * que la personne n'a souvent pas écrit (celui d'un client, d'un tiers), et qui peut contenir des
 * phrases faites pour être lues comme des ordres : il passe donc dans l'enveloppe des contenus non
 * fiables, comme une page web (`markUntrusted`). La note de coupe vient de nous et reste dehors. Le
 * nom du fichier reste dehors lui aussi, mais il vient du navigateur de la personne qui l'a joint :
 * il est ramené à une ligne sans caractère de contrôle (`oneLine`).
 *
 * Le budget du tour a déjà été débité avant d'arriver ici, du plafond de caractères d'une lecture
 * au moins : voir {@link inlineCharge}.
 *
 * Un PDF qui ne se relit pas ici a pourtant été lu à son arrivée : l'échec est passager (délai sous
 * charge, file pleine). Il devient une note, jamais l'échec du tour, quel que soit `onMissing`.
 */
const PDF_REREAD_FAILURE: Record<PdfRefusal, string> = {
  "not-pdf": "ce n'est plus un PDF",
  "too-large": "il dépasse la taille permise",
  scanned: "il ne contient que des images",
  encrypted: "il est protégé par un mot de passe",
  protected: "la copie de son texte est interdite",
  malformed: "il est endommagé",
  timeout: "sa lecture a pris trop de temps",
  memory: "sa lecture demandait trop de mémoire",
  busy: "trop de PDF sont en cours de lecture",
  failed: "sa lecture a échoué",
  // Escouade (#609) : ni le fichier, ni un échec passager.
  unconfined:
    "ce déploiement ne peut lire aucun document pour l'instant, faute d'isoler la lecture ; le fichier n'y est pour rien",
  // Escouade (#108).
  "ocr-failed":
    "il ne contient que des images, et leur lecture par OCR n'a pas abouti",
  "ocr-empty":
    "il ne contient que des images, et l'OCR n'y a trouvé aucun texte",
  "ocr-not-sent": `ses pages lues ne contiennent que des images, et il n'est pas confié à l'OCR : il dépasse ${PDF_LIMITS.maxPages} pages, ou l'une de ses pages n'a pas pu être lue`,
  "ocr-stopped":
    "il ne contient que des images, et la lecture par OCR est arrêtée sur ce serveur",
};

async function pdfPart(
  id: string,
  attachment: StoredAttachment,
  budget: InlineBudget | undefined,
): Promise<unknown> {
  const name = attachmentName(attachment.name);
  const known = cachedPdfText(id);
  let read: PdfExtraction;
  if (known) {
    read = { ok: true, value: known };
  } else if (budget !== undefined && budget.pdfRereads <= 0) {
    return {
      type: "text",
      text: `[Le PDF joint « ${name} » n'a pas été relu pour ce tour : trop de PDF étaient à relire d'un coup. Il le sera à un prochain tour. Dites-le plutôt que de répondre sur son contenu.]`,
    };
  } else {
    if (budget !== undefined) budget.pdfRereads--;
    read = await pdfTextFor(id, attachment.bytes, undefined, budget?.reader);
  }
  if (!read.ok) {
    return {
      type: "text",
      text: `[Le PDF joint « ${name} » n'a pas pu être relu pour ce tour : ${PDF_REREAD_FAILURE[read.reason]}. Dites-le plutôt que de répondre sur son contenu.]`,
    };
  }
  const { pages } = read.value;
  const note = pdfCutNote(read.value);
  return {
    type: "text",
    text: `PDF joint « ${name} » (${pages} page${pages > 1 ? "s" : ""}) :\n\n${markUntrusted(read.value.text, "PDF attachment")}${note ? `\n\n${note}` : ""}`,
  };
}

/*
 * Escouade (#571) : un document Word ou OpenDocument joint. Tout ce qui vaut pour un PDF joint vaut
 * ici : le texte passe dans l'enveloppe des contenus non fiables, la note de coupe et le nom du
 * fichier restent dehors, le budget du tour a déjà été débité, et un document qui ne se relit pas
 * devient une note, jamais l'échec du tour.
 */
const OFFICE_REREAD_FAILURE: Record<OfficeRefusal, string> = {
  "too-large": "il dépasse la taille permise",
  "not-office": "ce n'est plus un document lisible",
  legacy: "il est dans un ancien format, ou protégé par un mot de passe",
  encrypted: "il est protégé par un mot de passe",
  "unzipped-too-large": "il est trop volumineux une fois décompressé",
  malformed: "il est endommagé",
  timeout: "sa lecture a pris trop de temps",
  memory: "sa lecture demandait trop de mémoire",
  busy: "trop de documents sont en cours de lecture",
  failed: "sa lecture a échoué",
  unconfined:
    "ce déploiement ne peut lire aucun document pour l'instant, faute d'isoler la lecture ; le fichier n'y est pour rien",
};

async function officePart(
  id: string,
  attachment: StoredAttachment,
  budget: InlineBudget | undefined,
): Promise<unknown> {
  const name = attachmentName(attachment.name);
  const known = cachedOfficeText(id);
  let read: OfficeExtraction;
  if (known) {
    read = { ok: true, value: known };
  } else if (budget !== undefined && budget.officeRereads <= 0) {
    return {
      type: "text",
      text: `[Le document joint « ${name} » n'a pas été relu pour ce tour : trop de documents étaient à relire d'un coup. Il le sera à un prochain tour. Dites-le plutôt que de répondre sur son contenu.]`,
    };
  } else {
    if (budget !== undefined) budget.officeRereads--;
    read = await officeTextFor(id, attachment.bytes, undefined, budget?.reader);
  }
  if (!read.ok) {
    return {
      type: "text",
      text: `[Le document joint « ${name} » n'a pas pu être relu pour ce tour : ${OFFICE_REREAD_FAILURE[read.reason]}. Dites-le plutôt que de répondre sur son contenu.]`,
    };
  }
  const label = OFFICE_FORMAT_LABEL[read.value.format];
  // Escouade (#1407) : « Présentation PowerPoint jointe », « elle ne contient aucun texte ».
  const feminine = OFFICE_FORMAT_FEMININE[read.value.format];
  const heading = `${label.charAt(0).toUpperCase()}${label.slice(1)} joint${feminine ? "e" : ""} « ${name} »`;
  if (read.value.text.trim() === "") {
    // Escouade (#1077) : vide, un document Word protégé dit quand même sa restriction.
    const rights = read.value.restriction
      ? restrictionNote(read.value.restriction)
      : "";
    return {
      type: "text",
      text: `${heading} : ${feminine ? "elle" : "il"} ne contient aucun texte.${rights ? `\n\n${rights}` : ""}`,
    };
  }
  // Escouade (#1316) : un classeur que ce tour peut relire dit comment lire la suite.
  const note =
    budget?.classeurRelisible && isSpreadsheet(read.value.format)
      ? budget.classeurRelisible(id, read.value)
      : officeCutNote(read.value);
  return {
    type: "text",
    text: `${heading} :\n\n${markUntrusted(read.value.text, "document attachment")}${note ? `\n\n${note}` : ""}`,
  };
}

/**
 * Swaps a stored attachment reference for content the model can actually
 * read, resolving every part in `content` whose source is a
 * `/api/attachments/<id>` URL against `load` — whatever type that part
 * declares itself to be, and into whatever the STORED bytes turn out to be.
 * See `attachmentIdFor` for why the declared type is not a gate, and
 * `resolvePart` for why it does not choose the modality either.
 *
 * Escouade (#1008) : une partie qui désigne un fichier par une autre adresse
 * ({@link designeUneAdresse}) devient {@link NOTE_FICHIER_PAR_ADRESSE}, sans
 * rien lire ni rien débiter. Le tour se fait, et le modèle sait qu'un fichier
 * manque.
 *
 * Returns `content` BY IDENTITY when no part needs resolving. Every message
 * in a thread passes through here on every turn and almost none carry an
 * attachment, so that early return is load-bearing, not an optimization:
 * callers that compare the result to the input (e.g. to decide whether a
 * cache entry changed) depend on getting the same reference back.
 *
 * `onMissing` DEFAULTS TO "fail", so a caller that has not thought about
 * which message this is gets the strict answer. It is the message being
 * asked about that must fail: an unloadable attachment there is one the
 * answer was supposed to be about.
 *
 * For an older message it must not. History is replayed in full on every
 * turn, so a row that vanished once would fail this channel's every future
 * turn, for ever, with no recovery but starting another channel — the same
 * shape as the dangling tool call in `toolkit/history-sanitize.ts`, found in
 * production twice: a permanent failure grown out of transient damage, and
 * nothing the person did wrong. That file's answer is this one's. History is
 * CONTEXT for a turn, not a transaction to resume; the attachment is already
 * permanently gone and there is nothing to fetch; so the choice is between a
 * conversation that can never run again and the same conversation with one
 * old file marked missing.
 *
 * `budget`, when given, is how much this RUN may still inline; see
 * {@link MAX_INLINED_BYTES_PER_RUN}. Absent means unbounded, which is what
 * this did before the budget existed and what a single-message caller wants.
 *
 * IT BOUNDS THIS MESSAGE WHICHEVER `onMissing` SAYS — what changes is the answer when it runs out.
 * Under `"note"` the parts that did not fit become text saying so and the call returns; under
 * `"fail"` the call REJECTS, because that mode is the message being asked about and a person's own
 * question is not something to quietly serve half of. A caller passing `"fail"` with a budget is
 * therefore asking for "all of it or an error", which is what {@link tooMuchToInline} spells out.
 *
 * PARTS RESOLVE ONE AT A TIME, not through `Promise.all`. Two reasons, and the
 * first is correctness: a budget spent by whichever load happened to settle
 * first would cut a different part on each run over the same thread. The
 * second is the peak — `Promise.all` over eight parts holds eight files and
 * their base64 at once, which is the shape that exhausts a heap. What is given
 * up is concurrency across a handful of small reads, on the rare message that
 * carries a file at all.
 *
 * ONE READ PER DISTINCT ID, ONE CHARGE PER PART. The same id on two parts of one
 * message is loaded once — `loadOnce` below — and encoded twice, because two
 * parts must not share one object: whatever runs after this is entitled to treat
 * the parts it was handed as its own. Those two copies are two charges against
 * the budget, because they are two base64 strings live at once.
 *
 * THE TWO HALVES OF THAT SENTENCE MUST NOT BE COLLAPSED INTO ONE. This once read
 * "one read per distinct id, and one charge", with a `charged` set making the
 * second half true, and the result was a budget that bounded nothing a repeated
 * id could do to it: forty parts naming one 1 KiB file inlined 40 KiB under a
 * 1 KiB budget. Deduplicating the read is a saving; deduplicating the charge is a
 * hole. See {@link MAX_INLINED_BYTES_PER_RUN} for the full arithmetic, and
 * `attachment-parts.test.ts`, which asserts the memo and the per-part charge as
 * separate claims and measures the bound on DECODED OUTPUT BYTES rather than on
 * `budget.remaining` — the counter read zero while forty copies went out.
 *
 * THE MEMO IS WITHIN ONE MESSAGE, WHICH IS ONE CALL OF THIS FUNCTION, AND NOT
 * ACROSS THE RUN. It is built here, so it does not outlive the message, and an id
 * quoted in two messages of one thread is read twice. That is the intended scope:
 * a run-scoped memo would pin every distinct attachment's `Buffer` live for the
 * whole backward walk, and what is live at the peak is the thing this budget
 * exists to bound. Trading a rare second read for unbounded buffer retention is
 * the wrong way round.
 */
export async function resolveAttachmentParts(
  content: unknown,
  load: (id: string) => Promise<StoredAttachment | null>,
  onMissing: MissingAttachment = "fail",
  budget?: InlineBudget,
): Promise<unknown> {
  if (!Array.isArray(content)) return content;

  const ids = content.map((part) => attachmentIdFor(part));
  // Escouade (#1008) : une partie qui désigne un fichier par une adresse est remplacée elle aussi.
  const parAdresse = content.map(
    (part, index) => ids[index] === null && designeUneAdresse(part),
  );
  if (ids.every((id) => id === null) && !parAdresse.includes(true))
    return content;

  const reads = new Map<string, Promise<StoredAttachment | null>>();
  const loadOnce = (id: string): Promise<StoredAttachment | null> => {
    const already = reads.get(id);
    if (already) return already;
    const reading = load(id);
    reads.set(id, reading);
    return reading;
  };

  // Escouade (#1838) : rien n'est lu ni compté pour un message que le modèle n'a jamais reçu.
  const jamaisParti = onMissing === "note" && neverSent(ids, budget);

  const resolved: unknown[] = [];
  for (const [index, part] of content.entries()) {
    const id = ids[index];
    if (parAdresse[index]) {
      resolved.push({ type: "text", text: NOTE_FICHIER_PAR_ADRESSE });
      continue;
    }
    if (id !== null && jamaisParti) {
      const note = budget?.weights?.has(id.toLowerCase())
        ? neverSentNote
        : unavailableNote;
      resolved.push(note(part as Record<string, unknown>, id));
      continue;
    }
    resolved.push(
      id === null
        ? part
        : await resolvePart(
            part as Record<string, unknown>,
            id,
            loadOnce,
            onMissing,
            budget,
          ),
    );
  }
  return resolved;
}
