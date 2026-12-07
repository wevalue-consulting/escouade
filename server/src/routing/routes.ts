import { invalidRequest, personError } from "@openbot/shared/person-messages";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  type HttpCoworkerRoutingService,
  MAX_ROUTING_TEXT_LENGTH,
} from "./service";

export { defaultRoutingProfile } from "./service";

/**
 * Translate the shared coworker-routing result into the established HTTP contract.
 *
 * Choosing a coworker, applying visibility, invoking the intent model, and recording the canonical
 * audit row are deliberately owned by CoworkerRoutingService. This layer only validates HTTP input
 * and turns its outcome into status codes and JSON.
 */
export function createRoutingRoutes(
  routing: HttpCoworkerRoutingService,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      text?: unknown;
      agentId?: unknown;
      skillSlugs?: unknown;
    } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text)
      return context.json(invalidRequest("A message is required."), 400);
    if (text.length > MAX_ROUTING_TEXT_LENGTH) {
      // L'interface coupe le message à cette longueur avant de demander (`lib/channels/route.ts`).
      return context.json(
        invalidRequest(
          `A message of at most ${MAX_ROUTING_TEXT_LENGTH} characters is required.`,
        ),
        400,
      );
    }
    const agentId =
      typeof body?.agentId === "string" && body.agentId.trim()
        ? body.agentId.trim()
        : null;

    if (
      body?.skillSlugs !== undefined &&
      (!Array.isArray(body.skillSlugs) ||
        !body.skillSlugs.every(
          (slug) =>
            typeof slug === "string" && /^[a-z0-9][a-z0-9-]*$/.test(slug),
        ))
    )
      return context.json(
        invalidRequest("Skills must be an array of commands."),
        400,
      );
    const skillSlugs = body?.skillSlugs as string[] | undefined;

    const detail = await routing.routeDetailed({
      actor: context.var.actor,
      text,
      agentId,
      skillSlugs,
    });
    const { result } = detail;
    if (result.kind === "none") {
      // Escouade (#196) : un code du catalogue (`shared/person-messages.ts`), que l'interface dit
      // dans sa langue ; `error` garde la phrase anglaise d'avant.
      return context.json(
        personError(
          agentId
            ? "routing.agent_unavailable"
            : skillSlugs?.length
              ? "routing.no_agent_for_skills"
              : "routing.no_agent",
        ),
        agentId ? 404 : 409,
      );
    }
    if (result.kind === "ambiguous") {
      return context.json(
        { ...personError("routing.bot_name_ambiguous"), names: result.names },
        409,
      );
    }
    const response = {
      agentId: result.agentId,
      name: result.name,
      reason: result.reason,
      fallback: result.fallback,
      viaMention: result.viaMention,
    };
    // The composer chose this coworker directly, and the legacy response did not expose a model
    // fallback cause for that path. Keep the model-routed response shape unchanged below.
    return context.json(
      agentId ? response : { ...response, undecided: detail.undecided },
    );
  });

  return routes;
}
