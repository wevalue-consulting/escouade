import {
  AGENDA_INVITATION,
  AGENDA_REMINDER,
} from "@openbot/shared/agenda-event";
import {
  APPROVED_IN_PROGRESS,
  refusedByGate,
  declinedByPerson,
  doneByPerson,
  isMaybeRun,
  OUTCOME_UNKNOWN,
  notSentAgain,
} from "@openbot/shared/approval-outcomes";
import {
  DOSSIER_NON_ABOUTI,
  lectureEchouee,
} from "@openbot/shared/lecture-echouee";
import { REPLI_AGENDA } from "@openbot/shared/microsoft-calendar";
import { t } from "../i18n";
import { creneauxPourPersonne } from "./agenda-creneaux";
import { agendaEcriturePourPersonne } from "./agenda-ecriture";
import { evenementsPourPersonne } from "./agenda-evenements";
import { messagerieEcriturePourPersonne } from "./messagerie-ecriture";
import { brouillonOutlookPourPersonne } from "./microsoft-brouillon";

// #1270. Les anciens résultats peuvent contenir une adresse non vérifiée.
// Seul le reçu privé de la validation propose un lien vers l'événement.
export const MICROSOFT_EVENT_TOOL = "mcp__microsoft-365__create_event";

// #1331. Les deux écritures de l'agenda CalDAV, de l'appel à la validation.
export function agendaRef(name: string) {
  if (name === "mcp__agenda__create_reminder") return AGENDA_REMINDER;
  if (name === "mcp__agenda__create_invitation") return AGENDA_INVITATION;
}

/** Une écriture d'agenda : son résultat brut se lit tel quel, sans lien. */
export function isEventTool(name: string) {
  return name === MICROSOFT_EVENT_TOOL || Boolean(agendaRef(name));
}

/**
 * What the server puts in front of a refused call's reason.
 *
 * Written out here rather than imported, because this crosses a network: the server's copy travels
 * in a tool result and this one reads it, the same way a status code is declared at both ends. It
 * must match `REFUSAL_MARKER` in `server/src/plugins/tools.ts`.
 *
 * The alternative is guessing a refusal from its wording, which breaks the first time an
 * administrator rephrases a policy message, and fails silently by drawing a refusal as a result.
 */
export const REFUSAL_MARKER = "Refused.";

/**
 * Why a step was not carried out, when it was refused, or undefined when it was not: the reason
 * behind {@link REFUSAL_MARKER}, or the sentence the approval service answers a step the person
 * declined on the conversation's card with. That one carries no marker (the service answers every
 * kind of step the same way), and read as a result, a folder edit the person declined was drawn as
 * "Saved a file".
 */
export function refusalOf(answer: string | undefined): string | undefined {
  if (answer === undefined) return undefined;
  if (answer.startsWith(REFUSAL_MARKER))
    return answer.slice(REFUSAL_MARKER.length).trim();
  return declinedByPerson(answer) ? answer.trim() : undefined;
}

/**
 * The tool's own answer, out of whatever the transcript is carrying it in.
 *
 * A tool returns a string and the runtime puts it in a message as JSON, so what arrives here is that
 * string encoded: quotes around the whole thing, and every quote inside it escaped. Drawn as-is, a
 * refusal reads `"This deployment's policy does not allow that: ... the rule \"mcp.server ...`, with
 * the escapes on screen.
 *
 * It also breaks more than the look. `REFUSAL_MARKER` is matched against the start of this text, and
 * an encoded string starts with a quote, so a refusal is drawn as an ordinary result: the one thing
 * the marker exists to prevent.
 *
 * Only a JSON string is unwrapped. An object or an array is a vendor's envelope, which is
 * {@link forDisplay}'s job, and anything that is not JSON at all is already what it says.
 */
export function asText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('"')) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : text;
  } catch {
    return text;
  }
}

/**
 * The content inside the untrusted-content envelope, without the notice in front of it.
 *
 * The server marks every connector result as outside data before the model reads it
 * (`server/src/untrusted-content.ts`). The notice is for the model; a person reading the transcript
 * wants the vendor's answer, drawn the way it always was. Declared at both ends like
 * {@link REFUSAL_MARKER}. Text with no envelope is returned unchanged.
 */
export function withoutUntrustedEnvelope(text: string): string {
  return text.replace(
    /CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>/g,
    (_match, inner: string) =>
      inner.replace(/<\\\/untrusted_data/gi, "</untrusted_data"),
  );
}

