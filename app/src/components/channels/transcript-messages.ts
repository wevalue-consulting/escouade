import type { Message } from "@ag-ui/core";

/**
 * What a transcript shows while a brand-new channel is still joining.
 *
 * NOT DECIDED ON `messages.length`: the runtime replaces its messages wholesale, so the seed would
 * be dropped on the first assistant token with the person's own turn already gone. A role rather
 * than an id, because the agent's copy and the restored copy each mint their own.
 */
export function transcriptMessages(
  messages: readonly Message[],
  seed: Message | null,
): readonly Message[] {
  if (seed === null) {
    return messages;
  }
  if (messages.some((message) => message.role === "user")) {
    return messages;
  }
  return [seed, ...messages];
}

/** The person's message, in the shape the transcript and the agent both take. */
export function seedMessage(text: string, id: string): Message {
  return { id, role: "user", content: text };
}

/**
 * The message a channel was created by, waiting for the screen that will send it.
 *
 * A module-level map rather than router state because `HistoryState` is an empty interface and
 * typing a value into it means augmenting `@tanstack/history`, which is not a dependency of this
 * app. It also earns something router state would not give: taking is destructive, so a component
 * that mounts twice cannot send the same message twice.
 *
 * Deliberately not persisted. A reload finds nothing here, which is correct, by then the message
 * is in the thread and arrives through the normal replay.
 */
export type FirstMessage = {
  /**
   * The words, with a `/` skill still at their start as `/<command>`: the server finds the skill
   * there and gives the Bot its instructions, for the first message as for every later one.
   */
  text: string;
  /**
   * Escouade (#2130) : le serveur l'a déjà reçu, avec sa pièce jointe, et l'a mis dans la file de la
   * conversation. C'est de cette file qu'il part (#1103), jamais d'ici : l'amorce ne fait que le
   * montrer (`suivreAmorce`).
   */
  alreadySent?: true;
};

const firstMessages = new Map<string, FirstMessage>();

export function stashFirstMessage(channelId: string, text: string): void {
  firstMessages.set(channelId, { text });
}

/**
 * Escouade (#2130) : où en est, dans la file du serveur, le premier message que l'amorce montre.
 * `inconnu` : la file n'est pas lue, ou ne le porte pas. `en-file` : sa ligne « En attente » est à
 * l'écran. `pris` : cette page l'a pris pour un tour, et sa ligne n'est plus dessinée. `parti` : la
 * ligne a quitté la file sans être prise ici (Retirer, ou un autre onglet).
 */
export type EtatAmorce = "inconnu" | "en-file" | "pris" | "parti";

export function suivreAmorce(
  avant: EtatAmorce,
  file:
    | { messages: readonly { text: string }[]; reconciling?: boolean }
    | undefined,
  text: string,
): EtatAmorce {
  if (!file || avant === "parti") return avant;
  if (file.messages.some((message) => message.text.trim() === text.trim()))
    return "en-file";
  if (file.reconciling) return "pris";
  return avant === "en-file" ? "parti" : avant;
}

/**
 * Un seul exemplaire à l'écran : l'amorce, ou sa ligne en file. Retiré, le message n'y est plus.
 * `lecture` : le fil ou la file sont encore en lecture, et ne disent pas où il est.
 */
export function amorceVisible(etat: EtatAmorce, lecture: boolean): boolean {
  return etat === "pris" || (etat === "inconnu" && lecture);
}

/** Escouade (#2130) : un premier message à montrer seulement, voir `alreadySent`. */
export function stashSentFirstMessage(channelId: string, text: string): void {
  // Une pièce envoyée sans un mot n'a rien à montrer avant la relecture.
  if (!text.trim()) return;
  firstMessages.set(channelId, { text, alreadySent: true });
}

/** Read the pending first message and forget it. Null for a channel opened any other way. */
export function takeFirstMessage(channelId: string): FirstMessage | null {
  const message = firstMessages.get(channelId) ?? null;
  firstMessages.delete(channelId);
  return message;
}

/** #1098 : les sujets créés en arrière-plan n'ont pas encore pris leur premier message. */
export function forgetFirstMessages(): void {
  firstMessages.clear();
}
