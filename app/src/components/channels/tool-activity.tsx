import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { declinedByPerson } from "@openbot/shared/approval-outcomes";
import {
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import {
  collegueDesigne,
  texteDeLaPersonne,
} from "@openbot/shared/consultation";
import {
  GRIST_ADD_TOOL,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import { LOAD_SKILL } from "@openbot/shared/methodes";
import { researchRoleOfTool } from "@openbot/shared/research";
import { sansLigneDesSources } from "@openbot/shared/sources-lues";
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  type SubagentResult,
} from "@openbot/shared/subagent";
import { answersTheModel, connectorName } from "@openbot/shared/tool-name";
import {
  IconBook,
  IconFileText,
  IconFolder,
  IconPlug,
  IconSearch,
  IconSubtask,
  IconTool,
  IconWorld,
} from "@tabler/icons-react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Streamdown } from "streamdown";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { useColleagueState } from "@/lib/agents/colleague-state";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  sujetDeLaLecture,
  sujetDeLEcriture,
} from "@/lib/plugins/nom-du-fichier";
import { botOfAgent, useBotOnScreen } from "@/lib/copilot/active-bot";
import { codingLook, foreignCodingCall } from "@/lib/copilot/coding-calls";
import {
  type FolderNames,
  FolderNamesContext,
  folderStepBody,
  folderStepSubject,
} from "@/lib/folders/folder-steps";
import { locale, plural, t } from "@/lib/i18n";
import { unavailableGristAddition } from "@/lib/i18n/grist-add";
import {
  invalidToolCallForPerson,
  outcomeForPerson,
} from "@/lib/i18n/server-words";
import { ownToolAttempt, readToolName } from "@/lib/i18n/tool-words";
import {
  markdownComponents,
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  toolResultRemarkPlugins,
} from "@/lib/markdown";
import { SEND_MAIL_TOOL } from "@/lib/plugins/recu-courriel";
import { ecritureSuite } from "@/lib/plugins/recu-suite";
import {
  RESEARCH_RESULTS_LABELS,
  type ResearchSource,
  readResearchSources,
} from "@/lib/plugins/research-results";
import {
  agendaForPerson,
  asText,
  doneByYou,
  forDisplay,
  isEventTool,
  REFUSAL_MARKER,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  type Unfinished,
  unfinishedOf,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { readTeamBotConsent } from "@/lib/team-bots";
import { queryClient } from "@/query-client";
import {
  awaitingFreshLook,
  browserStepDetails,
  isBrowserStep,
} from "./browser-activity";
import type { VisibleChatItem } from "./chat-messages";
import { codingOutcome, lookStep } from "./coding-tool-cards";
import { ResearchResults } from "./research-results";
import {
  ResultatAgenda,
  refusAgendaEnTexteBrut,
  sansLignePourEcran,
  type VueAgenda,
  vueAgendaDuResultat,
} from "./resultat-etape";
import {
  CONSULTED_FACE,
  ConnexionsDesConsultations,
  etatDeLaConsultation,
  SubtaskStep,
} from "./subtask-step";
import { InvalidCallBody, ToolLine } from "./tool-line";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Adjacent things a Bot did, drawn as one line that opens to each of them. */
export type ToolGroup = {
  kind: "tools";
  id: string;
  steps: ToolItem[];
};
export type TranscriptItem = VisibleChatItem | ToolGroup;

/**
 * Fold adjacent tool calls into one row, so a reply that searched, read two pages and checked Drive
 * reads as one thing the Bot did rather than four lines before the answer.
 *
 * Only calls drawn as a plain line are folded: browser steps, connector (MCP) tools, and any other
 * tool the app has no component for, such as an external agent's `run_command`. A tool the app draws
 * itself, a chart or a request for help, stays where it is, and so does a refusal that asks the
 * person to connect their own account, because a question for the person must never sit behind a
 * disclosure.
 *
 * A coding harness's reads and searches fold too, though the app draws them, because Claude Code
 * folds them: a run of Read, Grep, Glob and plain `ls`, `cat` or `grep` commands is one line saying
 * "Read 3 files and searched for 2 patterns" (its changelog, 2.1.0 to 2.1.89). Its edits, writes,
 * other commands and plan keep their own rows, as they do there. A single call on its own keeps its own line; one browser step is still a group, as it
 * always was, so the row does not change shape when the second step arrives.
 *
 * `isDrawn` says which tools the app draws itself; the transcript reads it from `useDrawnTool`.
 *
 * EVERY RUN IS A GROUP, A RUN OF ONE INCLUDED, AND KEEPS ITS ROW ID FOR ITS WHOLE LIFE. A lone call
 * used to be its own `tool` row and became a `tools` row when a second call arrived, under the same
 * key but a different tree, so React tore the row down and rebuilt it and its entrance replayed. A
 * group took its first step's id, so when that step turned out to ask the person something and left,
 * the group's id changed and it was rebuilt again. Now the transcript draws a group of one as the
 * line it always was, inside the one row type, and `rowIds` remembers which row each step was drawn
 * in: a run reuses the row of the first of its steps no earlier run in this pass has claimed. Group
 * ids carry a `group:` prefix, so they can never collide with a single row's id.
 */
export function groupToolSteps(
  items: readonly VisibleChatItem[],
  isDrawn: (name: string) => boolean,
  rowIds: Map<string, string> = new Map(),
): TranscriptItem[] {
  const segments: (VisibleChatItem | ToolItem[])[] = [];
  let run: ToolItem[] = [];
  const close = () => {
    if (run.length > 0) segments.push(run);
    run = [];
  };
  for (const item of items) {
    // Nothing happened, and the Bot looks and goes again: not a step to show (`awaitingFreshLook`).
    if (item.kind === "tool" && awaitingFreshLook(item)) continue;
    if (item.kind === "tool" && foldable(item, isDrawn)) {
      run.push(item);
      continue;
    }
    close();
    segments.push(item);
  }
  close();

  // Runs claim their rows first, so a group keeps its row when its first step leaves it...
  const claimed = new Set<string>();
  const runIds = new Map<ToolItem[], string>();
  for (const segment of segments) {
    if (!Array.isArray(segment)) continue;
    const [first] = segment;
    if (!first) continue;
    const kept = segment
      .map((step) => rowIds.get(step.id))
      .find((id) => id !== undefined && !claimed.has(id));
    const id = kept ?? `group:${first.id}`;
    claimed.add(id);
    runIds.set(segment, id);
    for (const step of segment) rowIds.set(step.id, id);
  }

  // ...and a lone call that stops folding (its answer asks the person) keeps the row it had.
  return segments.map((segment): TranscriptItem => {
    if (Array.isArray(segment)) {
      return {
        kind: "tools",
        id: runIds.get(segment) ?? "",
        steps: segment,
      };
    }
    if (segment.kind !== "tool") return segment;
    const previous = rowIds.get(segment.id);
    if (previous === undefined || claimed.has(previous)) return segment;
    claimed.add(previous);
    return { ...segment, id: previous };
  });
}

function foldable(item: ToolItem, isDrawn: (name: string) => boolean): boolean {
  if (isBrowserStep(item)) return true;
  const name = item.toolCall.function.name;
  const args = item.toolCall.function.arguments;
  if (codingLook(name, args) !== null) return true;
  /*
   * A subtask is work, like a search, so it folds into the same line. It used to be drawn as a card
   * of its own, task and answer and steps, and a Bot that started three of them beside a search put
   * five boxes between a question and its answer. Its row opens to all of that instead.
   */
  if (name === SUBAGENT_TOOL) return true;
  // Another harness's tool under one of Claude Code's names is not drawn as Claude Code's.
  if (
    !name.startsWith("mcp__") &&
    isDrawn(name) &&
    !foreignCodingCall(name, args)
  )
    return false;
  /*
   * The app-access card is drawn from a server tool's answer, so no renderer registers it and the
   * registry cannot say so. Never folded — not even while its answer is still on the way, or the
   * card would land inside a group and then jump out of it.
   */
  // #1095 : le résultat de la mise à jour doit rester visible, même
  // entre deux lectures. Son détail vient de la carte privée du fil.
  if (
    name === SHOW_APP_ACCESS_TOOL ||
    // #1049. Un refus dans Fichiers ne doit pas masquer la création dans Docs.
    ecritureSuite(name) ||
    name === SEND_MAIL_TOOL ||
    name === GRIST_UPDATE_TOOL ||
    name === GRIST_ADD_TOOL
  )
    return false;
  return !asksThePerson(item.result);
}

const NOTHING_DRAWN: readonly { name: string }[] = [];

/**
 * Whether the app draws a tool itself, read from CopilotKit's own renderer registry.
 *
 * Read from the registry rather than kept as a list here, because every `useRenderTool` and
 * `useFrontendTool` already registers its name there, and a list would fall behind the first tool
 * added without it. Taken from the context directly, not through `useCopilotKit`, because that
 * throws outside a provider and the transcript is drawn without one in places. With no provider
 * nothing is drawn. A `*` renderer draws every tool it is asked about, so nothing outside MCP folds.
 */
export function useDrawnTool(): (name: string) => boolean {
  const copilotkit = useContext(CopilotKitContext)?.copilotkit;
  const subscribe = useCallback(
    (onChange: () => void) =>
      copilotkit
        ? copilotkit.subscribe({ onRenderToolCallsChanged: onChange })
            .unsubscribe
        : () => {},
    [copilotkit],
  );
  const renderers = useSyncExternalStore(
    subscribe,
    () => copilotkit?.renderToolCalls ?? NOTHING_DRAWN,
  );
  return useMemo(() => {
    const names = new Set(renderers.map((renderer) => renderer.name));
    return names.has("*") ? () => true : (name) => names.has(name);
  }, [renderers]);
}

/**
 * Whether this refusal is a question for the person rather than a line about what a Bot did.
 *
 * Both of these draw a card with something to press — a Team Bot asking to act as them, and an app
 * they cannot use yet (not connected, lost at the vendor, or a team account nobody connected) — and neither may sit behind a disclosure for the same reason: a question
 * nobody can see is a conversation that has stopped without saying so.
 */
function asksThePerson(result: string | undefined): boolean {
  if (result === undefined) return false;
  const answer = asText(result);
  if (!answer.startsWith(REFUSAL_MARKER)) return false;
  const body = answer.slice(REFUSAL_MARKER.length).trim();
  return readTeamBotConsent(body) !== null || readConnectPrompt(body) !== null;
}

/** The app a tool item draws a card for, or null when it draws none. */
function cardApp(item: ToolItem): string | null {
  if (
    item.result === undefined ||
    item.toolCall.function.name === GRIST_UPDATE_TOOL ||
    item.toolCall.function.name === GRIST_ADD_TOOL
  )
    return null;
  const answer = asText(item.result);
  const prompt = answer.startsWith(REFUSAL_MARKER)
    ? readConnectPrompt(answer.slice(REFUSAL_MARKER.length).trim())
    : item.toolCall.function.name === SHOW_APP_ACCESS_TOOL
      ? readConnectPrompt(answer)
      : null;
  return prompt?.serverId ?? null;
}

/**
 * One card per app per turn.
 *
 * A refused call already draws the app's card, and a Bot told to show the card for an app it cannot
 * use often calls `show_app_access` for the same app straight after, which drew the same card again.
 * The refused call is kept, because it is what the Bot did; a later `show_app_access` for an app
 * whose card that turn already drew is dropped. A person's next message starts a new turn.
 */
export function dropRepeatedAppCards(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const drawn = new Set<string>();
  return items.filter((item) => {
    if (item.kind === "text" && item.role === "user") drawn.clear();
    if (item.kind !== "tool") return true;
    const app = cardApp(item);
    if (app === null) return true;
    const repeat =
      drawn.has(app) && item.toolCall.function.name === SHOW_APP_ACCESS_TOOL;
    drawn.add(app);
    return !repeat;
  });
}

type StepKind =
  | "search"
  | "fetch"
  | "browser"
  | "connector"
  | "tool"
  // A coding harness's reads and searches, counted as Claude Code counts them.
  | "file"
  | "pattern"
  | "directory"
  // Part of the work given to a subagent: a fresh run of the same Bot. See `SubtaskStep`.
  | "subtask"
  // Escouade (#1538) : la lecture d'une compétence (`load_skill`), dite par ses mots dans le résumé.
  | "skill";

export type StepDetails = {
  eventCallId?: string;
  id: string;
  kind: StepKind;
  label: string;
  /** What it was done to: a query, a page, a connector. Muted beside the label. */
  detail?: string;
  href?: string;
  pending: boolean;
  failed: boolean;
  refused: boolean;
  /** Escouade (#2208) : refusée par la personne, et non par une règle. */
  declined?: true;
  /**
   * Escouade (#454) : sans résultat, et sa réponse le dit : « non exécutée », ou « peut-être faite »
   * (un appel resté sans réponse, réparé au message suivant). `output` est alors la phrase de la
   * personne, dans sa langue (`outcomeForPerson`).
   */
  unfinished?: Unfinished;
  reason?: string;
  /** Pages a browser step opened, or a fetch read; zero for anything else. */
  pages: number;
  /** The connector a connector step reached, said the way a person would. */
  connector?: string;
  inputs: [string, string][];
  output?: string;
  /** The output is a file, a command's output or a search's matches: drawn as it came, not as markdown. */
  verbatim?: boolean;
  /**
   * Escouade (#251) : the runtime's exact text, for a call its input validation refused, drawn
   * folded under `output`, which then holds the person's sentence.
   */
  technical?: string;
  /**
   * The pages a web search found or a page read returned, read out of the provider's answer. When
   * set, the step opens to these and nothing else: its inputs were the model's (an objective, a
   * session id) and its output was the provider's JSON.
   */
  sources?: ResearchSource[];
  /**
   * Escouade (#1905) : une lecture d'agenda ou une recherche de créneaux, dite dans la langue de la
   * personne. L'étape s'ouvre sur elle seule : ses arguments étaient écrits par le modèle.
   */
  agenda?: VueAgenda;
  /** Escouade (#1905) : `output` est du texte, jamais du Markdown (un refus d'une lecture d'agenda). */
  texteBrut?: true;
  /** A subtask's own facts, which its row reads to find and draw the steps it took. */
  subtask?: {
    toolCallId: string;
    task?: string;
    /** Null while it works, after a turn that stopped before it answered, or when it was refused. */
    result: SubagentResult | null;
    /**
     * Escouade (#127) : le collègue qu'un chef d'équipe consulte (`colleague`), quand c'est une
     * consultation et non une copie de lui-même. `id` est le texte de l'appel, pour être connu
     * pendant que le collègue travaille et après un refus : son identifiant, ou son nom affiché
     * (#1459). Le nom vient du résultat (`colleague`), ou de la liste des collègues de la personne
     * (`avecLesNoms`, par `collegueDesigne`).
     */
    consultation?: { id: string; nom?: string };
  };
};

function objectOf(value: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const found = value.find(
        (entry): entry is string => typeof entry === "string" && !!entry.trim(),
      );
      if (found) return found.trim();
    }
  }
  return undefined;
}