/**
 * #1044 : garder le statut du résultat original. Seule la consigne ajoutée
 * par Escouade après l’enveloppe ou au refus de relance est pour le modèle.
 */
export function agendaForPerson(name: string, answer: string | undefined) {
  // #1524 : l'échéance inscrite, déjà présente ou à importer, dans la langue de la personne.
  const ecriture = agendaEcriturePourPersonne(name, answer);
  if (ecriture !== undefined) return ecriture;
  // #1542 : de même, le brouillon enregistré et le courriel déplacé par la messagerie.
  const courriel = messagerieEcriturePourPersonne(name, answer);
  if (courriel !== undefined) return courriel;
  // #1543 : de même, le brouillon enregistré par Microsoft 365.
  const outlook = brouillonOutlookPourPersonne(name, answer);
  if (outlook !== undefined) return outlook;
  // #1613 : de même, les créneaux libres de l'agenda CalDAV et d'Outlook, aux heures de la personne.
  const creneaux = creneauxPourPersonne(name, answer);
  if (creneaux !== undefined) return creneaux;
  // #1614 : de même, les événements lus et la liste des agendas.
  const evenements = evenementsPourPersonne(name, answer);
  if (evenements !== undefined) return evenements;
  if (
    name !== "mcp__microsoft-365__list_events" ||
    !answer?.endsWith(REPLI_AGENDA)
  )
    return undefined;

  const verification = "Les créneaux restent à vérifier.";
  const cause = answer.slice(0, -REPLI_AGENDA.length).trimEnd();
  if (cause.startsWith(REFUSAL_MARKER)) {
    const reason = cause.slice(REFUSAL_MARKER.length).trim();
    return reason.endsWith(verification) ? reason : `${reason} ${verification}`;
  }
  const prefix = "The vendor reported an error:\n";
  if (!cause.startsWith(prefix) || !cause.endsWith("</untrusted_data>"))
    return undefined;
  // Avec cette consigne, seul le 403 indique un refus. Tout autre statut
  // a été reçu avant que le délai expire pendant la lecture du corps.
  const message = withoutUntrustedEnvelope(cause.slice(prefix.length)).replace(
    /^Microsoft 365 refused this request (?=\((\d{3})[,)])/,
    (_match, status: string) =>
      status === "403"
        ? "Microsoft 365 a refusé la lecture de l'agenda "
        : "Le délai de lecture de l'agenda Microsoft 365 est dépassé ",
  );
  return `${message}\n\n${verification}`;
}

/**
 * A tool result, as something worth looking at.
 *
 * MCP says a text part, and vendors fill it with anything from plain markdown to a JSON envelope
 * with the markdown inside one field. Markdown is drawn as markdown, a JSON wrapper is unwrapped to
 * the markdown it was hiding, and anything else is fenced as JSON. Nothing is discarded.
 */
export function forDisplay(text: string): string {
  const trimmed = withoutUntrustedEnvelope(asText(text)).trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Not JSON after all. Draw what the server sent, without the model's notice.
    return trimmed;
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>);
    // The field carrying the answer, told apart from the ones carrying bookkeeping: Slack sends
    // `{ results, pagination_info }`. The rest is kept below rather than dropped.
    const markdown = entries
      .filter(
        ([, value]) =>
          typeof value === "string" &&
          (value.includes("\n#") || value.startsWith("#")),
      )
      .sort((a, b) => String(b[1]).length - String(a[1]).length)[0];

    if (markdown) {
      const rest = entries.filter(([key]) => key !== markdown[0]);
      const body = String(markdown[1]);
      if (rest.length === 0) return body;
      return `${body}\n\n\`\`\`json\n${JSON.stringify(
        Object.fromEntries(rest),
        null,
        2,
      )}\n\`\`\``;
    }
  }

  return `\`\`\`json\n${JSON.stringify(parsed, null, 2)}\n\`\`\``;
}

/**
 * Whether a server-side tool's result begins with the phrase that means it went ahead.
 *
 * TWO CALLERS AND ONE RULE, because they had two. A tool that runs on the server reaches the
 * transcript as text meant for a model, so the only thing the renderer can read an outcome out of is
 * the wording — and the wording arrives JSON-encoded, which is why this decodes before it matches.
 *
 * The awkward case is a result that is neither a string nor absent. `message_bot` treated that as
 * success and `ask_person` treated it as a refusal, for the same situation, and the handoff's own
 * comments say which way round is worse: a boundary that held drawn as a Bot getting on with it.
 * So anything unrecognisable is not success. Absent is left alone, because a call still running has
 * no result yet and the caller decides that from its status.
 */
