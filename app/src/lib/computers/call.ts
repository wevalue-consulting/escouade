import {
  COMPUTER_MAYBE_RUN,
  declinedByPerson,
  refusedByGate,
} from "@openbot/shared/approval-outcomes";
import { CONVERSATION_HEADER, RUN_HEADER } from "@openbot/shared/chaine";
import { COMPUTER_LOOKS } from "@openbot/shared/unanswered-calls";
import { tryClient } from "@/lib/client";
import {
  reportComputerActivity,
  withdrawComputerActivity,
} from "@/lib/copilot/computer-activity";

export type ToolOutcome = Record<string, unknown> & { ok: boolean };

/** Escouade (#155) : le run d'un collègue IA, sa conversation et son id (`runEnCours`). */
export type RunDuCollegue = { threadId: string; runId: string };

/**
 * Escouade (#155) : les en-têtes qui nomment ce run au serveur, à étaler dans les options du client.
 * Rien hors d'une conversation. Le navigateur ne donne jamais la chaîne elle-même.
 */
export function enTetesDuRun(run: RunDuCollegue | undefined): {
  headers?: Record<string, string>;
} {
  return run
    ? {
        headers: {
          [CONVERSATION_HEADER]: encodeURIComponent(run.threadId),
          [RUN_HEADER]: encodeURIComponent(run.runId),
        },
      }
    : {};
}

/**
 * The calls that never reach the Bot's screen.
 *
 * Reading a file or running a command happens on the computer, not on the display, so announcing
 * them opened the live screen on whatever still page was already there — a pane that arrived for an
 * action nobody could see, which is indistinguishable from one that arrived for no reason.
 *
 * A LIST OF EXCEPTIONS, NOT A LIST OF PERMITS, and deliberately so: a browser path added later and
 * never added here goes on announcing itself, which is what every browser path already does. The
 * failure mode of forgetting this list is a pane that opens, not one that silently stops.
 */
const OFF_SCREEN_PATHS = new Set([
  "/files/list",
  "/files/read",
  "/files/write",
  "/exec",
]);

/**
 * Escouade (#454) : les chemins qui ne font que regarder (une capture de la page, sa lecture, la
 * liste ou la lecture d'un fichier). Arrêtés en route, ils n'ont rien changé. Tout autre chemin, un
 * chemin ajouté plus tard compris, peut agir : arrêté en route, il a peut-être eu lieu.
 */
const LOOKS_ONLY = new Set([
  "/snapshot",
  "/screenshot",
  "/read",
  "/files/list",
  "/files/read",
]);

/**
 * Escouade (#454) : les mêmes regards, par le nom de l'outil (la route des validations). La liste
 * de `shared/unanswered-calls.ts`, que le serveur lit aussi pour un tour sans navigateur.
 */
export const LOOKING_TOOLS: ReadonlySet<string> = COMPUTER_LOOKS;

/**
 * Escouade (#454) : ce que lit le collègue IA d'une action d'ordinateur arrêtée par le Stop.
 *
 * DANS LE DOUTE, C'EST « PEUT-ÊTRE FAIT ». Une demande partie vers l'ordinateur a pu être exécutée :
 * annuler la requête n'arrête pas un clic, une saisie ou une commande que l'ordinateur a déjà reçus.
 * « Stopped. » laissait croire qu'elle n'avait rien fait, et le collègue IA la refaisait. Elle reçoit
 * `COMPUTER_MAYBE_RUN`, à vérifier avant de refaire. « Stopped. » reste vrai d'une action qui n'est
 * pas partie (`left` faux : le tour était déjà arrêté) et d'un regard, qui n'a rien changé.
 */
export function stoppedComputerCall(
  left: boolean,
  looksOnly: boolean,
): ToolOutcome {
  return left && !looksOnly
    ? { ok: false, reason: COMPUTER_MAYBE_RUN, stopped: true, maybeRun: true }
    : { ok: false, reason: "Stopped.", stopped: true };
}

/**
 * Exported for the test that covers what a Bot is told when a call is refused.
 *
 * The distinctions this draws from a status and a body decide the model's next step, and they are
 * drawn nowhere else, so they are worth pinning without standing up the tool registrations and the
 * runtime around them.
 */
