import { refusedByGate } from "@openbot/shared/approval-outcomes";
import { readOutcome } from "@/lib/computers/activity";
import {
  invalidToolCallForPerson,
  outcomeForPerson,
} from "@/lib/i18n/server-words";
import { ownToolLabel } from "@/lib/i18n/tool-words";
import type { VisibleChatItem } from "./chat-messages";

type BrowserStep = Extract<VisibleChatItem, { kind: "tool" }>;

/** The browser steps, named in the words every other line uses for them (`shared/tool-name.ts`). */
const BROWSER_STEPS: ReadonlySet<string> = new Set([
  "computer_navigate",
  "computer_read",
  "computer_snapshot",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
]);

/** Whether a tool call is one of the browser steps a tool group draws with its page link. */
export function isBrowserStep(item: BrowserStep): boolean {
  return BROWSER_STEPS.has(item.toolCall.function.name);
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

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

/**
 * Whether the computer turned a browser step away until the Bot looked at the page again.
 *
 * After a person hands the browser back, the computer asks the Bot for a fresh snapshot before it
 * acts on the page. That answer is an instruction for the Bot: nothing happened on the page, and the
 * Bot takes the snapshot and acts again on its own. Drawn, it put the instruction in red under a
 * turn that went on to work, so the transcript leaves it out.
 *
 * Not a handback whose closing snapshot failed. That result also says `snapshotRequired`, carries
 * the handoff's status, and is a real failure the person may need to resume.
 */
export function awaitingFreshLook(step: BrowserStep): boolean {
  if (!isBrowserStep(step)) return false;
  const result = objectOf(step.result);
  return (
    result.ok === false &&
    result.snapshotRequired === true &&
    result.handoffStatus === undefined
  );
}

export function browserStepDetails(step: BrowserStep) {
  const result = objectOf(step.result);
  const args = objectOf(step.toolCall.function.arguments);
  const navigation = step.toolCall.function.name === "computer_navigate";
  const rawUrl = navigation ? (result.url ?? args.url) : undefined;
  let url: URL | undefined;
  try {
    if (typeof rawUrl === "string") {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:")
        url = parsed;
    }
  } catch {
    /* A partial streaming URL is not a link yet. */
  }
  /*
   * A sentence rather than the computer's JSON is the approval's answer for a step the Bot did not
   * carry out: the person declined it, or the turn stopped before it to wait for them. Read as the
   * Computer panel reads it (`readOutcome`), so the transcript does not draw it as done.
   */
  const sentence =
    step.result !== undefined &&
    !isJson(step.result) &&
    !step.result.startsWith("Error:")
      ? readOutcome(step.result)
      : null;
  const failed =
    result.ok === false ||
    result.refused === true ||
    step.result?.startsWith("Error:") === true ||
    sentence?.ok === false;
  /*
   * Escouade (#722) : un refus, dit comme un refus (« Bloqué »), et non comme un échec. Le résultat
   * du navigateur le marque (`refused`, `failedComputerCall`) : une règle d'action, ou la porte des
   * validations reconnue à sa phrase. La réponse que le serveur écrit pour une étape se reconnaît à
   * sa phrase aussi (`refusedByGate`), et elle seule : un « Not done: » n'est pas un refus.
   */
  const refused =
    result.refused === true ||
    (typeof sentence?.reason === "string" && refusedByGate(sentence.reason));
  return {
    label: ownToolLabel(step.toolCall.function.name) ?? undefined,
    href: url?.href,
    title:
      navigation && typeof result.title === "string" && result.title.trim()
        ? result.title
        : url?.hostname,
    /** Not done: it failed, or it was refused. `refused` says which. */
    failed,
    refused,
    /*
     * Last, the sentence for arguments refused by the runtime's input validation (#251). Escouade
     * (#722) : la raison du résultat, dans les mots de la personne (`outcomeForPerson`). Celle d'un
     * refus de la porte est écrite pour le collègue IA (« Leave such values out and try again »).
     */
    reason:
      typeof result.reason === "string"
        ? outcomeForPerson(result.reason)
        : sentence?.ok === false && typeof sentence.reason === "string"
          ? outcomeForPerson(sentence.reason)
          : step.result === undefined
            ? undefined
            : invalidToolCallForPerson(step.result, step.toolCall.function.name)
                ?.sentence,
    visited: navigation && result.ok === true,
    pending: step.result === undefined,
  };
}