export function saidItWentAhead(result: unknown, marker: string): boolean {
  if (result === undefined) return true;
  if (typeof result !== "string") return false;
  return asText(result).startsWith(marker);
}

/**
 * The text of a failure wrapped as the Claude Agent SDK harness wraps one, or undefined.
 *
 * `ag-ui-claude-sdk` has nowhere in an AG-UI result to put Claude Code's `is_error`, so it wraps a
 * failed result as `{"error": true, "content": "..."}`, and OpenBot's harness keeps that wrapper in
 * the history a reloaded conversation draws (`agent-claude-sdk/src/adapter.py`).
 *
 * ONLY THAT EXACT SHAPE: `error: true` and a string `content`, and nothing else. The harness also
 * parses a result that is JSON text and sends it on re-serialised, so a command that printed an
 * API's `{"error": true, "message": "..."}` arrives looking like a flagged failure, and reading any
 * `error: true` as one drew a request that worked as "Didn't work". The harness adds `error: true`
 * to a failed result that was a JSON object too, but Claude Code's own tools answer in text, and a
 * failed one starts with its exit code or `<tool_use_error>`, so none of the calls drawn here fails
 * that way. What stays ambiguous is output that is itself exactly `{"error": true, "content": "..."}`:
 * the two are the same string, and nothing else in the stream tells them apart.
 */
