import { invalidRequest, personError } from "@openbot/shared/person-messages";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { PluginStore } from "../plugins/store";
import type { ThreadIdentity } from "./thread-identity";

/**
 * A thread id for a conversation this deployment keeps no channel for.
 *
 * The direct Bot chat is CopilotKit's own component, and left to itself it generates an id in the
 * browser that says nothing about where the conversation came from. Minting it here puts those
 * threads in the same namespace as every channel's, so one project shared by two deployments can
 * still tell whose conversations are whose.
 *
 * Behind the session guard because a thread id is the name of somewhere a conversation will be
 * stored, and there is no reason for anybody signed out to be handed one.
 */

/**
 * Answers whether Intelligence still has a given thread for a given person.
 *
 * Two outcomes only, and deliberately not a third: `"known"` means the thread is there, `"unknown"`
 * means Intelligence has clearly said it is not. A check that failed to get either answer — a
 * timeout, a 5xx, a client that was never configured right — is not a value this type can hold; the
 * function that implements it throws instead, so `GET /:threadId` below can tell "this thread is
 * gone" from "this thread could not be checked" and answer 502 for the second rather than quietly
 * reporting it as gone.
 */
export type ThreadReader = (
  threadId: string,
  userId: string,
) => Promise<"known" | "unknown">;

/**
 * A UUID-shaped string, nothing more. Not the format `thread-identity.ts` mints — this route also
 * has to answer for a thread a *different* deployment minted, or one minted before this deployment
 * had a name, and `identity.owns` is false for both of those without either meaning the thread is
 * gone. The only question this route can honestly ask is Intelligence's own; the shape check exists
 * only to keep a string that could not possibly be a thread id from reaching Intelligence at all.
 */
const PLAUSIBLE_THREAD_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createThreadRoutes(
  identity: ThreadIdentity,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  /**
   * Absent when this deployment has no way to ask Intelligence about a thread — no client, or a
   * caller that chose not to build one. `GET /:threadId` is then not registered at all, rather than
   * registered and answering 502 to everyone: a route that cannot possibly succeed should not exist.
   * `POST /mint` needs no reader and is unaffected either way.
   */
  readThread?: ThreadReader,
  transcripts?: PluginStore["docsTranscripts"],
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/mint", requireUser, (context) =>
    context.json({ threadId: identity.mint() }),
  );

  if (transcripts) {
    routes.get("/:threadId/docs-transcripts", requireUser, async (context) => {
      context.header("Cache-Control", "private, no-store");
      try {
        const sources = await transcripts.list({
          actorId: context.var.actor.id,
          threadId: context.req.param("threadId"),
        });
        return context.json({ sources });
      } catch {
        return context.body(null, 404);
      }
    });
    routes.get(
      "/:threadId/docs-transcripts/:toolCallId",
      requireUser,
      async (context) => {
        context.header("Cache-Control", "private, no-store");
        try {
          const value = await transcripts.open(
            {
              actorId: context.var.actor.id,
              threadId: context.req.param("threadId"),
            },
            context.req.param("toolCallId"),
            context.req.raw.signal,
          );
          if (value === "changed") return context.body(null, 409);
          if (value) return context.json(value);
        } catch {
          // Aucun message du fournisseur, identifiant ni texte du document.
        }
        return context.body(null, 404);
      },
    );
  }

  if (readThread) {
    /*
     * What this buys the browser: proof, before it sends a single message, that a thread id it
     * remembers from last time is one Intelligence still has. If the answer is no, it can start a
     * fresh thread knowing there is provably nothing left in the old one to lose. Without this route
     * that is not what happens — the browser sends anyway, Intelligence silently starts a new, empty
     * thread under the remembered id, and the person is answered as though the conversation were new
     * with nothing on screen to say their history is gone.
     */
    routes.get("/:threadId", requireUser, async (context) => {
      const threadId = context.req.param("threadId");
      if (!PLAUSIBLE_THREAD_ID.test(threadId)) {
        return context.json(invalidRequest("Not a thread id."), 400);
      }

      try {
        const status = await readThread(threadId, context.var.actor.id);
        return context.json({ known: status === "known" });
      } catch {
        // The reader throws for everything short of a clean known/unknown answer, and what it threw
        // may name an upstream host or otherwise be unfit for a browser to see, so only its kind is
        // logged, not its content. The browser gets "the check failed", which is exactly as much as
        // it is owed: enough to know not to trust `known: false`, nothing that was not already true
        // before this request.
        console.error(
          JSON.stringify({
            type: "thread-status-check-failed",
            note: "Could not determine whether the database still has this thread.",
          }),
        );
        return context.json(
          personError("conversation.status_check_failed"),
          502,
        );
      }
    });
  }

  return routes;
}
