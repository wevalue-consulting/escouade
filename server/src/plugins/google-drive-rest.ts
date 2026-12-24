import {
  MAX_OFFICE_BYTES,
  mediaTypeOf,
  SRT_MIME,
} from "@openbot/shared/attachments";
import { NOT_IN_TEXT } from "../channels/attachment-mime";
import { noteDesReperesLus } from "../channels/reperes-transcription";
import { cutAtCodeUnits } from "../channels/text";
import {
  type ContenuSource,
  type SourceLue,
  sourceLue,
} from "../documents/copie-modifiee";
import {
  type DroitsSource,
  droitsGoogleDrive,
  droitsIllisibles,
} from "../documents/droits-source";
import {
  claimsToBeOfficeText,
  officeToolResult,
  officeWithoutReader,
  readBytesAtMost,
  SHEET_START_PROPERTIES,
  sheetStartArgument,
  sheetStartRefusal,
  TEXT_START_PROPERTIES,
  textStartArgument,
  textStartRefusal,
} from "../documents/office-result";
import {
  claimsToBeLegacyOffice,
  claimsToBeOffice,
  claimsToBeSpreadsheet,
  officeFileRefusal,
} from "../documents/office-text";
import { surUneLigne } from "../documents/pdf-text";
import { appsPage } from "../edition";
import { avecArret, delaiOuArret } from "./arret-des-appels";
import {
  MAX_COMPUTER_FILE_BYTES,
  type SaveFileToComputer,
  saveDownloadedFile,
} from "./fichier-ordinateur";
import {
  commeLu,
  luEnEntier,
  markdownLine,
  markdownLinkText,
  markdownText,
  messageDuReseau,
  PORTE_UNE_ADRESSE,
  reseauDit,
} from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import {
  MAX_START_LINE,
  readLines,
  START_LINE_SCHEMA,
  startLineOf,
  type TextLines,
  textFileUnderExcelType,
  textLinesNote,
} from "./text-lines";
import { transientFailure } from "./transient";

/**
 * Google Drive, reached over its ordinary REST API instead of its MCP server.
 *
 * WHY THIS EXISTS. Google publishes a hosted MCP server for Drive, `drivemcp.googleapis.com`, and
 * pointing the catalogue at it was the original design: a vendor-maintained server needs no code
 * here at all. It is gated behind the Google Workspace Developer Preview Program, and refuses an
 * unenrolled project with `The caller does not have permission` — a statement about the project,
 * not the credential, so every check available locally says the setup is correct. It is.
 *
 * The REST API underneath has been generally available since 2015. So this trades "no code" for "no
 * dependency on a preview", which for a connector people rely on is the better side of the trade.
 *
 * WHAT MAKES IT SWAPPABLE. This module implements the interface {@link ./mcp} already had —
 * `listTools` and `callTool`, same shapes — rather than inventing one for itself. MCP is therefore
 * not the default with an exception carved out of it; both are implementations of the same contract,
 * chosen per catalogue entry by {@link ./access} and looked up in {@link ./transport}. Going back to
 * the MCP server when the preview opens is one field on one entry, with nothing else in the system
 * aware it changed.
 *
 * The TOOL NAMES are deliberately the ones Google's MCP server advertises, character for character.
 * A grant is stored as `google-drive/search_files`, so keeping the names identical means every grant
 * an administrator has already made keeps working across the swap, in either direction. Diverging
 * here would silently turn switching transports into re-granting every tool on every Bot.
 *
 * Read-only, and only the tools that can be implemented faithfully. Google's MCP server also
 * advertises writes; the `drive.readonly` scope refuses them, and nothing here offers them.
 */

/** Long enough for a slow listing, short enough that a Bot's turn is not held open on it. */
const REQUEST_TIMEOUT_MS = 30_000;

/** How many files a listing returns before the model is reading a directory rather than an answer. */
const PAGE_SIZE = 25;

/**
 * The fields asked for, rather than Drive's default.
 *
 * Drive returns a thin projection unless asked, and `webViewLink` is the one worth naming: a result
 * carrying it lets a Bot cite a file as a link somebody can open, which is the difference between an
 * answer and an assertion about an answer.
 */
const FILE_FIELDS =
  "id,name,mimeType,modifiedTime,webViewLink,size,owners(emailAddress)";

/**
 * Shared drives as well as My Drive.
 *
 * Drive leaves shared drive items out of every `files.get` and `files.list` that does not say it
 * supports them. A company's documents often live in shared drives, so a file the person could open
 * came back from `get_file_metadata` and `read_file_content` as a 404 "File not found", and never
 * came back from a search at all. The listing also has to ask for those items. It keeps Drive's
 * default `user` corpus, which Google recommends over `allDrives`.
 */
const SHARED_DRIVES = { supportsAllDrives: "true" } as const;
const SHARED_DRIVE_ITEMS = {
  ...SHARED_DRIVES,
  includeItemsFromAllDrives: "true",
} as const;

/**
 * Google's editor formats, and the plain-text export each one has.
 *
 * A Doc has no bytes to download — `alt=media` refuses it — so it has to be exported. Anything not
 * in here is a real file and is fetched directly.
 *
 * A Map, because the type comes off a file somebody else uploaded and named. Asked of a plain
 * object, `toString` is answered with `Object.prototype.toString`: truthy, so the file is taken for
 * an editor format, the refusal below is skipped, and that function is sent to Google as the format
 * to export to.
 */
