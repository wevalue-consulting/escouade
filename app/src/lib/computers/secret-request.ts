// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { SecretProblem } from "@openbot/shared/computer-control";
import type { ToolOutcome } from "@/lib/computers/call";
import { type ControlState, readControl } from "@/lib/computers/control";

/**
 * Escouade (#1872) : attendre la valeur demandée à une personne, et dire au collègue IA ce qui s'est passé.
 *
 * Une demande finie n'est pas un champ rempli : la saisie a pu échouer, la personne a pu prendre la main,
 * l'ordinateur a pu redémarrer. Le collègue IA continuait dans tous ces cas comme si la valeur y était.
 * C'est donc `secretRequest` qui est lu, pas la seule disparition de `secretWanted`.
 */
export type SecretEnd =
  | "supplied"
  | "taken"
  | "lost"
  | "gave up"
  | "cancelled"
  | SecretProblem;

/** Comment la demande a fini, ou rien tant qu'elle attend. */
function finDe(
  { secretRequest, secretWanted }: ControlState,
  requestId: string | undefined,
): SecretEnd | undefined {
  // Un ordinateur qui vient de redémarrer, ou d'avant #1868, ne dit pas ce que la demande est devenue.
  if (!secretRequest) return secretWanted === undefined ? "unknown" : undefined;
  if (requestId && secretRequest.id !== requestId) return "lost";
  switch (secretRequest.status) {
    case "waiting":
      return undefined;
    case "supplied":
      return "supplied";
    case "taken":
      return "taken";
    case "expired":
      return "gave up";
    case "failed":
      return secretRequest.problem ?? "unknown";
    default:
      return "lost";
  }
}

/** Hold the secret-entry call open until its masked prompt is answered, cancelled, or expires. */
export async function awaitSecret(
  botId: string,
  requestId: string | undefined,
  signal: AbortSignal | undefined,
  /** Browser takeovers use server-authoritative request state instead. */
  giveUpAfterMs = 10 * 60_000,
  pollMs = 1_000,
): Promise<SecretEnd> {
  const deadline = Date.now() + giveUpAfterMs;
  while (Date.now() < deadline) {
    // Stop must actually stop, including out of a wait. The SDK aborts this when a person presses it.
    if (signal?.aborted) return "cancelled";
    const state = await readControl(botId).catch(() => null);
    const fin = state ? finDe(state, requestId) : undefined;
    if (fin) return fin;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return "gave up";
}

/**
 * L'échec d'une saisie est-il dépassé ? Il ne vaut que pour sa demande, et tant que personne n'a pris la
 * main, même pendant l'envoi. Un état qui manque, ou un ordinateur qui vient de redémarrer, n'en dit rien.
 */
export function secretFailureIsPast(
  control: ControlState | null,
  requestId: string | undefined,
): boolean {
  if (!control) return false;
  const { holder, secretRequest } = control;
  return (
    holder === "human" ||
    (secretRequest !== undefined &&
      (secretRequest.id !== requestId || secretRequest.status === "taken"))
  );
}

const PAS_REMPLI =
  "Do not continue as if it were filled in, and do not ask for the value in the conversation.";

/** Ce que lit le collègue IA. La valeur n'y est jamais : l'application ne la garde pas. */
export function secretOutcome(end: SecretEnd, label: string): ToolOutcome {
  switch (end) {
    case "supplied":
      return {
        ok: true,
        result: `The person has entered ${label} into the field. It was typed straight into the page and you were not told what it is.`,
      };
    case "cancelled":
      return { ok: true, result: "The request was cancelled." };
    case "gave up":
      return {
        ok: true,
        result: `Nobody entered ${label}. Do not ask for it another way.`,
      };
    case "taken":
      return {
        ok: true,
        result: `The person took control of the browser instead of filling in the field for ${label}. Take a new snapshot to see what they did before you continue.`,
      };
    case "field-gone":
      return {
        ok: false,
        reason: `Nothing was entered: the field for ${label} is no longer on the page. Take a new snapshot, find the field and request it again with its new ref. ${PAS_REMPLI}`,
      };
    case "field-refused":
      return {
        ok: false,
        reason: `Nothing was entered: the field did not take ${label}. It may be read-only, turned off, covered by something else, or made for another kind of value, or the page cut the value short or erased it. Take a new snapshot and request it again for the right field, or ask the person to take control. ${PAS_REMPLI}`,
      };
    case "lost":
      return {
        ok: false,
        reason: `The request for ${label} ended before the person filled in the field: the browser restarted, or another request replaced it. Take a new snapshot and request it again if you still need it. ${PAS_REMPLI}`,
      };
    case "unknown":
      return {
        ok: false,
        reason: `Nothing confirms that ${label} was entered. Take a new snapshot to see whether the field is filled in, and request it again if it is empty. ${PAS_REMPLI}`,
      };
  }
}