export function flaggedFailure(answer: string): string | undefined {
  if (!answer.trimStart().startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(answer);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    const { error, content, ...rest } = parsed as Record<string, unknown>;
    if (error !== true || typeof content !== "string") return undefined;
    return Object.keys(rest).length === 0 ? content : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a call the browser answers, a gallery component, failed instead of drawing anything.
 *
 * Its successful results are known: the component's confirmation, a refusal, or a person's answer.
 * A failure comes from one of three places, each with its own mark:
 *
 * - The Claude Agent SDK harness: Claude Code refused the call before it reached the browser, for
 *   arguments it couldn't parse. Wrapped as {@link flaggedFailure} while the turn streams and in
 *   the history it keeps.
 * - History from before the harness kept that wrapper: Claude Code's bare `<tool_use_error>`.
 * - CopilotKit, for a call it couldn't run itself (arguments that don't parse, a handler that
 *   threw): `Error: ` and the reason (`executeToolHandler` in `@copilotkit/core`).
 */
export function browserCallFailed(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  return (
    flaggedFailure(answer) !== undefined ||
    /^\s*<tool_use_error>/.test(answer) ||
    answer.startsWith("Error: ")
  );
}

/** What a step says, opened, when its Bot asked for a tool it doesn't have. */
export const UNOFFERED_TOOL_SENTENCE = t(
  "Ce collègue IA a demandé un outil qu'il n'a pas : il a continué sans.",
  "This Bot asked for a tool it doesn't have, so it carried on without it.",
);

/**
 * Whether a call's answer is its runtime saying the Bot was never offered that tool.
 *
 * The answer is written for the model: it names every tool the Bot does have, by identifier, so the
 * model can pick one of them next time. Drawn as it came, a person opening the step reads a wall of
 * `computer_navigate, computer_read, …` under "Web search". Two wordings, each the library's own
 * and each checked against its source: the AI SDK's `NoSuchToolError` ("Model tried to call
 * unavailable tool 'web_search'. Available tools: …"), which the runtime hands back with `Error: `
 * in front, and LangGraph's prebuilt `ToolNode` ("Error: web_search is not a valid tool, try one of
 * […]."). Claude Code's wrapper is read through, as {@link browserCallFailed} reads it.
 */
export function unofferedTool(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  const text = (flaggedFailure(answer) ?? answer).trim();
  return (
    /^(Error: )?Model tried to call unavailable tool '[^']*'\./.test(text) ||
    /^Error: \S+ is not a valid tool, try one of \[/.test(text)
  );
}

/**
 * Whether a server-side tool reached a terminal failure rather than returning a result.
 *
 * These prefixes are written by the two server tool doors after the distinction between policy
 * refusal and execution failure has already been made. A refusal has its own marker and must not
 * be collapsed into this state.
 */
export function toolResultFailed(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  return (
    answer.startsWith("The vendor reported an error:") ||
    answer.startsWith("That tool could not be called")
  );
}

/**
 * Escouade (#2037) : la réponse d'une étape, dont celle d'un dossier partagé que la porte des
 * validations a arrêtée. `host-access/tools.ts` met la même phrase d'échec devant toute erreur, celles
 * de la porte comprises : une commande autorisée et en cours, peut-être faite, ou faite par la personne
 * se lirait « sans succès », et la personne la relancerait. Leur réponse est rendue sans cette phrase,
 * et se lit alors comme celle de toute autre étape. Le reste garde sa phrase, et son échec.
 */
export function reponseDeLEtape(name: string, result: string): string {
  const answer = asText(result);
  if (!name.startsWith("host_") || !answer.startsWith(DOSSIER_NON_ABOUTI))
    return answer;
  const dit = answer.slice(DOSSIER_NON_ABOUTI.length).trim();
  if (refusedByGate(dit)) return `${REFUSAL_MARKER} ${dit}`;
  return unfinishedOf(dit) || doneByYou(dit) || refusalOf(dit) !== undefined
    ? dit
    : answer;
}

/**
 * Escouade (#2037) : une lecture d'un outil propre qui n'a pas eu lieu, que sa réponse ne disait qu'au
 * collègue IA. Une phrase pour la personne, et le texte exact, écrit pour le modèle, à part pour un
 * détail replié. Undefined pour toute autre réponse, dont celle d'un outil que le collègue n'a pas
 * ({@link unofferedTool}). Les outils des applications sont reconnus par {@link toolResultFailed}.
 */
export function lectureEchoueePourPersonne(
  name: string,
  answer: string,
): { sentence: string; detail: string } | undefined {
  const echec = unofferedTool(answer)
    ? undefined
    : lectureEchouee(name, answer);
  if (!echec) return undefined;
  const sentence = {
    "piece-jointe": t(
      "Cette lecture de la pièce jointe n'a rien donné.",
      "This read of the attachment came back with nothing.",
    ),
    introuvable: t(
      "Ce collègue IA n'a pas trouvé ce qu'il voulait lire.",
      "This Bot couldn't find what it wanted to read.",
    ),
    etape: t("Cette étape n'a pas abouti.", "This step didn't work."),
  }[echec];
  return { sentence, detail: withoutUntrustedEnvelope(answer) };
}

/**
 * Escouade (#454) : une étape qui n'a pas abouti sans être refusée ni en échec : « non exécutée »
 * (`notRun`, dont la réponse que le navigateur donne à un appel resté sans réponse), ou « peut-être
 * exécutée » (`MAYBE_RUN`, reconnue à sa marque). Sa réponse est écrite pour le collègue IA, en
 * anglais : l'étape la dit à la personne dans sa langue (`outcomeForPerson`), avec ce statut, au lieu
 * de la montrer telle quelle comme un résultat.
 */
/** Escouade (#1845) : `allowed`, une action autorisée dont le résultat n'est pas encore dans le fil. */
export type Unfinished = "not-run" | "maybe-run" | "allowed";

export function unfinishedOf(
  answer: string | undefined,
): Unfinished | undefined {
  if (answer === undefined) return undefined;
  if (isMaybeRun(answer)) return "maybe-run";
  if (answer === APPROVED_IN_PROGRESS) return "allowed";
  // Escouade (#1845) : une action autorisée dont l'issue est inconnue, ou qui n'a pas pu se faire.
  if (answer === OUTCOME_UNKNOWN) return "maybe-run";
  if (answer.startsWith("Not done:")) return "not-run";
  /*
   * Escouade (#511, point 6) : un partage privé que le contrôle n'a pas refait, parce qu'il est déjà
   * parti, ou peut-être parti, sur l'accord du propriétaire. Rien n'est parti de cette étape : elle
   * est « non exécutée », et non un résultat d'outil ordinaire.
   */
  if (notSentAgain(answer)) return "not-run";
  return answer.trimStart().startsWith("Not run:") ? "not-run" : undefined;
}

/**
 * Escouade (#696) : une étape que la personne a faite elle-même, après l'avoir reprise sur sa carte.
 * Sa réponse est la phrase de la reprise, écrite pour le collègue IA, en anglais, et rendue hors de
 * l'enveloppe du contenu tiers (`vendorAnswer`, `server/src/plugins/tools.ts`) : l'étape la dit à
 * la personne dans sa langue (`outcomeForPerson`) au lieu de la montrer telle quelle.
 */
export function doneByYou(answer: string | undefined): answer is string {
  return answer !== undefined && doneByPerson(answer);
}
