import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import { mintRunAssertion, readRunAssertion } from "./callback-token";
import { sourceThreadId } from "./source-thread";

/**
 * What the deployment tells a remote Bot about the run it is starting.
 *
 * Signed here, where the encryption key lives, so the runtime module never holds a secret. The Bot
 * hands this back when it calls a tool, and it is where the Bot id and the person's name come
 * from: its own token proves which agent is calling, this proves who it is calling for, and
 * neither is read out of the request body any more.
 *
 * Escouade (#1907) : sorti d'`index.ts` tel quel, pour que les essais lisent la règle du serveur.
 */
export const createSignRunForActor =
  (encryptionKey: string) =>
  (
    actorId: string,
    initiator: AuditInitiator = PERSON_INITIATOR,
    // How deep in a Bot-to-Bot chain a headless turn already is; see createGroupConversations.
    depth?: number,
  ) =>
  (
    botId: string,
    runId: string,
    threadId?: string,
    previousAssertion?: unknown,
    chaine?: string,
  ) => {
    const previous = readRunAssertion(previousAssertion, encryptionKey);
    if (previous?.handoff) {
      if (previous.botId !== botId || previous.actorId !== actorId)
        throw new Error(
          "The delegated run identity does not match this Bot and owner.",
        );
      return previousAssertion as string;
    }
    const source = sourceThreadId();
    return mintRunAssertion(
      {
        botId,
        actorId,
        runId,
        threadId,
        ...(source ? { sourceThreadId: source } : {}),
        initiator,
        ...(depth ? { depth } : {}),
        ...(chaine ? { chaine } : {}),
      },
      encryptionKey,
    );
  };