const EXPORTABLE: ReadonlyMap<string, string> = new Map([
  ["application/vnd.google-apps.document", "text/plain"],
  ["application/vnd.google-apps.spreadsheet", "text/csv"],
  ["application/vnd.google-apps.presentation", "text/plain"],
]);

/**
 * What this adapter offers, as the same shape a server would have answered `tools/list` with.
 *
 * Static, and that is the point of difference from MCP: there is no remote list to discover, so
 * `refreshTools` records what this code can actually do. A tool listed here that the dispatcher
 * below does not handle would be advertised to a model and then fail, so the two are kept adjacent.
 */
const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "search_files",
    description:
      "Search the files in your Google Drive by name and full text. Returns matching files with their names, types, last modified times and links.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "What to look for, in file names and file contents.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "list_recent_files",
    description:
      "List the files in your Google Drive that changed most recently, newest first.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_file_metadata",
    description:
      "Get the name, type, size, owner, last modified time and link for one file, by its id.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "The file's Drive id." },
      },
      required: ["fileId"],
    },
  },
  {
    name: "read_file_content",
    description:
      "Lit un fichier de Google Drive. Google Docs, Sheets et Slides sont exportés en texte. Pour lire la suite d'un texte ou d'un export, indiquez la ligne de départ. Les documents Word et OpenDocument sont lus en Markdown, les classeurs Excel et OpenDocument cellule par cellule avec leur feuille, les présentations PowerPoint et OpenDocument diapositive par diapositive avec leurs notes. Pour lire la suite d'un grand classeur, indiquez la feuille et la cellule de départ (startSheet, startCell) que donne la note de coupe ; celle d'un long document ou d'une longue présentation, le caractère de départ (startCharacter) qu'elle donne.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Identifiant du fichier." },
        startLine: START_LINE_SCHEMA,
        ...SHEET_START_PROPERTIES,
        ...TEXT_START_PROPERTIES,
      },
      required: ["fileId"],
    },
  },
  {
    name: "save_file_to_computer",
    description:
      "Copie le fichier original sur l'ordinateur du collègue IA. Rend le chemin, la taille et l'empreinte SHA-256.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Identifiant du fichier." },
      },
      required: ["fileId"],
    },
  },
]);

/**
 * `signal` : Escouade (#379), l'arrêt du tour. Chaque requête s'arrête avec lui, corps compris :
 * tout ici est une lecture (`arret-des-appels.ts`).
 *
 * `actorId` : Escouade (#571), la personne pour qui on lit, que le transport passe à chaque
 * connecteur (`plugin-store/calls.ts`). Un document Word ou OpenDocument se lit dans sa voie.
 */
type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  saveFileToComputer?: SaveFileToComputer;
  signal?: AbortSignal;
};

/**
 * No credential is needed to know what this adapter can do, because the answer is in this file.
 *
 * This is not a detail. Assuming otherwise made configuring Drive a four-stop journey: an
 * administrator enabling the connector was refused at "refresh tools" until they had gone to their
 * own settings page and connected a personal Google account, whose token was then handed to
 * {@link listTools} — which ignores it — and thrown away. The gate was real and the work behind it
 * was not.
 */
export const listNeedsCredential = false;

/** This list is this file, so every start brings the saved copy up to date with it. */
export const listIsThisCode = true;

