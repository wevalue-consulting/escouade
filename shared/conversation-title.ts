/**
 * Escouade (#1859) : ce que dit l'aperçu d'une conversation à plusieurs quand le dernier message n'est
 * pas de ceux que tout le groupe lit (`server/src/channels/apercu.ts`). Jamais un titre.
 */
export const APERCU_NON_PARTAGE = "Message non affiché dans l'aperçu.";

/**
 * What a conversation is called before it has a name: the person's first words, or its last message
 * where nobody spoke first (a routine's own conversation, say). Undefined for one nobody has used.
 *
 * Not the last message alone, which by the time anybody looks is usually the Bot's reply: a new
 * conversation used to be called by its answer, Markdown and all, until naming finished, and for
 * good when naming gave up. The server writes both lines as plain text.
 *
 * Here rather than in the app so the server's tests read a roster row the way the sidebar does.
 */
export function untitledLine(channel: {
  opening?: string | null;
  lastMessage?: string | null;
}): string | undefined {
  const last = channel.lastMessage?.trim();
  return (
    channel.opening?.trim() ||
    (last === APERCU_NON_PARTAGE ? undefined : last) ||
    undefined
  );
}
