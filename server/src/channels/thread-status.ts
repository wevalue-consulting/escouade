import type { ThreadReader } from "./thread-routes";

/**
 * Build a {@link ThreadReader} from a thread lookup.
 *
 * Escouade (#106) : la recherche est celle du runner durable (`getLocalThread`, `app.ts`) ; elle
 * était celle du client d'Intelligence avant #31. `getThread` est typée aussi étroitement que ce
 * fichier en a besoin — une méthode qui prend une conversation et une personne, et qui se résout ou
 * lève — pour qu'un test lui passe une doublure.
 *
 * The status check is duck-typed on `error?.status === 404`. Anything that is not that specific
 * shape is rethrown unchanged, never folded into `"unknown"`. A 404 says, in terms this deployment
 * can act on, that the thread is gone; a timeout, a 500, or a malformed answer is a failure to say
 * anything, and treating the two the same would let a browser discard history that is only
 * temporarily unreachable, not actually missing.
 */
export function createThreadReader(lookup: {
  getThread: (params: { threadId: string; userId: string }) => Promise<unknown>;
}): ThreadReader {
  return async (threadId, userId) => {
    try {
      await lookup.getThread({ threadId, userId });
      return "known";
    } catch (error) {
      if ((error as { status?: unknown } | null)?.status === 404) {
        return "unknown";
      }
      throw error;
    }
  };
}