/** The same list for everybody, because this adapter's capability is this code rather than a server. */
export async function listTools(_connection: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

/**
 * La forme d'un code court de Google : une lettre, puis des lettres, des chiffres ou `_`, 63
 * caractères au plus. Elle couvre les deux formes que Google écrit : la `reason` d'un `ErrorInfo`
 * (`SERVICE_DISABLED` ; AIP-193 la veut en majuscules, `[A-Z][A-Z0-9_]+[A-Z0-9]`, 63 caractères au
 * plus) et celle de `errors[]`, que documente le guide des erreurs de Drive (`accessNotConfigured`,
 * `insufficientFilePermissions`, `download_restricted_for_revision`).
 */
const CODE_COURT = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

/**
 * Escouade (#519, point 1) : une valeur venue d'un tiers, recopiée seulement si elle a la forme
 * d'un code court ({@link CODE_COURT}), sinon une chaîne vide. Sert au refus de Google Drive
 * ({@link codeCourtDuRefus}) et à celui de Microsoft 365 (`error.code` de Graph, `graph()` de
 * `microsoft-graph.ts`) : la même forme, pour la même raison.
 */
export function codeCourt(valeur: unknown): string {
  return typeof valeur === "string" && CODE_COURT.test(valeur) ? valeur : "";
}

/**
 * Escouade (#519, point 5) : un champ de Drive (le nom d'un fichier, son type) qu'un texte d'échec
 * recopie, ou une chaîne vide quand il porte une adresse, lue comme le détail d'une erreur la lit
 * (`PORTE_UNE_ADRESSE`, sur `commeLu`). Qui dépose un fichier choisit son nom, et son type à
 * l'envoi. Un texte d'échec va au modèle et au registre (`failure` de `mcp.call_failed`, gardé tel
 * quel pour un connecteur d'Escouade) : le nom y passait échappé et sur une ligne, adresse comprise.
 * Le texte nomme alors le fichier par son identifiant, et le type par `binary`.
 *
 * Escouade (#514, revue de la PR 525) : la règle ne lit que le début d'un texte (`commeLu`), et le
 * champ est recopié entier, sans borne jusqu'au modèle. Un champ plus long que ce qu'elle lit est
 * donc tenu pour une adresse (`luEnEntier`) : sur le doute, rien ne sort.
 */
function sansAdresse(champ: string): string {
  return luEnEntier(champ) && !PORTE_UNE_ADRESSE.test(commeLu(champ))
    ? champ
    : "";
}

/**
 * Escouade (#460, point 3) : le code court qu'un refus de Google porte avec sa phrase, ou une chaîne
 * vide. Celui d'un `ErrorInfo` (`error.details[]`, `@type` `type.googleapis.com/google.rpc.ErrorInfo`)
 * d'abord, puis celui de la première entrée de `error.errors[]`.
 *
 * Il rend la cause que la phrase ne peut plus dire quand elle porte une adresse (#412) : pour l'API
 * non activée, Google écrit `SERVICE_DISABLED` et `accessNotConfigured`, et met l'adresse de la
 * console dans sa phrase, dans `extendedHelp`, dans `metadata.activationUrl` et dans les liens
 * d'aide, qui ne sont jamais lus.
 *
 * LA RÈGLE DU DÉTAIL D'UNE ERREUR, PAR UNE VALEUR CONNUE : un code n'est recopié que s'il a la forme
 * {@link CODE_COURT}. Il tient alors sur une ligne, en 63 caractères au plus, et ne peut porter aucun
 * caractère que `markdownText` échapperait, ni rien de ce qui fait une adresse (`/`, `\`, `:`, `.`) :
 * l'échapper ne changerait rien. Toute autre valeur (une phrase, une adresse, du Markdown) est
 * ignorée, et le refus garde son statut seul.
 */
function codeCourtDuRefus(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const { details, errors } = error as { details?: unknown; errors?: unknown };
  const candidats: unknown[] = [];
  if (Array.isArray(details))
    for (const detail of details)
      if (
        detail &&
        typeof detail === "object" &&
        (detail as { "@type"?: unknown })["@type"] ===
          "type.googleapis.com/google.rpc.ErrorInfo"
      )
        candidats.push((detail as { reason?: unknown }).reason);
  if (Array.isArray(errors) && errors[0] && typeof errors[0] === "object")
    candidats.push((errors[0] as { reason?: unknown }).reason);
  return candidats.map(codeCourt).find((code) => code !== "") ?? "";
}

/**
 * One request to Drive, with the caller's own token.
 *
 * `token` is never optional in practice here — Drive is `user-oauth`, so the store has already
 * refused a call with nobody's credential before this module is reached — but it is typed optional
 * by the shared connection shape, so a missing one is named rather than sent as `Bearer undefined`.
 */
async function request(
  connection: Connection,
  path: string,
  query: Record<string, string>,
  /*
   * Escouade (#74) : `manual` pour la lecture du compte au retour d'un consentement, qui ne suit
   * aucune redirection (une réponse 3xx n'est pas `ok`, donc un refus). Les autres lectures gardent
   * le comportement qu'elles avaient.
   */
  redirect: RequestRedirect = "follow",
): Promise<{ ok: true; response: Response } | { ok: false; message: string }> {
  if (!connection.token) {
    return { ok: false, message: "No credential was available for this call." };
  }

  const url = new URL(`${connection.url.replace(/\/+$/, "")}${path}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${connection.token}` },
      redirect,
      signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
    });
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.name === "TimeoutError"
          ? "Google Drive did not answer in time."
          : `Google Drive could not be reached${reseauDit(error)}`,
    };
  }

  if (!response.ok) {
    /*
     * Google's own sentence, kept when it can be: it says which file is missing, which scope is
     * short, which quota ran out. Dropping it once already cost a diagnosis.
     *
     * Escouade (#412, point 1) : mais pas tel quel. Il arrivait au modèle, à l'écran et au registre
     * (`failure` de `mcp.call_failed`) sur plusieurs lignes, sans borne, son Markdown lu, et souvent
     * avec l'adresse de la console. Il suit la règle du détail d'une erreur (PR 377, par
     * `messageDuReseau`) : une ligne, 300 caractères, échappé, et pas recopié du tout s'il porte une
     * adresse. Ce que cela coûte : le 403 le plus courant, l'API Drive non activée sur le projet,
     * nomme l'API et donne l'adresse de la console dans la même phrase, qui n'est donc pas recopiée.
     *
     * Escouade (#460, point 3) : sa cause revient par le code court que Google joint au refus
     * ({@link codeCourtDuRefus}), après le statut : `(403, SERVICE_DISABLED)`. Le guide de Google
     * Drive dit à quelle étape il renvoie (`docs/amont-openbot/plugins/google-drive.md`).
     *
     * Escouade (#460, point 2) : le corps est lu par morceaux et borné, comme celui d'un refus de
     * Docs ou de Fichiers (`jsonWithin`, 20 000 caractères) : `response.text()` gardait tout le corps
     * en mémoire, quelle qu'en soit la taille, dans le processus qui sert tout le monde, pour n'en
     * garder que 300 caractères. Par `readOpening`, de ce fichier, à la même borne
     * (`MAX_RESULT_CHARS`) : `jsonWithin` vit dans `lasuite-docs.ts`, qui importe déjà ce fichier, et
     * l'importer en retour ferait un cycle. Un corps plus long, coupé en route ou illisible ne dit
     * que le statut.
     */
    const lu = await readOpening(response).catch(() => null);
    let detail = "";
    let code = "";
    if (lu && !lu.cut) {
      try {
        const parsed = JSON.parse(lu.text) as {
          error?: { message?: unknown };
        } | null;
        if (typeof parsed?.error?.message === "string")
          detail = messageDuReseau(parsed.error.message);
        code = codeCourtDuRefus(parsed?.error);
      } catch {
        // Not JSON. The status alone is still worth saying.
      }
    }
    const statut = code ? `${response.status}, ${code}` : `${response.status}`;
    return {
      ok: false,
      message: detail
        ? `Google Drive refused this request (${statut}): ${detail}`
        : `Google Drive refused this request (${statut}).`,
    };
  }

  return { ok: true, response };
}

