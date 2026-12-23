import type { Message, ToolCall } from "@ag-ui/core";
import { readControl } from "@/lib/computers/control";
import {
  awaitHandoff,
  forgetHandoff,
  hasActiveHandoff,
  type PendingHandoff,
} from "@/lib/computers/handoff";
import { t } from "@/lib/i18n";
import { handoffReasonForPerson } from "@/lib/i18n/handoff-words";
import { newId } from "@/lib/new-id";
import { runEnCours } from "./approval-context";
import { repairUnansweredToolCalls } from "./repair-history";

export type HandoffAgent = {
  messages: Message[];
  isRunning: boolean;
  setMessages: (messages: Message[]) => void;
  /** Escouade (#208) : la conversation de l'agent du SDK, que lit `runEnCours`. */
  threadId?: string;
};

/**
 * A tool result as text. AG-UI 1.0 lets a tool message carry content parts as well as a string;
 * the placeholders and transport failures this file looks for are only ever text.
 */
function toolText(message: Extract<Message, { role: "tool" }>): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
}

/** These are transport placeholders / retryable transport failures, never accepted results. */
function needsAnswer(message: Message): boolean {
  if (message.role !== "tool") return false;
  const content = toolText(message);
  if (content.trim() === "Forwarded to client") return true;
  try {
    const result: unknown = JSON.parse(content);
    if (result === "Forwarded to client") return true;
    return Boolean(
      result &&
        typeof result === "object" &&
        "ok" in result &&
        result.ok === false &&
        (("reconnecting" in result && result.reconnecting === true) ||
          ("snapshotRequired" in result && result.snapshotRequired === true)),
    );
  } catch {
    return false;
  }
}

export function findPendingTool(
  messages: Message[],
  pending: PendingHandoff,
): ToolCall | null {
  const call = messages
    .flatMap((message) =>
      message.role === "assistant" ? (message.toolCalls ?? []) : [],
    )
    .find(
      (tool) =>
        tool.id === pending.toolCallId &&
        [
          "computer_request_help",
          "computer_navigate",
          "computer_read",
          "computer_snapshot",
        ].includes(tool.function.name),
    );
  if (!call) return null;
  const accepted = messages.some(
    (message) =>
      message.role === "tool" &&
      message.toolCallId === call.id &&
      !needsAnswer(message),
  );
  return accepted ? null : call;
}

const injoignable = (raison?: string | null) =>
  new Error(
    raison ??
      t(
        "L'ordinateur du collègue IA est injoignable. Réessayez pour reprendre.",
        "The computer could not be reached. Retry to resume.",
      ),
  );

/** Resume the restored call on its original channel agent; never add a new user task. */
export async function resumeHandoffTask(
  botId: string,
  pending: PendingHandoff,
  agent: HandoffAgent,
  run: () => Promise<unknown>,
  signal?: AbortSignal,
) {
  const hasCall = agent.messages.some(
    (m) =>
      m.role === "assistant" &&
      m.toolCalls?.some((c) => c.id === pending.toolCallId),
  );
  if (!hasCall)
    throw new Error(
      t(
        "La demande de passage de relais ne figure pas dans cette conversation.",
        "The handoff's tool call is not in this conversation.",
      ),
    );
  if (!findPendingTool(agent.messages, pending))
    throw new Error(
      t(
        "Cette demande a déjà reçu une réponse.",
        "This tool call is already answered.",
      ),
    );
  if (agent.isRunning || hasActiveHandoff(botId, pending.requestId))
    throw new Error(
      t("Cette tâche est déjà en cours.", "This task is already running."),
    );
  /*
   * Escouade (#208) : le dernier run que cette page a envoyé pour cet agent (`runEnCours`), pour
   * que l'instantané pris quand la personne rend la main reste dans la chaîne de la demande, comme
   * pendant le run : après un arrêt pendant la main prise, ou une main injoignable. Après un
   * rechargement de la page, c'est le run de sa reconnexion (`connectAgent`), pour lequel la porte
   * du serveur ne garde pas de chaîne : l'instantané s'écrit hors chaîne, ce que dit le guide
   * (« Suivre une demande dans le registre »).
   */
  const result = await awaitHandoff(
    botId,
    pending.requestId,
    signal,
    undefined,
    runEnCours(agent),
  );
  if (signal?.aborted) return;
  /*
   * Escouade (#247, suite de #188) : le bandeau de reprise montre ce message. `reason` est la phrase
   * anglaise que lit le modèle ; le bandeau la dit comme la carte d'aide, par `handoffReasonForPerson`
   * (le texte de son identifiant, ou une phrase connue du serveur traduite en entier). Une raison que
   * l'interface ne sait pas dire dans sa langue laisse place au repli.
   */
  if (result.reconnecting || result.snapshotRequired)
    throw injoignable(
      handoffReasonForPerson({
        reason: typeof result.reason === "string" ? result.reason : undefined,
        reasonId: result.reasonId,
      }),
    );
  // Another handler/tab may have supplied the result while we waited. Keep accepted work accepted.
  if (!findPendingTool(agent.messages, pending)) return;
  // Escouade (#1868) : relu ici, car le serveur a pu l'apprendre après le clic. Il relance ce tour
  // lui-même : un second tour referait ce que le premier a fait.
  const control = await readControl(botId, pending.requestId, signal);
  if (signal?.aborted) return;
  if (!control) throw injoignable();
  if (control.resumedByServer) {
    forgetHandoff(botId, pending.requestId);
    return;
  }
  const messages = agent.messages.filter(
    (m) =>
      !(
        m.role === "tool" &&
        m.toolCallId === pending.toolCallId &&
        needsAnswer(m)
      ),
  );
  const caller = messages.findIndex(
    (m) =>
      m.role === "assistant" &&
      m.toolCalls?.some((c) => c.id === pending.toolCallId),
  );
  messages.splice(caller + 1, 0, {
    id: newId(),
    role: "tool",
    toolCallId: pending.toolCallId,
    content: JSON.stringify(result),
  });
  agent.setMessages([...repairUnansweredToolCalls(messages)]);
  forgetHandoff(botId, pending.requestId);
  await run();
}