export async function callComputer(
  botId: string,
  path: string,
  /*
   * A body, not a `RequestInit`. The client serialises it, so a caller that stringified first would
   * send a JSON string of a JSON string — which is what happened, briefly, when this moved over.
   */
  init?: { method?: string; body?: unknown },
  signal?: AbortSignal,
  /**
   * Escouade (#155) : le run du collègue IA qui fait l'action (`runEnCours`). Le serveur y lit la
   * chaîne de la demande, pour que l'entrée au registre la porte. Absent hors d'une conversation.
   */
  runDuCollegue?: RunDuCollegue,
): Promise<ToolOutcome> {
  // Escouade (#454) : un tour déjà arrêté n'envoie rien ; l'action n'a pas eu lieu.
  if (signal?.aborted) return stoppedComputerCall(false, LOOKS_ONLY.has(path));
  // Announce before the call so the screen can open while the action is running.
  const run = OFF_SCREEN_PATHS.has(path) ? null : reportComputerActivity(botId);
  let response: Response;
  try {
    response = await tryClient(`/api/computers/${botId}${path}`, {
      method: init?.method,
      body: init?.body,
      // Abort cancels the request and prevents later actions, but cannot undo browser work already executing.
      signal,
      ...enTetesDuRun(runDuCollegue),
    });
  } catch (error) {
    /*
     * An abort is a stopped run, not a computer failure. Escouade (#454) : la demande était partie,
     * et une action a pu avoir lieu (`stoppedComputerCall`).
     */
    if (error instanceof DOMException && error.name === "AbortError") {
      return stoppedComputerCall(true, LOOKS_ONLY.has(path));
    }
    return {
      ok: false,
      reason: "The assistant's computer could not be reached.",
    };
  }

  const body = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!response.ok) {
    /*
     * A REFUSAL IS AN INTENTION, NOT AN ACTION. 403 is a policy, a capability switch or a network
     * rule saying no, and it says so before the browser is touched: there is nothing on the screen
     * to see, because nothing was done to it. Every other failure reached the computer and may have
     * moved it, so those keep the screen they opened.
     */
    if (response.status === 403 && run !== null)
      withdrawComputerActivity(botId, run);
    return failedComputerCall(response.status, body);
  }

  return { ok: true, ...(body ?? {}) };
}

/**
 * What a Bot is told when a computer call came back refused or failed.
 *
 * A result, never a thrown error. The SDK starts no follow-up run after a frontend tool throws, so a
 * throw ends the Bot's turn on the spot with nothing said; a result reaches the model, which can take
 * a fresh snapshot, pick another field, or tell the person what stopped it. Shared with the approval
 * gate's wrapper, which reaches the same computer by another route and must answer the same way.
 */
export function failedComputerCall(
  status: number,
  body: Record<string, unknown> | null,
): ToolOutcome {
  /*
   * A cold start that outlasted the server's wait. Said as what it is: the computer is starting, this
   * call did nothing, and asking again shortly is the right next step. Kept apart from the failures
   * below so the line in the transcript reads as a wait, and so the model is not handed something
   * that looks like a broken computer and gives up on one seconds from ready.
   */
  if (body?.starting === true) {
    return {
      ok: false,
      starting: true,
      notPerformed: true,
      reason:
        typeof body.error === "string"
          ? body.error
          : "The computer is still starting. This call was not performed. Try it again in a moment.",
    };
  }
  /*
   * A rule wants to ask about this call, and it went straight to the computer without its
   * conversation. Nothing was done. `useFrontendTool` in approval-tools sends it again through the
   * approval route, so this result only reaches the Bot from a surface with no conversation at all.
   */
  if (body?.needsConversation === true) {
    return {
      ok: false,
      needsConversation: true,
      notPerformed: true,
      reason:
        typeof body.error === "string"
          ? body.error
          : "This action needs your approval in a chat with this Bot.",
    };
  }
  const reason =
    typeof body?.error === "string" ? body.error : "That did not work.";
  /*
   * Escouade (#722) : un refus de la porte des validations, reconnu à sa phrase (`refusedByGate`),
   * quel que soit le code. La route des validations (`/api/approvals/computer/:botId`), que prend
   * chaque changement, le rend en 400 ; la route directe de l'ordinateur, en 403. Lu comme un
   * échec, il se dessinait « sans succès », et la personne ne voyait ni le refus ni sa raison. Il se
   * dessine en refus, avec la phrase pour la personne (`outcomeForPerson`), jamais celle du collègue
   * IA. Une action équivalente que la personne a déjà refusée se lit comme son refus (`declined`),
   * comme la réponse que le serveur écrit après sa décision (`readOutcome`).
   */
  const byGate = refusedByGate(reason);
  return {
    ok: false,
    reason,
    // Preserve refusal/stale-ref/control distinctions for the model's next step.
    ...(status === 403 || byGate
      ? { refused: true, rule: body?.rule ?? null }
      : {}),
    ...(byGate && declinedByPerson(reason) ? { declined: true } : {}),
    ...(status === 409
      ? body?.humanHasControl === true
        ? {
            humanHasControl: true,
            requestId: body?.requestId,
            handoff: body?.handoff,
          }
        : body?.snapshotRequired === true
          ? { staleRefs: true, snapshotRequired: true }
          : { staleRefs: true }
      : {}),
  };
}