/**
 * Escouade (#74) : l'adresse du compte Google auquel ce jeton appartient (`about.get`, champ
 * `user.emailAddress`), ou null quand Drive ne la dit pas. Lue au retour d'un consentement, avant de
 * ranger le jeton (`./account-check`).
 *
 * Le scope déjà accordé suffit : `about.get` accepte `drive.readonly`
 * (https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get, lu le 2026-12-06).
 * Ni `openid`, ni `email`, ni `userinfo` : les demander obligerait chaque personne à consentir de
 * nouveau. Même hôte que les outils (`www.googleapis.com`), aucune redirection suivie.
 *
 * Google ne rend que l'adresse principale du compte, jamais ses alias : une personne dont l'adresse
 * dans Escouade est un alias de son compte Google, ou qui connecte un compte Google à une autre
 * adresse, est refusée. Le guide du RSSI le dit.
 */
export async function accountOf(
  connection: Connection,
): Promise<readonly string[] | null> {
  const answer = await request(
    connection,
    "/about",
    { fields: "user(emailAddress)" },
    "manual",
  );
  if (!answer.ok) return null;
  const body = (await answer.response.json().catch(() => null)) as {
    user?: { emailAddress?: unknown };
  } | null;
  const email = body?.user?.emailAddress;
  return typeof email === "string" && email.trim() !== "" ? [email] : null;
}

/**
 * Whether this type's bytes can be read as text at all.
 *
 * An allow list, not a deny list. New binary formats appear constantly and each one added to a deny
 * list is a format that reached a model as mojibake first; the textual families are few and stable.
 * `application/*` is deliberately not included wholesale — it holds JSON and XML, and also PDFs,
 * archives and every office format.
 */
export function isTextual(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const type = mimeType.split(";")[0].trim().toLowerCase();
  if (type.startsWith("text/")) return true;
  return [
    "application/json",
    "application/xml",
    "application/xhtml+xml",
    "application/javascript",
    "application/x-ndjson",
    "application/yaml",
    "application/x-yaml",
    "application/sql",
    "application/toml",
  ].includes(type);
}

type DriveFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
  owners?: { emailAddress?: string }[];
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
};

const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

/**
 * One file as a line a model can quote.
 *
 * The id is included because every other tool here takes one, and a model that has just been shown a
 * file it cannot then read is a dead end it will try to talk its way out of.
 */
/**
 * A field somebody else wrote (a name, a type, an owner), on one line and without the invisible
 * characters `cleanText` drops (Escouade, #346): the rule of the other connectors' one-line fields
 * (`surUneLigne`). Without it, a line break in a name opened a new line, where the line-start escape
 * no longer held and a heading or a quote started again, and split the link of a name that has one.
 */
function oneLine(value: string | undefined): string {
  return surUneLigne(value ?? "").trim();
}

function fileLine(file: DriveFile): string {
  const name = oneLine(file.name) || "(untitled)";
  /*
   * A markdown link, not a bare URL beside a name.
   *
   * This is K1's acceptance criterion rather than decoration: "the answer carries a link that opens
   * the actual file". Tool results are drawn through a markdown renderer, so a link is a link a
   * reader can click, and one the model can carry into its own prose when it cites the file. A bare
   * URL depends on the renderer choosing to autolink, and reads as noise when it does not.
   *
   * The name is escaped (`markdownLinkText`) because a `]` in a file name would otherwise close the
   * link text early, and a `\`, a backtick or a `<` could send the link to an address written later
   * on the line (Escouade, review of PR 332). Without a link, the name opens the line and is escaped
   * as a line (`markdownLine`), and so is the type an uploader may have set (Escouade, #346).
   */
  const parts = [
    file.webViewLink
      ? `[${markdownLinkText(name)}](${file.webViewLink})`
      : markdownLine(name),
  ];
  const type = oneLine(file.mimeType);
  if (type) parts.push(markdownText(type));
  if (file.modifiedTime) parts.push(`modified ${file.modifiedTime}`);
  // Kept even though the link carries it: every other tool here takes an id, and a model that has
  // to parse one out of a URL will sometimes get it wrong.
  if (file.id) parts.push(`id: ${file.id}`);
  return `- ${parts.join(" · ")}`;
}

/**
 * Only files that are not in the trash.
 *
 * `files.list` returns trashed files unless the query says otherwise, so a document somebody had
 * thrown away came back as a match, or as a recent file, with nothing in its line to say it was in
 * the trash, and a model answers from what it is handed. A file read by its id is still read, trashed
 * or not: that is a request for that file.
 */
const NOT_TRASHED = "trashed = false";

