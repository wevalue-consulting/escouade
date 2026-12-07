import { createContext, type ReactNode, useContext, useMemo } from "react";

/**
 * Lets transcript-rendered components add a user turn back into the containing conversation.
 */

type Conversation = {
  /** Submit a user turn from a transcript-rendered component. */
  ask: (text: string) => void;
  /**
   * Escouade (#527) : relance la dernière demande de la personne, sans la retaper ni l'ajouter une
   * seconde fois. Ce qui la suit dans le fil (une réponse à moitié écrite, une réponse entière) est
   * remplacé par la nouvelle réponse (`lib/copilot/retry-request.ts`). Le tour passe par le chemin
   * d'envoi de la conversation : il refuse de partir tant qu'un tour est en cours, et un échec se lit
   * sous le fil, comme celui d'un message envoyé. Absent hors d'une conversation qui sait relancer.
   */
  retry?: () => void;
};

const ConversationContext = createContext<Conversation | null>(null);

export function ConversationProvider({
  ask,
  retry,
  children,
}: {
  ask: (text: string) => void;
  /** Stable, like `ask`: the context keeps its identity across the conversation's renders. */
  retry?: () => void;
  children: ReactNode;
}) {
  // Keep context identity stable across unrelated composer renders.
  const value = useMemo(() => (retry ? { ask, retry } : { ask }), [ask, retry]);
  return (
    <ConversationContext.Provider value={value}>
      {children}
    </ConversationContext.Provider>
  );
}

/** The conversation this component is drawn in, if it is drawn in one. */
export function useConversation(): Conversation | null {
  return useContext(ConversationContext);
}
