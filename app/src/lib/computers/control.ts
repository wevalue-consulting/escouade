import { tryClient } from "@/lib/client";

/**
 * Handing control of a Bot's computer to a person, and back.
 *
 * Plain functions rather than factories, and every one of them fails closed. Nothing here is cached:
 * who holds the wheel is a fact about this second, and a stale copy of it would be worse than no
 * copy — it would show somebody a screen they cannot drive, or let them think they can.
 *
 * The reads answer `null` on failure rather than throwing. A panel that cannot say who is driving
 * should say nothing, not tear down the screen the person is looking at.
 */

export type { ComputerControlState as ControlState } from "@openbot/shared/computer-control";

import type {
  ComputerControlState as ControlState,
  RequestHelpInput,
} from "@openbot/shared/computer-control";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";

function callControl(
  computerId: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) {
  return tryClient(`/api/computers/${encodeURIComponent(computerId)}${path}`, {
    ...(body === undefined ? {} : { method: "POST", body }),
    signal,
  }).then(controlFrom);
}

async function controlFrom(response: Response): Promise<ControlState | null> {
  if (!response.ok) return null;
  const value: unknown = await response.json().catch(() => null);
  if (!value || typeof value !== "object" || !("holder" in value)) return null;
  if (value.holder !== "bot" && value.holder !== "human") return null;
  return value as ControlState;
}

/**
 * The reason a request for the wheel gave, when the Bot raised it: what the Bot needs the person for. A person's own
 * take (`manual`) carries the app's own words for asking ("I want to take control of the browser."), and echoing them
 * back read as though the person had said them. Nothing then, and nothing for a request this state does not describe.
 */
export function botsReason(control: ControlState | null): string | undefined {
  return control?.request && control.request.source !== "manual"
    ? control.reason
    : undefined;
}

export function readControl(
  computerId: string,
  requestId?: string,
  signal?: AbortSignal,
) {
  return callControl(
    computerId,
    `/control${requestId ? `?requestId=${encodeURIComponent(requestId)}` : ""}`,
    undefined,
    signal,
  );
}

// #1067. La route est absente sans passerelle. Elle répond aussi 404 quand
// le poste est inaccessible à cette personne. Ne pas déduire lequel des deux.
export async function pollControl(computerId: string, signal: AbortSignal) {
  const response = await tryClient(
    `/api/computers/${encodeURIComponent(computerId)}/control`,
    { signal },
  );
  if ([401, 403, 404].includes(response.status)) return "unavailable" as const;
  return controlFrom(response);
}

export async function takeControl(computerId: string, requestId?: string) {
  const id =
    requestId ??
    (
      await callControl(computerId, "/control/request", {
        reason: "I want to take control of the browser.",
        // A person's own take, so nothing shows its reason back to them as though the Bot had asked.
        source: "manual",
      } satisfies RequestHelpInput)
    )?.request?.id;
  return id
    ? callControl(computerId, "/control/take", { requestId: id })
    : null;
}

export function releaseControl(computerId: string, requestId: string) {
  return callControl(computerId, "/control/release", { requestId });
}

export function cancelControl(computerId: string, requestId: string) {
  return callControl(computerId, "/control/cancel", { requestId });
}

/**
 * Supply a secret synchronously and never echo the value back to the UI.
 *
 * The one call here that reports why it failed, because a person is waiting on the answer and a
 * silent failure would leave them typing into something that is not listening.
 */
export async function supplySecret(
  computerId: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await tryClient(
      `/api/computers/${computerId}/human/secret`,
      { method: "POST", body: { text } },
    );
    if (response.ok) return { ok: true };
    // Escouade (#1872) : la phrase du catalogue, ou celle d'ici ; jamais le message technique reçu.
    return {
      ok: false,
      error:
        personMessage(await response.json().catch(() => null)) ??
        t(
          "Impossible de saisir cela dans la page. Réessayez.",
          "Couldn't type that into the page. Try again.",
        ),
    };
  } catch {
    return {
      ok: false,
      error: t(
        "Impossible de joindre l'ordinateur du collègue IA. Réessayez.",
        "Couldn't reach the Bot's computer. Try again.",
      ),
    };
  }
}

/**
 * Serializes human input requests without blocking the caller; ordering matters for typed secrets.
 */
let inputQueue: Promise<unknown> = Promise.resolve();

/**
 * Send one human input event. Returns immediately; delivery is ordered.
 */
export function sendHumanInput(
  computerId: string,
  kind: "click" | "type" | "key" | "scroll",
  body: Record<string, unknown>,
): void {
  inputQueue = inputQueue
    .then(() =>
      tryClient(`/api/computers/${computerId}/human/${kind}`, {
        method: "POST",
        body,
      }),
    )
    // Fire-and-forget: the user can see/retry input failures, while the input queue must keep moving.
    .catch(() => undefined);
}