/**
 * A Drive query string built from what somebody typed.
 *
 * The quote is escaped, not stripped. Drive's `q` syntax delimits with single quotes, so an
 * apostrophe in a search term would otherwise end the clause and change the query's meaning —
 * searching for `don't` would become a syntax error at best, and at worst a different search than
 * the one asked for. Escaped, a term is only ever a term.
 *
 * Bracketed, so the {@link NOT_TRASHED} joined to it applies to both halves of the `or`.
 */
const driveQuery = (query: string) => {
  const escaped = query.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `(name contains '${escaped}' or fullText contains '${escaped}') and ${NOT_TRASHED}`;
};

/**
 * Text as an MCP result, through the one function that decides what a model is told.
 *
 * Reused rather than reimplemented so the empty case and the size cap behave identically across both
 * transports. The empty case is the one that matters: a search that matched nothing has to SAY so,
 * because an empty string reads to a model as "the tool had nothing to say" and gets filled in from
 * memory — which for a knowledge connector is the exact failure the lane exists to prevent.
 *
 * `cut` is true when reading stopped before the file ended (see {@link readOpening}), so the file's
 * full length is not known and is not claimed.
 */
export function asResult(text: string, cut = false): McpCallResult {
  const joined = text.trim();
  if (joined === "") {
    return {
      text: "The tool returned no content. Nothing was found, so there is nothing here to answer from.",
      isError: false,
      truncated: false,
    };
  }
  if (joined.length <= MAX_RESULT_CHARS && !cut) {
    return { text: joined, isError: false, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(joined, MAX_RESULT_CHARS)}\n\n[truncated: ${cut ? "the file is longer than this" : `the tool returned ${joined.length} characters`}]`,
    isError: false,
    truncated: true,
  };
}

/**
 * As much of a file's text as a result can show, and whether there was more.
 *
 * `response.text()` held the whole download as one string before all but its opening was dropped,
 * so a 200 MB log raised the process's memory by more than 600 MB to return 20,000 characters, on
 * the same process that serves everybody else. Reading stops once there is more than a result can
 * carry, and the rest of the body is cancelled rather than downloaded.
 *
 * Decoded the way `response.text()` decodes: UTF-8, with a byte order mark dropped and anything
 * malformed replaced.
 */
export async function readOpening(
  response: Response,
): Promise<{ text: string; cut: boolean }> {
  if (!response.body) return { text: "", cut: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), cut: false };
      text += decoder.decode(value, { stream: true });
      if (text.length > MAX_RESULT_CHARS) return { text, cut: true };
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const failure = (message: string): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
});

/**
 * Escouade (#932) : une réponse de Google Drive coupée en route (connexion tombée, délai), ou qui
 * n'est pas ce que Drive rend. La phrase remplace l'erreur du runtime (`socket hang up`), que la
 * personne et le modèle lisaient telle quelle. `transient` : ce que `withReadRetries` relançait sur
 * l'erreur l'est encore sur la phrase, et rien d'autre. Un délai dépassé ne l'est donc pas : il a
 * déjà fait attendre 30 secondes.
 */
function reponseIncomplete(error?: unknown): McpCallResult {
  return {
    ...failure(
      "La réponse de Google Drive est arrivée incomplète. Rien n'a été lu ni copié. Réessayez dans quelques minutes.",
    ),
    ...(transientFailure(error) ? { transient: true as const } : {}),
  };
}

/**
 * Escouade (#932) : l'objet JSON d'une réponse, ou le refus à rendre quand elle n'a pas pu être lue.
 * Un arrêt du tour reste un arrêt.
 */
async function objetLu<T extends object>(
  connection: Connection,
  response: Response,
): Promise<{ ok: true; objet: T } | { ok: false; refus: McpCallResult }> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null
      ? { ok: true, objet: body as T }
      : { ok: false, refus: reponseIncomplete() };
  } catch (error) {
    connection.signal?.throwIfAborted();
    return { ok: false, refus: reponseIncomplete(error) };
  }
}

/**
 * Call one tool.
 *
 * Whether the call was permitted is decided before this module, exactly as it is for MCP. This
 * dispatches and formats, and nothing else — an unknown tool is refused here rather than guessed at,
 * because a tool name that reaches this point and is not in {@link TOOLS} means the stored tool list
 * and this code have diverged, which is a bug to surface rather than to absorb.
 *
 * Escouade (#379) : arrêté avec le tour, l'appel ne part pas, et une lecture en cours est coupée
 * (`arret-des-appels.ts`). Tout est lecture ici.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return await avecArret(
    connection.signal,
    "Google Drive",
    toolName !== "save_file_to_computer",
    () => appeler(connection, toolName, args),
  );
}

async function appeler(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const stringArg = (key: string): string | null => {
    const value = args[key];
    return typeof value === "string" && value.trim() !== "" ? value : null;
  };

  if (toolName === "search_files" || toolName === "list_recent_files") {
    const query = stringArg("query");
    if (toolName === "search_files" && !query) {
      return failure("A search needs something to search for.");
    }

    const result = await request(connection, "/files", {
      ...SHARED_DRIVE_ITEMS,
      pageSize: String(PAGE_SIZE),
      fields: `files(${FILE_FIELDS})`,
      // Drive's own ordering for "recent". Search leaves it to relevance.
      ...(query
        ? { q: driveQuery(query) }
        : { q: NOT_TRASHED, orderBy: "modifiedTime desc" }),
    });
    if (!result.ok) return failure(result.message);

    const lu = await objetLu<{ files?: DriveFile[] }>(
      connection,
      result.response,
    );
    if (!lu.ok) return lu.refus;
    const files = lu.objet.files ?? [];
    return asResult(files.map(fileLine).join("\n"));
  }

  if (toolName === "get_file_metadata") {
    const fileId = stringArg("fileId");
    if (!fileId) return failure("A file id is needed to look a file up.");

    const result = await request(
      connection,
      `/files/${encodeURIComponent(fileId)}`,
      { ...SHARED_DRIVES, fields: FILE_FIELDS },
    );
    if (!result.ok) return failure(result.message);

    const lu = await objetLu<DriveFile>(connection, result.response);
    if (!lu.ok) return lu.refus;
    const file = lu.objet;
    const owner = oneLine(file.owners?.[0]?.emailAddress);
    return asResult(
      [
        fileLine(file),
        file.size ? `size: ${file.size} bytes` : null,
        owner ? `owner: ${markdownText(owner)}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  const copier = toolName === "save_file_to_computer";
  if (toolName === "read_file_content" || copier) {
    if (copier && (!connection.actorId || !connection.saveFileToComputer)) {
      return {
        ...failure(
          "La copie demande le compte de la personne et un ordinateur autorisé.",
        ),
        definitive: true,
      };
    }
    const fileId = stringArg("fileId");
    if (!fileId)
      return failure(
        copier
          ? "Indiquez l'identifiant du fichier à copier."
          : "A file id is needed to read a file.",
      );

    const startLine = copier ? 1 : startLineOf(args.startLine);
    if (startLine === null)
      return failure(`startLine doit être un entier de 1 à ${MAX_START_LINE}.`);
    // Escouade (#658) : le départ d'un classeur, revérifié avant toute requête. La copie n'en a
    // pas : elle prend le fichier entier, comme pour `startLine`.
    const asked = copier
      ? ({ ok: true, start: undefined } as const)
      : sheetStartArgument(args);
    if (!asked.ok) return failure(asked.message);
    // Escouade (#1547) : le caractère de départ d'un document, revérifié avant toute requête.
    const askedText = copier
      ? ({ ok: true, start: undefined } as const)
      : textStartArgument(args);
    if (!askedText.ok) return failure(askedText.message);

    /*
     * The type is looked up first, because how a file is read depends on what it is. A Doc has no
     * bytes and must be exported; anything else is downloaded. Asking Drive rather than guessing from
     * the name means a mislabelled file still reads correctly.
     */
    // La copie ne suit aucune redirection, ni pour les métadonnées ni pour l'original.
    const redirect = copier ? "manual" : "follow";
    const metadata = await request(
      connection,
      `/files/${encodeURIComponent(fileId)}`,
      {
        ...SHARED_DRIVES,
        fields:
          "id,name,mimeType,size,shortcutDetails(targetId,targetMimeType)",
      },
      redirect,
    );
    if (!metadata.ok) return failure(metadata.message);
    const lu = await objetLu<DriveFile>(connection, metadata.response);
    if (!lu.ok) return lu.refus;
    let file = lu.objet;
    let readId = fileId;

    /*
     * A shortcut is a pointer, not a document. Drive's search and recent lists return them as
     * ordinary hits, and reading one by that id used to be refused as a binary
     * `application/vnd.google-apps.shortcut` — so a file the person could open, that search had
     * just named, could not be read. Follow the target once. A shortcut that names another
     * shortcut is declined as that type, rather than walked; loops are not a document.
     */
    if (file.mimeType === SHORTCUT_MIME) {
      const targetId = file.shortcutDetails?.targetId?.trim();
      if (!targetId) {
        // The name opens the line: escaped as a line (Escouade, #346), never with an address in it
        // (Escouade, #519).
        return failure(
          `${markdownLine(sansAdresse(oneLine(file.name)) || fileId)} is a shortcut that does not name a file.`,
        );
      }
      const target = await request(
        connection,
        `/files/${encodeURIComponent(targetId)}`,
        { ...SHARED_DRIVES, fields: "id,name,mimeType,size" },
        redirect,
      );
      if (!target.ok) return failure(target.message);
      const cible = await objetLu<DriveFile>(connection, target.response);
      if (!cible.ok) return cible.refus;
      file = cible.objet;
      readId = targetId;
    }

    const download = () =>
      request(
        connection,
        `/files/${encodeURIComponent(readId)}`,
        { ...SHARED_DRIVES, alt: "media" },
        redirect,
      );
    if (copier) {
      // Un document natif s'exporte dans un autre format. Il n'a pas d'original à copier.
      if (file.mimeType?.startsWith("application/vnd.google-apps."))
        return {
          ...failure(
            "Cet élément Google Drive n'a pas de fichier original à copier.",
          ),
          definitive: true,
        };
      if (Number(file.size) > MAX_COMPUTER_FILE_BYTES)
        return {
          ...failure("Le fichier dépasse la taille maximale de copie."),
          definitive: true,
        };
      const content = await download();
      if (!content.ok) return failure(content.message);
      return saveDownloadedFile(
        connection,
        file.name || readId,
        content.response,
      );
    }

    const exportAs = file.mimeType ? EXPORTABLE.get(file.mimeType) : undefined;
    // Escouade (#654) : un `.csv` ou un `.txt` typé classeur Excel ancien se lit comme un texte.
    // Un classeur binaire renommé est refusé à la lecture (`readLines`).
    const textUnderExcelType = textFileUnderExcelType(
      file.mimeType,
      file.name ?? "",
    );

    /*
     * A file whose bytes are not text is declined by name, not decoded and hoped for.
     *
     * `response.text()` on a PDF, an image or a zip produces thousands of replacement characters and
     * mojibake, and that goes straight into a model's context: it costs the tokens of the real
     * document, tells the model nothing, and looks enough like content that the model will try to
     * summarise it. Saying which type it is instead lets the model do the one useful thing available
     * — name the file and its type, and stop — and keeps a link the person can open themselves.
     *
     * Only positively-known-textual types are read. Anything unrecognised is declined, for the same
     * reason an unknown tool counts as a write: guessing permissively here is not recoverable, since
     * nothing downstream can tell garbage from content.
     */
    /*
     * Escouade (#571) : un document Word ou OpenDocument téléversé tel quel (pas un Google Doc, qui
     * s'exporte) se lit par le même lecteur isolé qu'une pièce jointe (`documents/office-result.ts`).
     * L'ancien format binaire (`.doc`, `.xls`) est refusé avant tout téléchargement, en le disant.
     */
    const office =
      !exportAs && claimsToBeOffice(file.mimeType, file.name ?? "");
    const shownName = markdownText(sansAdresse(oneLine(file.name)) || fileId);
    // Escouade (#658) : un départ de classeur sur un fichier qui ne se dit pas classeur Excel ou
    // OpenDocument est refusé avant le téléchargement. Un Google Sheets s'exporte en texte : ses
    // feuilles n'ont pas de rang à donner.
    if (
      asked.start !== undefined &&
      !(office && claimsToBeSpreadsheet(file.mimeType, file.name ?? ""))
    )
      return sheetStartRefusal(shownName);
    // Escouade (#1547) : de même, un caractère de départ sur un fichier qui ne se dit pas document ni
    // présentation. Un Google Docs s'exporte en texte, et se relit par sa ligne (startLine).
    if (
      askedText.start !== undefined &&
      !(office && claimsToBeOfficeText(file.mimeType, file.name ?? ""))
    )
      return textStartRefusal(shownName);
    if (
      !exportAs &&
      !office &&
      !textUnderExcelType &&
      claimsToBeLegacyOffice(file.mimeType, file.name ?? "")
    ) {
      return {
        ...failure(officeFileRefusal("legacy", shownName)),
        definitive: true,
      };
    }
    if (office && startLine > 1)
      return {
        ...failure(
          "La ligne de départ concerne les fichiers texte. Pour ce document, appelez read_file_content sans startLine.",
        ),
        definitive: true,
      };
    if (office && !connection.actorId) {
      return { ...failure(officeWithoutReader(shownName)), definitive: true };
    }

    // Escouade (#1761) : un SRT typé `application/x-subrip` se lit comme un texte, comme dans
    // Fichiers depuis #1748. Son contenu décide ensuite (plus bas, `NOT_IN_TEXT`).
    const srt = mediaTypeOf(file.mimeType ?? "") === SRT_MIME;
    if (
      !exportAs &&
      !office &&
      !textUnderExcelType &&
      !srt &&
      !isTextual(file.mimeType)
    ) {
      return failure(
        `${markdownLine(sansAdresse(oneLine(file.name)) || fileId)} is a ${markdownText(sansAdresse(oneLine(file.mimeType)) || "binary")} file, which this connector cannot read as text. Its metadata and link are available, and somebody can open it themselves.`,
      );
    }

    const content = exportAs
      ? await request(
          connection,
          `/files/${encodeURIComponent(readId)}/export`,
          { mimeType: exportAs },
        )
      : await download();
    if (!content.ok) return failure(content.message);

    if (office) {
      return officeToolResult({
        response: content.response,
        head: markdownLine(oneLine(file.name) || fileId),
        name: shownName,
        reader: connection.actorId ?? "",
        source: "Google Drive",
        start: asked.start,
        startCharacter: askedText.start,
        claimsSpreadsheet: claimsToBeSpreadsheet(
          file.mimeType,
          file.name ?? "",
        ),
      });
    }

    const requestedId = /^[A-Za-z0-9_-]{1,1024}$/.test(fileId) ? fileId : null;
    // Un nom démesuré ne doit pas prendre la place des lignes à chaque lecture.
    const name = markdownLine(oneLine(file.name) || fileId);
    const head =
      name.length <= 1024
        ? name
        : markdownLine(requestedId ?? "Fichier Google Drive");
    let read: TextLines;
    try {
      read = await readLines(content.response, {
        startLine,
        maxCharacters: MAX_RESULT_CHARS - head.length - 2,
      });
    } catch (error) {
      connection.signal?.throwIfAborted();
      return reponseIncomplete(error);
    }
    if (read.kind === "beyond")
      return {
        ...failure(
          `Le fichier compte ${read.lines} ligne${read.lines > 1 ? "s" : ""}. Il n'y a rien à lire à partir de la ligne ${startLine}.`,
        ),
        definitive: true,
      };
    // Escouade (#654) : un `.xls`, même nommé `.csv`, n'est pas lu comme un texte. Escouade (#1582) :
    // un document chiffré ainsi renommé est dit protégé par un mot de passe (`reason`).
    if (read.kind === "legacy-office")
      return {
        ...failure(officeFileRefusal(read.reason, shownName)),
        definitive: true,
      };

    /*
     * Escouade (#1761) : un fichier typé `application/x-subrip` n'est lu que s'il est du texte. Un
     * binaire renommé `.srt` porte des caractères de contrôle, qu'un SRT n'a jamais : il est refusé
     * comme avant, au lieu d'être lu en charabia (`NOT_IN_TEXT`, la règle de #1748).
     */
    if (srt && !exportAs && NOT_IN_TEXT.test(read.text))
      return failure(
        `${markdownLine(sansAdresse(oneLine(file.name)) || fileId)} is a ${markdownText(sansAdresse(oneLine(file.mimeType)))} file, which this connector cannot read as text. Its metadata and link are available, and somebody can open it themselves.`,
      );

    const shown = `${head}\n\n${read.text}`;
    // Le nom, le texte du fichier et la cible d'un raccourci restent hors de la note de confiance.
    const coupe = textLinesNote(read, (next) =>
      requestedId
        ? `read_file_content ${JSON.stringify({ fileId: requestedId, startLine: next })}`
        : `read_file_content avec le même fileId et startLine ${next}`,
    );
    // Escouade (#1761) : un SRT ou un WebVTT dit que ses repères sont des temps écoulés, comme la
    // même transcription jointe (#1737) ou lue dans Fichiers (#1748).
    const reperes = exportAs
      ? undefined
      : noteDesReperesLus(file.mimeType ?? "", file.name ?? "", read.text);
    const note = [coupe, reperes].filter(Boolean).join("\n");
    if (!note) return asResult(shown);
    return { text: shown, isError: false, truncated: read.more, note };
  }

  return failure(
    `${toolName} is not a tool this connector implements. The stored tool list is out of date; refresh it on the ${appsPage()} page.`,
  );
}

/**
 * Escouade (#1381, #1400) : un fichier de Google Drive lu pour une copie modifiée, ses droits et son
 * contenu ensemble (`documents/copie-modifiee.ts`). D'abord ses seules métadonnées utiles, avec le
 * jeton de la personne : `capabilities(canModifyContent)` et `contentRestrictions(readOnly)`, que
 * Drive calcule pour elle (`documents/droits-source.ts`). Un raccourci se suit une fois, comme pour
 * `read_file` : ce sont les droits sur sa cible qui comptent, et c'est le contenu de cette même cible,
 * nommée par la même réponse, qui est téléchargé (`alt=media`), jusqu'à la limite d'un document.
 * Aucune redirection n'est suivie. Un refus ou une réponse illisible donnent un doute, jamais un droit
 * de modifier ; un document natif de Google (Docs, Sheets…) n'a pas d'original à copier. Rien n'est
 * écrit chez Google. Le traitement par lot (#1059) l'appellera ; rien ne l'appelle encore.
 */
export async function lireSourceGoogleDrive(
  connection: Connection,
  fileId: string,
): Promise<SourceLue> {
  const nonLu = (droits: DroitsSource) =>
    sourceLue({
      service: "google-drive",
      fichier: fileId,
      droits,
      contenu: { ok: false, refus: "failed" },
    });
  const fields =
    "id,mimeType,shortcutDetails(targetId),capabilities(canModifyContent),contentRestrictions(readOnly)";
  const lire = async (id: string): Promise<Record<string, unknown> | null> => {
    const read = await request(
      connection,
      `/files/${encodeURIComponent(id)}`,
      { ...SHARED_DRIVES, fields },
      "manual",
    );
    if (!read.ok) return null;
    try {
      const body = (await read.response.json()) as unknown;
      return typeof body === "object" && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };
  if (fileId.trim() === "") return nonLu(droitsIllisibles("google-drive"));
  let file = await lire(fileId);
  if (file === null) return nonLu(droitsIllisibles("google-drive"));
  let readId = fileId;
  if (file.mimeType === SHORTCUT_MIME) {
    const shortcut = file.shortcutDetails as { targetId?: unknown } | undefined;
    const targetId =
      typeof shortcut?.targetId === "string" ? shortcut.targetId.trim() : "";
    if (!targetId) return nonLu(droitsGoogleDrive(null));
    file = await lire(targetId);
    if (file === null) return nonLu(droitsIllisibles("google-drive"));
    // Un raccourci vers un raccourci n'est pas suivi : ce n'est pas un document.
    if (file.mimeType === SHORTCUT_MIME) return nonLu(droitsGoogleDrive(null));
    readId = targetId;
  }
  const droits = droitsGoogleDrive(file);
  // Un document natif s'exporte dans un autre format : il n'a pas d'original à copier.
  if (
    typeof file.mimeType === "string" &&
    file.mimeType.startsWith("application/vnd.google-apps.")
  )
    return sourceLue({
      service: "google-drive",
      fichier: readId,
      droits,
      contenu: { ok: false, refus: "not-office" },
    });
  return sourceLue({
    service: "google-drive",
    fichier: readId,
    droits,
    contenu: await contenuPourCopie(connection, readId),
  });
}

/** Le contenu d'un fichier de Google Drive, celui dont les droits viennent d'être lus (#1400). */
async function contenuPourCopie(
  connection: Connection,
  readId: string,
): Promise<ContenuSource> {
  const content = await request(
    connection,
    `/files/${encodeURIComponent(readId)}`,
    { ...SHARED_DRIVES, alt: "media" },
    "manual",
  );
  if (!content.ok) return { ok: false, refus: "failed" };
  try {
    const octets = await readBytesAtMost(content.response, MAX_OFFICE_BYTES);
    return octets === null
      ? { ok: false, refus: "too-large" }
      : { ok: true, octets };
  } catch {
    return { ok: false, refus: "failed" };
  }
}