function urlsOf(args: Record<string, unknown>): string[] {
  const urls = Array.isArray(args.urls) ? args.urls : [args.url];
  return urls.filter(
    (url): url is string => typeof url === "string" && !!url.trim(),
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A value from a tool's arguments, short enough for one line. */
function inputValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/**
 * The arguments a step lists when it is opened, as a person reads them.
 *
 * A folder step's `grantId` is the id OpenBot gave the folder grant ("host-grant-74138-…"), written
 * for the model; the line already names the file, and Settings > Computer the folder. Listed, an
 * opened "Save a file" read "grantId  host-grant-74138-1794115092137885000" above the file's path.
 */
function readableInputs(
  name: string,
  args: Record<string, unknown>,
): [string, string][] {
  return Object.entries(args)
    .filter(([key]) => !(name.startsWith("host_") && key === "grantId"))
    .map(([key, value]) => [key, inputValue(value)] as [string, string]);
}

/** Escouade (#2208) : les étapes qui ont buté. Le refus de la personne est son choix, pas un problème. */
export function problemesDe(steps: readonly StepDetails[]): number {
  return steps.filter((step) => step.failed || (step.refused && !step.declined))
    .length;
}

export function stepDetails(step: ToolItem): StepDetails {
  return detailsOf(step, new Map());
}

/** `stepDetails`, naming a folder step's folder from the conversation's folder names. */
export function stepDetailsIn(
  folders: FolderNames,
): (step: ToolItem) => StepDetails {
  return (step) => detailsOf(step, folders);
}

function detailsOf(step: ToolItem, folders: FolderNames): StepDetails {
  // #1181 : les étapes d'un sujet précédent ou d'une consultation n'ont
  // pas la carte privée. Ni les arguments ni le résultat ne font foi ici.
  const name = step.toolCall.function.name;
  if (name === GRIST_ADD_TOOL || name === GRIST_UPDATE_TOOL)
    return {
      id: step.id,
      kind: "connector",
      label:
        name === GRIST_ADD_TOOL
          ? unavailableGristAddition()
          : t(
              "Modification dans Grist, détails indisponibles",
              "Grist change, details unavailable",
            ),
      pending: false,
      failed: false,
      refused: false,
      pages: 0,
      inputs: [],
    };
  const args = objectOf(step.toolCall.function.arguments);
  const inputs = readableInputs(step.toolCall.function.name, args);
  if (isBrowserStep(step)) {
    const browser = browserStepDetails(step);
    return {
      id: step.id,
      kind: "browser",
      label: browser.label ?? t("A utilisé le navigateur", "Used the browser"),
      ...(browser.title ? { detail: browser.title } : {}),
      ...(browser.href ? { href: browser.href } : {}),
      pending: browser.pending,
      failed: browser.failed,
      // Escouade (#722) : refusée, elle le dit (« Bloqué »), et non « Sans succès », avec sa raison.
      refused: browser.refused,
      ...(browser.reason ? { reason: browser.reason } : {}),
      // Escouade (#1845) : autorisée, et pas encore finie, comme les autres étapes.
      ...(unfinishedOf(step.result) === "allowed"
        ? { unfinished: "allowed" as const }
        : {}),
      pages: browser.visited ? 1 : 0,
      inputs,
    };
  }

  if (name === SUBAGENT_TOOL) return subtaskDetails(step, args);
  const look = codingLook(name, step.toolCall.function.arguments);
  if (look !== null) {
    // Running whenever it has no result: whether the turn still is, the step's status says.
    const outcome = codingOutcome(step.result, true);
    const { label, detail } = lookStep(name, args, look, outcome);
    const output = outcome.text.replace(/\s+$/, "");
    return {
      id: step.id,
      kind: look,
      label,
      ...(detail ? { detail } : {}),
      pending: step.result === undefined,
      failed: outcome.state === "failed",
      refused: false,
      // Escouade (#454) : une commande ou un fichier sans résultat, dits « non exécutés » ou peut-être faits.
      ...(outcome.state === "not-run" ||
      outcome.state === "maybe-run" ||
      outcome.state === "allowed"
        ? { unfinished: outcome.state }
        : {}),
      pages: 0,
      inputs: [],
      ...(output ? { output, verbatim: true } : {}),
    };
  }
  const answer = step.result === undefined ? undefined : asText(step.result);
  // Behind the marker, or a step the person declined on the conversation's card. See `refusalOf`.
  const reason = refusalOf(answer);
  const refused = reason !== undefined;
  // A refusal is said in the person's words, never in the sentence written for the Bot.
  const body =
    agendaForPerson(name, answer) ??
    (refused ? outcomeForPerson(reason) : answer);
  // A tool whose answer is for the model, not the person; see `ServerToolLine`.
  const own = answersTheModel(name);
  // A tool the Bot was never offered: the runtime's answer lists every tool it has, for the model.
  const unoffered = unofferedTool(step.result);
  // Escouade (#251) : arguments refused by the runtime's input validation; see `ServerToolLine`.
  const invalid =
    refused || answer === undefined
      ? undefined
      : invalidToolCallForPerson(answer, name);
  const failed =
    !refused &&
    (unoffered || invalid !== undefined || toolResultFailed(step.result));
  // Escouade (#454) : « non exécutée » ou « peut-être faite », dite dans la langue de la personne.
  const unfinished = refused || failed ? undefined : unfinishedOf(answer);
  // #1905 : le résultat se lit comme celui d'une étape seule (`ServerToolLine`).
  const agenda = vueAgendaDuResultat(name, answer, { refused, failed });
  const shown = folderStepBody(name, body);
  const outcome = {
    id: step.id,
    pending: step.result === undefined,
    failed,
    refused,
    ...(reason && declinedByPerson(reason) ? { declined: true as const } : {}),
    ...(unfinished ? { unfinished } : {}),
    // Neither what it was given nor what it said: both were for the model (a tool search's query
    // and limit), so the line says what it did and does not open.
    inputs: own ? [] : inputs,
    ...(invalid
      ? { output: invalid.sentence, technical: invalid.detail }
      : unfinished && answer
        ? { output: outcomeForPerson(answer) }
        : // #696 : une étape faite par la personne, dite dans sa langue (`doneByYou`).
          doneByYou(answer)
          ? { output: outcomeForPerson(answer) }
          : body && !own && shown
            ? {
                output: unoffered
                  ? UNOFFERED_TOOL_SENTENCE
                  : sansLignePourEcran(name, shown),
              }
            : {}),
    ...(agenda ? { agenda } : {}),
    ...(refusAgendaEnTexteBrut(name, answer)
      ? { texteBrut: true as const }
      : {}),
  };
  // A folder step names its file and folder ("todo.txt in share"), never a grant id.
  const folderSubject = folderStepSubject(name, args, folders);
  // Not a connector: one of this deployment's own tools, or one an external agent runs itself.
  // Named in words, never as an identifier.
  if (!name.startsWith("mcp__"))
    return {
      ...outcome,
      kind: name === LOAD_SKILL ? "skill" : "tool",
      // Beside "Blocked", what was tried: "Save a file", not "Saved a file", which did not happen.
      label:
        (refused ? ownToolAttempt(name) : null) ??
        readToolName(name, outcome.pending).label,
      ...(folderSubject ? { detail: folderSubject } : {}),
      pages: 0,
    };

  const [, server = "", ...rest] = name.split("__");
  const role = researchRoleOfTool(server, rest.join("__"));
  const { label, detail: application } = readToolName(name);
  // Escouade (#2131) : une lecture de Fichiers nomme son fichier, réussie ou non.
  // Escouade (#2208) : une écriture dans Docs ou Fichiers aussi. Seule la conversation en cours a le reçu.
  const detail =
    sujetDeLEcriture(name, args, undefined, application) ??
    sujetDeLaLecture(name, args, answer, application);
  const urls = role === "fetch" ? urlsOf(args) : [];
  const sources =
    role && !outcome.failed && !refused && !unfinished && body
      ? readResearchSources(body)
      : null;
  const base = { ...outcome, label, ...(sources ? { sources } : {}) };
  if (role === "search") {
    const query = firstString(
      args.query,
      args.objective,
      args.search_queries,
      args.queries,
    );
    return {
      ...base,
      kind: "search",
      ...(query ? { detail: query } : {}),
      pages: 0,
    };
  }
  if (role === "fetch") {
    const [first, ...more] = urls;
    const href = first && /^https?:\/\//.test(first) ? first : undefined;
    return {
      ...base,
      kind: "fetch",
      ...(first
        ? {
            detail: more.length
              ? t(
                  `${hostOf(first)} et ${more.length} de plus`,
                  `${hostOf(first)} and ${more.length} more`,
                )
              : hostOf(first),
          }
        : {}),
      ...(href && !more.length ? { href } : {}),
      pages: Math.max(urls.length, 1),
    };
  }
  return {
    ...base,
    kind: "connector",
    ...(isEventTool(name) ? { eventCallId: step.toolCall.id } : {}),
    ...(isEventTool(name) && "output" in outcome
      ? { output: forDisplay(outcome.output), verbatim: true }
      : {}),
    ...(detail ? { detail } : {}),
    pages: 0,
    connector: connectorName(server, locale()),
  };
}

/**
 * A subtask as a step: what it was asked to do, and how it ended.
 *
 * Stopping before an action that needs approval is not a failure. Nothing was done, and the Bot that
 * started it does that action itself, in the conversation, where the person is asked. So the row
 * says it was handed back and nothing more urgent: the approval card, when there is one, is the
 * Bot's own, further down.
 */
function subtaskDetails(
  step: ToolItem,
  args: Record<string, unknown>,
): StepDetails {
  const task =
    typeof args.task === "string" && args.task.trim()
      ? args.task.trim()
      : undefined;
  const answer = step.result === undefined ? undefined : asText(step.result);
  const refused = answer?.startsWith(REFUSAL_MARKER) ?? false;
  const result = sansSourcesDeLaConsultation(
    answer === undefined || refused ? null : readSubagentResult(answer),
  );
  /*
   * Escouade (#82) : une consultation donne à la personne son propre texte (`personne`, ou la
   * dernière ligne d'un refus). Sa réponse arrive dans l'enveloppe de contenu non fiable, que
   * `StepOutput` retire (`forDisplay`) : la carte montre le contenu, pas l'avertissement écrit pour
   * le modèle.
   */
  const refusal = refused
    ? answer?.slice(REFUSAL_MARKER.length).trim()
    : undefined;
  const output = refused
    ? (texteDeLaPersonne(refusal) ?? refusal)
    : result && "answer" in result
      ? result.answer
      : result && "error" in result
        ? (result.personne ?? result.error)
        : undefined;
  /*
   * Escouade (#127) : le collègue consulté, d'après l'appel tant qu'aucun résultat ne le nomme. Le
   * serveur le nomme dans tout résultat d'une consultation ; un refus ne porte que le texte de la
   * personne. Se nommer soi-même lance une copie de soi : `sansSoiMeme` le défait, puisque l'appel ne
   * dit pas quel collègue IA l'a fait, et que seul l'écran le sait (`ToolActivity`).
   */
  const nomme =
    typeof args.colleague === "string" && args.colleague.trim()
      ? args.colleague.trim()
      : undefined;
  const consultation = result?.colleague
    ? { id: result.colleague.id, nom: result.colleague.name }
    : nomme && (result === null || refused)
      ? { id: nomme }
      : undefined;
  /*
   * Escouade (#454) : réparée au message suivant (« Maybe run: … », « Not run: … »), une sous-tâche
   * n'a rien rendu, sans avoir échoué : peut-être faite, ou non exécutée, dans les mots de la personne.
   */
  const unfinished = refused ? undefined : unfinishedOf(answer);
  const shown =
    unfinished && answer !== undefined ? outcomeForPerson(answer) : output;
  return {
    id: step.id,
    kind: "subtask",
    label: t("Sous-tâche", "Subtask"),
    ...(task ? { detail: task } : {}),
    pending: answer === undefined,
    failed:
      !refused &&
      !unfinished &&
      answer !== undefined &&
      (result === null || "error" in result),
    refused,
    ...(unfinished ? { unfinished } : {}),
    pages: 0,
    inputs: [],
    ...(shown ? { output: shown } : {}),
    subtask: {
      toolCallId: step.toolCall.id,
      ...(task ? { task } : {}),
      result,
      ...(consultation ? { consultation } : {}),
    },
  };
}

/**
 * Escouade (#1521) : la réponse d'une consultation, sans la partie structurée que le serveur écrit en
 * dernière ligne pour la mention « Lu à la source » (`@openbot/shared/sources-lues`). La carte et
 * « Demander à » montrent la réponse ; la ligne est pour l'écran, qui la lit dans le résultat brut.
 */
function sansSourcesDeLaConsultation(
  result: SubagentResult | null,
): SubagentResult | null {
  if (!result?.colleague || !("answer" in result)) return result;
  return { ...result, answer: sansLigneDesSources(result.answer) };
}

/** Escouade (#127) : ce pas est-il la consultation d'un collègue par un chef d'équipe. */
export function estUneConsultation(step: StepDetails): boolean {
  return step.subtask?.consultation !== undefined;
}

/**
 * Escouade (#127) : un chef d'équipe qui se nomme lui-même lance une copie de lui, pas une
 * consultation (`server/src/agents/subagent.ts`). Seul l'écran dit quel collègue IA a fait l'appel
 * (`soi`, voir `ToolActivity`) : les pas qui le nomment, lui, redeviennent des sous-tâches, à la
 * casse près comme le serveur.
 *
 * Seulement tant qu'aucun résultat ne nomme le collègue consulté : le serveur ne le nomme que pour
 * une vraie consultation, jamais pour une copie du chef. Ce qu'il a confirmé est plus sûr que ce que
 * l'écran déclare, et ne se défait pas sur la foi de l'écran.
 */
export function sansSoiMeme(
  steps: readonly StepDetails[],
  soi: readonly string[],
): StepDetails[] {
  const moi = new Set(soi.map((id) => id.toLowerCase()));
  return steps.map((step) => {
    if (moi.size === 0 || !step.subtask || step.subtask.result?.colleague)
      return step;
    const { consultation, ...subtask } = step.subtask;
    return consultation && moi.has(consultation.id.toLowerCase())
      ? { ...step, subtask }
      : step;
  });
}

/**
 * Escouade (#127) : le nom de chaque collègue consulté que le résultat ne nomme pas encore (en cours,
 * refusé), pris dans la liste des collègues de la personne, avec la règle du serveur : identifiant,
 * ou nom affiché porté par un seul collègue (`collegueDesigne`, #1459).
 */
export function avecLesNoms(
  steps: readonly StepDetails[],
  roster: readonly { id: string; name: string }[] | undefined,
): StepDetails[] {
  return steps.map((step) => {
    const consultation = step.subtask?.consultation;
    if (!step.subtask || !consultation || consultation.nom) return step;
    const nom = collegueDesigne(roster ?? [], consultation.id)?.name;
    return nom
      ? {
          ...step,
          subtask: { ...step.subtask, consultation: { ...consultation, nom } },
        }
      : step;
  });
}

/** Le nom d'un collègue consulté, ou son identifiant tel que l'appel l'a écrit quand on ne le connaît pas. */
function nomDuConsulte(step: StepDetails): string {
  return (
    step.subtask?.consultation?.nom ?? step.subtask?.consultation?.id ?? ""
  );
}

/** Des noms une seule fois chacun, dans l'ordre où ils viennent. */
function sansDoublon(noms: string[]): string[] {
  return [...new Set(noms.filter(Boolean))];
}

function joinPhrases(phrases: string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? "";
  return `${phrases.slice(0, -1).join(", ")}${t(" et ", " and ")}${phrases.at(-1)}`;
}

/** Le nombre et son nom accordé, en français ou en anglais : « 3 fichiers », "3 files". */
function counted(
  count: number,
  one: string,
  many: string,
  enOne: string,
  enMany: string,
): string {
  return `${count} ${plural(count, one, many, enOne, enMany)}`;
}

/** The site a page is on, as people say it: the host without `www.`. Empty when the address is not one. */
function siteOf(href: string | undefined): string {
  if (!href) return "";
  try {
    const { hostname, protocol } = new URL(href);
    if (protocol !== "http:" && protocol !== "https:") return "";
    return hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * What a group of steps did, as one phrase: "Searched the web and read 2 pages".
 *
 * Counted by kind rather than listed, because the list is what the line opens to. Research is
 * never attributed to a provider; a connector is named, because which system was reached is the
 * person's own fact.
 */
export function summarise(steps: readonly StepDetails[]): string {
  const of = (kind: StepKind) => steps.filter((step) => step.kind === kind);
  const phrases: string[] = [];
  /*
   * Escouade (#1538) : la lecture d'une compétence se dit par ses mots, et d'abord, puisque la méthode
   * se lit avant le travail qu'elle guide : « Lu une compétence et utilisé Données ouvertes ». Elle
   * n'entre pas dans « utilisé N outils », qui ne dirait rien à la personne.
   */
  const skills = of("skill").length;
  if (skills)
    phrases.push(
      skills === 1
        ? t("lu une compétence", "read a skill")
        : t(`lu ${skills} compétences`, `read ${skills} skills`),
    );
  // Claude Code's own words for a run of reads and searches.
  const files = of("file").length;
  if (files)
    phrases.push(
      t(
        `lu ${counted(files, "fichier", "fichiers", "file", "files")}`,
        `read ${counted(files, "fichier", "fichiers", "file", "files")}`,
      ),
    );
  const patterns = of("pattern").length;
  if (patterns)
    phrases.push(
      t(
        `cherché ${counted(patterns, "motif", "motifs", "pattern", "patterns")}`,
        `searched for ${counted(patterns, "motif", "motifs", "pattern", "patterns")}`,
      ),
    );
  const directories = of("directory").length;
  if (directories)
    phrases.push(
      t(
        `listé ${counted(directories, "dossier", "dossiers", "directory", "directories")}`,
        `listed ${counted(directories, "dossier", "dossiers", "directory", "directories")}`,
      ),
    );
  if (of("search").length)
    phrases.push(t("cherché sur le web", "searched the web"));
  const read = of("fetch").reduce((sum, step) => sum + step.pages, 0);
  if (read)
    phrases.push(
      t(
        `lu ${counted(read, "page", "pages", "page", "pages")}`,
        `read ${counted(read, "page", "pages", "page", "pages")}`,
      ),
    );
  const browser = of("browser");
  const browsed = browser.reduce((sum, step) => sum + step.pages, 0);
  // One site is named, as a person would say where they went: "Browsed example.com", "Browsed 3 pages on gov.uk".
  const sites = [
    ...new Set(
      browser.filter((step) => step.pages > 0).map((step) => siteOf(step.href)),
    ),
  ];
  const site = sites.length === 1 ? sites[0] : undefined;
  if (browsed && site)
    phrases.push(
      browsed === 1
        ? t(`consulté ${site}`, `browsed ${site}`)
        : t(
            `consulté ${counted(browsed, "page", "pages", "page", "pages")} sur ${site}`,
            `browsed ${counted(browsed, "page", "pages", "page", "pages")} on ${site}`,
          ),
    );
  else if (browsed)
    phrases.push(
      t(
        `consulté ${counted(browsed, "page", "pages", "page", "pages")}`,
        `browsed ${counted(browsed, "page", "pages", "page", "pages")}`,
      ),
    );
  else if (browser.length)
    phrases.push(t("utilisé le navigateur", "used the browser"));
  const connectors = [
    ...new Set(of("connector").map((step) => step.connector ?? "")),
  ].filter(Boolean);
  if (connectors.length === 1)
    phrases.push(t(`utilisé ${connectors[0]}`, `used ${connectors[0]}`));
  else if (connectors.length > 1)
    phrases.push(
      t(
        `utilisé ${counted(connectors.length, "application", "applications", "connector", "connectors")}`,
        `used ${counted(connectors.length, "application", "applications", "connector", "connectors")}`,
      ),
    );
  /*
   * Escouade (#127) : qui a été consulté, par son nom, comme la personne le dirait : « Consulté
   * Subventions et Veille ». Une consultation refusée n'a consulté personne : elle est comptée à part.
   */
  const consultations = of("subtask").filter(estUneConsultation);
  const consultes = sansDoublon(
    consultations.filter((step) => !step.refused).map(nomDuConsulte),
  );
  if (consultes.length)
    phrases.push(
      t(
        `consulté ${joinPhrases(consultes)}`,
        `consulted ${joinPhrases(consultes)}`,
      ),
    );
  const refusees = consultations.filter((step) => step.refused).length;
  if (refusees)
    phrases.push(
      refusees === 1
        ? t("une consultation refusée", "one consultation refused")
        : t(
            `${refusees} consultations refusées`,
            `${refusees} consultations refused`,
          ),
    );
  const subtasks = of("subtask").length - consultations.length;
  if (subtasks)
    phrases.push(
      subtasks === 1
        ? t("lancé une sous-tâche", "ran a subtask")
        : t(`lancé ${subtasks} sous-tâches`, `ran ${subtasks} subtasks`),
    );
  const tools = of("tool").length;
  if (tools)
    phrases.push(
      t(
        `utilisé ${counted(tools, "outil", "outils", "tool", "tools")}`,
        `used ${counted(tools, "outil", "outils", "tool", "tools")}`,
      ),
    );
  const sentence = joinPhrases(phrases);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const KIND_ICONS = {
  search: IconSearch,
  fetch: IconFileText,
  browser: IconWorld,
  connector: IconPlug,
  tool: IconTool,
  file: IconFileText,
  pattern: IconSearch,
  directory: IconFolder,
  subtask: IconSubtask,
  skill: IconBook,
} as const;

export function StepIcon({
  kind,
  size = "size-4",
}: {
  kind: StepKind;
  size?: string;
}) {
  const Icon = KIND_ICONS[kind];
  return <Icon aria-hidden className={`${size} shrink-0`} stroke={2} />;
}

/**
 * One small icon per kind of step, overlapped, in the order they first happened.
 *
 * The first is drawn on top. Drawn the other way, each circle's ring cuts into the icon before it,
 * and a magnifying glass with its handle cut off reads as the letter C.
 *
 * Escouade (#509) : exporté pour la ligne des étapes d'un sujet précédent (`sujet-separation.tsx`).
 */
export function IconStack({ kinds }: { kinds: StepKind[] }) {
  return (
    <span aria-hidden className="flex items-center">
      {kinds.map((kind, index) => (
        <span
          data-kind={kind}
          key={kind}
          style={{ zIndex: kinds.length - index }}
          className={`relative flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background ${
            index > 0 ? "-ml-1.5" : ""
          }`}
        >
          <StepIcon kind={kind} size="size-4" />
        </span>
      ))}
    </span>
  );
}

export function StepStatus({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  if (step.pending)
    return (
      <span className="shrink-0 text-muted-foreground">
        {active
          ? t("En cours", "In progress")
          : t("Non terminé", "Not completed")}
      </span>
    );
  if (step.declined)
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Refusé", "Declined")}
      </span>
    );
  if (step.refused)
    return (
      <span className="shrink-0 text-destructive">
        {t("Bloqué", "Blocked")}
      </span>
    );
  if (step.failed)
    return (
      <span className="shrink-0 text-warning">
        {t("Sans succès", "Didn't work")}
      </span>
    );
  // Escouade (#454) : une étape réparée dit ce qu'on en sait, jamais rien.
  if (step.unfinished === "maybe-run")
    return (
      <span className="shrink-0 text-warning">
        {t("Peut-être fait", "Maybe done")}
      </span>
    );
  if (step.unfinished === "not-run")
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Non exécuté", "Not run")}
      </span>
    );
  if (step.unfinished === "allowed")
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Autorisé", "Allowed")}
      </span>
    );
  return null;
}

/** One step, as a folded line opens to it. Also how a subtask's card lists the steps it took. */
export function StepRow({
  step,
  active,
}: {
  step: StepDetails;
  active: boolean;
}) {
  if (step.kind === "subtask")
    return <SubtaskStep active={active} step={step} />;
  /*
   * The step still working shimmers, as the group's own line does while it runs. "In progress" in
   * muted text beside a label drawn exactly like the finished steps above it read as one more static
   * row: a person watching four "Fetch emails" lines and a fifth with no result took the Bot for dead.
   */
  const action = step.eventCallId
    ? { "data-action-step": step.eventCallId }
    : {};
  const running = active && step.pending;
  const line = (
    <span className="flex min-w-0 items-center gap-2">
      <StepIcon kind={step.kind} />
      <span className={running ? "shrink-0 tool-line-running" : "shrink-0"}>
        {step.label}
      </span>
      {step.href ? (
        <a
          href={step.href}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current"
        >
          {step.detail ?? step.href}
        </a>
      ) : step.detail ? (
        <span className="truncate text-muted-foreground">{step.detail}</span>
      ) : null}
      <StepStatus step={step} active={active} />
    </span>
  );
  const reason =
    step.failed && step.kind === "browser" ? (
      <p className="mt-0.5 pl-6 text-destructive">
        {step.reason ??
          t(
            "Impossible de terminer cette étape.",
            "Couldn't finish this step.",
          )}
      </p>
    ) : null;
  // A browser step says everything it has in its line. Anything else opens to what it was given
  // and what came back, which no other place in the transcript shows.
  if (step.kind === "browser" || (!step.inputs.length && !step.output))
    return (
      <li className="min-w-0" {...action}>
        {line}
        {reason}
      </li>
    );
  return (
    <li className="min-w-0" {...action}>
      <details className="tool-line min-w-0">
        <summary className="flex cursor-pointer list-none items-center gap-1.5">
          <span
            aria-hidden
            className="tool-line-chevron shrink-0 text-xs text-muted-foreground transition-transform"
          >
            ▸
          </span>
          {line}
        </summary>
        <div className="mt-1.5 space-y-2 pl-5">
          {step.sources ? (
            <ResearchResults
              label={
                RESEARCH_RESULTS_LABELS[
                  step.kind === "search" ? "search" : "fetch"
                ]
              }
              sources={step.sources}
            />
          ) : null}
          {step.agenda ? <ResultatAgenda vue={step.agenda} /> : null}
          {step.inputs.length && !step.sources && !step.agenda ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
              {step.inputs.map(([key, value]) => (
                <div className="contents" key={key}>
                  <dt>{key}</dt>
                  <dd className="min-w-0 break-words text-foreground/80">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {step.output && !step.sources && !step.agenda ? (
            step.technical ? (
              <InvalidCallBody detail={step.technical} sentence={step.output} />
            ) : step.texteBrut ? (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {step.output}
              </p>
            ) : (
              <StepOutput output={step.output} verbatim={step.verbatim} />
            )
          ) : null}
        </div>
      </details>
    </li>
  );
}

/**
 * What a step got back, in a soft box cut to a few lines and faded at the foot, with Show all to
 * read the rest. Not a scrolling box: inside the group's own list, a second scrollbar beside the
 * first was the hardest thing on the screen to read past.
 */
export function StepOutput({
  output,
  verbatim,
}: {
  output: string;
  verbatim?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (element) setLong(element.scrollHeight > element.clientHeight + 1);
  }, []);
  return (
    <div className="rounded-md bg-muted/50 px-3 py-2">
      <div
        className={`relative ${open ? "" : "max-h-40 overflow-hidden"}`}
        ref={measure}
      >
        {verbatim ? (
          <pre className="font-mono whitespace-pre-wrap break-words">
            {output}
          </pre>
        ) : (
          <div className="[&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium">
            <Streamdown
              components={markdownComponents}
              // #1674 : ce qu'une étape a rendu arrive entier ; un `[` d'un tiers n'y est pas un lien à finir.
              parseIncompleteMarkdown={false}
              plugins={markdownPlugins}
              rehypePlugins={markdownRehypePlugins}
              remarkPlugins={toolResultRemarkPlugins}
              translations={markdownTranslations()}
            >
              {forDisplay(output)}
            </Streamdown>
          </div>
        )}
        {long && !open ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-muted to-transparent" />
        ) : null}
      </div>
      {long ? (
        <button
          className="mt-1 text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open
            ? t("Afficher moins", "Show less")
            : t("Tout afficher", "Show all")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Escouade (#127) : le message d'attente d'un chef d'équipe qui consulte, au nom des spécialistes
 * (spec 01, §4) : « Consulte Subventions et Veille… ». Une sous-tâche lancée dans le même pas est dite
 * après eux.
 */
export function enConsultation(noms: string[], sousTaches: number): string {
  const qui = joinPhrases(noms);
  if (sousTaches === 0) return t(`Consulte ${qui}…`, `Consulting ${qui}…`);
  return sousTaches === 1
    ? t(
        `Consulte ${qui} · une sous-tâche en cours…`,
        `Consulting ${qui} · working on a subtask…`,
      )
    : t(
        `Consulte ${qui} · ${sousTaches} sous-tâches en cours…`,
        `Consulting ${qui} · working on ${sousTaches} subtasks…`,
      );
}

/** Escouade (#540) : un spécialiste consulté, tel que la ligne repliée le montre. */
export type Consulte = {
  id: string;
  nom: string;
  /** La graine de sa tête, prise dans la liste de la personne ; son identifiant sinon. */
  seed: string;
  /** Une de ses consultations est en cours. */
  running: boolean;
  /** Une de ses consultations a rendu une réponse. */
  rendue: boolean;
};

/** Au plus trois têtes sur la ligne : le libellé, lui, les nomme tous. */
const TETES_MONTREES = 3;

/**
 * Escouade (#540) : les spécialistes que montre la ligne repliée d'un groupe d'étapes, une fois
 * chacun, dans l'ordre de leurs consultations. Une consultation refusée n'a consulté personne : elle
 * n'a pas de tête, comme elle n'a pas de nom dans le libellé (`summarise`).
 */
export function consultesDe(
  steps: readonly StepDetails[],
  active: boolean,
  roster:
    | readonly { id: string; name: string; avatarSeed?: string }[]
    | undefined,
): Consulte[] {
  const parId = new Map<string, Consulte>();
  for (const step of steps) {
    const consultation = step.subtask?.consultation;
    if (!consultation || step.refused) continue;
    /*
     * Escouade (#1459) : le collègue de la liste, nommé par son identifiant ou par son nom affiché,
     * comme le serveur le reconnaît. « Rédaction » et `redaction` sont alors une seule tête.
     */
    const collegue = collegueDesigne(roster ?? [], consultation.id);
    const cle = (collegue?.id ?? consultation.id).toLowerCase();
    const running = active && step.pending;
    const rendue = etatDeLaConsultation(step, running) === "rendue";
    const deja = parId.get(cle);
    if (deja) {
      deja.running ||= running;
      deja.rendue ||= rendue;
      continue;
    }
    const seed = collegue?.avatarSeed;
    parId.set(cle, {
      id: collegue?.id ?? consultation.id,
      nom: nomDuConsulte(step),
      seed: seed || consultation.id,
      running,
      rendue,
    });
  }
  return [...parId.values()];
}

/**
 * Escouade (#540) : la tête d'un spécialiste consulté (20 px), avec son état. Il travaille tant que
 * sa consultation est en cours ; il a fini pendant 30 secondes quand elle rend sa réponse sous vos
 * yeux, puis il est au repos. Refusée, en échec ou arrêtée, il n'a rien fini. Rouverte plus tard, la
 * consultation est au repos. Un spécialiste consulté n'attend jamais de validation : il rend la main
 * (`inbox: false`).
 */
function TeteConsultee({ consulte }: { consulte: Consulte }) {
  const state = useColleagueState(
    { waiting: false, working: consulte.running },
    { inbox: false },
  );
  return (
    <ColleagueFace
      name={consulte.nom}
      seed={consulte.seed}
      size={CONSULTED_FACE}
      state={consulte.running ? "working" : consulte.rendue ? state : "idle"}
    />
  );
}

export function ToolActivity({
  group,
  active,
}: {
  group: ToolGroup;
  /** This is the newest row of a turn still in flight, so a step without a result is running. */
  active: boolean;
}) {
  const folders = useContext(FolderNamesContext);
  /*
   * Escouade (#127) : le collègue IA dont c'est la conversation. La conversation de l'app
   * (`channel-chat.tsx`) configure son agent sous l'identifiant du canal (`channelAgentId`) : c'est
   * le collègue qu'elle déclare à l'écran qui le dit. Escouade (#150) : lu dès le premier rendu
   * (`useBotOnScreen`), et non après l'effet de `useActiveBot`, pour qu'un chef qui se nomme
   * lui-même ne passe jamais, même une image, pour une consultation.
   *
   * La lecture de l'agent (`botOfAgent`) est défensive : aucune surface de l'app ne dessine cette
   * carte sans déclarer son collègue. Elle vaut pour un agent configuré sous l'identifiant du
   * collègue lui-même, et écarte l'identifiant d'un canal et `default`, l'agent que le SDK prend
   * quand on ne lui en nomme aucun.
   */
  const chat = useCopilotChatConfiguration();
  const ecran = useBotOnScreen();
  const soi = [
    botOfAgent(chat?.agentId ? { agentId: chat.agentId } : undefined),
    ecran,
  ].filter((id): id is string => id !== undefined);
  const details = sansSoiMeme(group.steps.map(stepDetailsIn(folders)), soi);
  /*
   * Escouade (#127) : le nom des collègues consultés, pris dans la liste des collègues de la personne
   * tant qu'aucun résultat ne les nomme. Lue seulement quand le groupe compte une consultation, et
   * par le client du contexte, ou celui de l'app : une conversation dessinée sans fournisseur de
   * requêtes, comme dans des tests, ne casse pas pour autant.
   */
  const consulte = details.some(estUneConsultation);
  const roster = useQuery(
    { ...agentListQueryOptions(), enabled: consulte },
    useContext(QueryClientContext) ?? queryClient,
  ).data;
  const steps = consulte ? avecLesNoms(details, roster) : details;
  const running = active && steps.some((step) => step.pending);
  const current = steps.find((step) => step.pending);
  const pendingSubtasks = steps.filter(
    (step) => step.pending && step.kind === "subtask",
  );
  const consulting = sansDoublon(
    pendingSubtasks.filter(estUneConsultation).map(nomDuConsulte),
  );
  const working = pendingSubtasks.filter(
    (step) => !estUneConsultation(step),
  ).length;
  const issues = problemesDe(steps);
  /*
   * Escouade (#540) : la consultation se voit. La ligne porte la tête de chaque spécialiste consulté,
   * avec son état, à la place de l'icône des sous-tâches quand toutes en sont.
   */
  const consultes = consulte ? consultesDe(steps, active, roster) : [];
  const parLesTetes =
    consultes.length > 0 &&
    steps
      .filter((step) => step.kind === "subtask")
      .every((step) => estUneConsultation(step) && !step.refused);
  const kinds = [...new Set(steps.map((step) => step.kind))].filter(
    (kind) => !parLesTetes || kind !== "subtask",
  );
  // The folded line draws its own steps, so a waiting approval gets its card beside it, not inside.
  return (
    <>
      <ToolLine
        bare
        face={
          consultes.length > 0 ? (
            <span className="flex items-center gap-0.5">
              {consultes.slice(0, TETES_MONTREES).map((one) => (
                <TeteConsultee consulte={one} key={one.id} />
              ))}
            </span>
          ) : undefined
        }
        icon={kinds.length > 0 ? <IconStack kinds={kinds} /> : undefined}
        label={
          running && consulting.length
            ? enConsultation(consulting, working)
            : running && working
              ? working === 1
                ? t("Sous-tâche en cours…", "Working on a subtask…")
                : t(
                    `${working} sous-tâches en cours…`,
                    `Working on ${working} subtasks…`,
                  )
              : running && current
                ? `${current.label}…`
                : summarise(steps)
        }
        detail={
          issues
            ? counted(issues, "problème", "problèmes", "issue", "issues")
            : undefined
        }
        running={running}
      >
        <ol className="space-y-2 py-1">
          {steps.map((step) => (
            <StepRow key={step.id} step={step} active={active} />
          ))}
        </ol>
      </ToolLine>
      <PendingApprovals
        toolCallIds={group.steps.map((step) => step.toolCall.id)}
      />
      {consulte ? <ConnexionsDesConsultations steps={steps} /> : null}
    </>
  );
}
