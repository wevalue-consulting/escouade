import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { sameToken } from "../agents/callback-token";
import type { BotAccessCheck } from "../agents/profile-policy";
import {
  type AuditEventInput,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { AppVariables } from "../auth/guards";
import { reasonWithoutStatement } from "../db/query-failure";
import {
  auMieux,
  refusSansTrace,
  TraceRefuseeError,
} from "../trace-obligatoire";
import { type HostAccessBroker, HostAccessRefusedError } from "./broker";
import {
  asHostAccessDesktopResult,
  HOST_ACCESS_DESKTOP_LEASE_MS,
  type HostAccessRouteStatus,
} from "./schema";

/**
 * Said when a folder is asked for and no desktop can answer. Refused at once: queued, the request
 * waited for the operation's two minutes and then failed with the broker's expiry message.
 */
export const NO_DESKTOP_HOST =
  "Only OpenBot Desktop can open folders on this computer. This OpenBot isn't running in it.";
export const DESKTOP_HOST_OFFLINE =
  "The desktop app is offline. Open it, then choose the folder again.";

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization") ?? "";
  const [scheme, token] = value.split(/\s+/, 2);
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

function desktopAuthorized(request: Request, token: string) {
  const given = bearerToken(request);
  return !!given && given.length === token.length && sameToken(given, token);
}

/**
 * A person giving a Bot a folder, taking one away, or stopping folder access, on the trail with the
 * Bot (`bot`, which Activity's Bot column and its Bot filter read) and the folder by the name the
 * Computer page shows it under. Never the folder's path, which the desktop keeps to itself.
 *
 * Escouade (#909, quatrième lot) : la règle de #549 (`trace-obligatoire.ts`). Escouade ne monte plus
 * ces routes depuis #181 (`index.ts` ne construit pas le courtier) ; leur code la suit jusqu'à son
 * retrait avec le bureau.
 * - Donner un dossier à un collègue IA ouvre un accès : c'est un changement. L'accord vit chez le
 *   bureau et dans la mémoire du serveur, hors de toute transaction : sa ligne s'écrit juste après
 *   lui, et un refus du registre le retire aussitôt, avant que la route réponde 503
 *   `audit.write_failed`, comme un lien GitHub refusé révoque le jeton qu'il venait de ranger.
 * - Retirer un dossier, et arrêter l'accès aux dossiers, coupent un accès : ce sont des gestes
 *   d'arrêt, faits même registre en panne. Leur ligne s'écrit après eux, au mieux
 *   (`host-access-audit-write-failed`, sans la requête), et la réponse la compte (`notRecorded`).
 */
function hostAccessEvent(input: {
  actorUserId: string;
  targetId?: string;
  change: string;
  bot?: string;
  folder?: string;
  folders?: string[];
}): AuditEventInput {
  const { actorUserId, targetId, ...payload } = input;
  return {
    eventType: "configuration.changed",
    targetType: "host_access",
    ...(targetId ? { targetId } : {}),
    actorUserId,
    payload,
  };
}

/** A stop gesture's row, au mieux: `notRecorded` when the trail missed it (#522). */
async function stopGesture(
  auditStore: AuditStore | undefined,
  event: AuditEventInput,
): Promise<{ notRecorded?: number }> {
  return (await auMieux(auditStore, "host-access-audit-write-failed", event))
    ? {}
    : { notRecorded: 1 };
}

export function createHostAccessRoutes(options: {
  broker: HostAccessBroker;
  desktopToken?: string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  canUseBot: BotAccessCheck;
  auditStore?: AuditStore;
  botName?: (
    botId: string,
    actor: AppVariables["actor"],
  ) => Promise<string | null>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const { broker, requireUser, canUseBot, auditStore } = options;

  const requireDesktop: MiddlewareHandler = async (context, next) => {
    const token = options.desktopToken;
    if (!token)
      return context.json(
        { error: "Desktop host access is not configured." },
        503,
      );
    if (!desktopAuthorized(context.req.raw, token)) {
      return context.json(
        { error: "Desktop host access authentication failed." },
        401,
      );
    }
    await next();
  };

  routes.get("/desktop/next", requireDesktop, (context) => {
    const next = broker.nextDesktopOperation();
    return context.json(
      next ?? { operations: [], leaseMs: HOST_ACCESS_DESKTOP_LEASE_MS },
    );
  });

  routes.post("/desktop/result", requireDesktop, async (context) => {
    const parsed = asHostAccessDesktopResult(
      await context.req.json().catch(() => null),
    );
    if (!parsed)
      return context.json(
        { error: "Send a valid desktop operation result." },
        400,
      );
    broker.resolveDesktopOperation(parsed);
    return context.json({ ok: true });
  });

  routes.get("/", requireUser, (context) =>
    context.json({
      ...broker.statusFor(context.var.actor.id),
      desktop: !!options.desktopToken,
    } satisfies HostAccessRouteStatus),
  );

  routes.post("/grants", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      botId?: unknown;
    } | null;
    // Whitespace-only is truthy and would pass to `canUseBot` (404) and the broker naming
    // nothing. Trimmed non-empty here, so malformed reads as malformed.
    const botId = typeof body?.botId === "string" ? body.botId.trim() : "";
    if (!botId) {
      return context.json({ error: "botId is required." }, 400);
    }
    const actor = context.var.actor;
    if (!(await canUseBot(actor, botId))) {
      return context.json({ error: "That Bot is not available to you." }, 404);
    }
    if (!options.desktopToken)
      return context.json({ error: NO_DESKTOP_HOST }, 409);
    if (!broker.statusFor(actor.id).connected)
      return context.json({ error: DESKTOP_HOST_OFFLINE }, 409);
    /*
     * Escouade (#909, revue de la PR 1671) : le nom du collègue IA se lit dans la base. Lu dans le
     * `try` plus bas, une panne de la base répondait son message, qui porte la requête et ses valeurs.
     */
    let botName: string;
    try {
      botName = (await options.botName?.(botId, actor)) ?? botId;
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "host-access-bot-name-failed",
          error: reasonWithoutStatement(error),
        }),
      );
      return context.json({ error: "The folder was not granted." }, 500);
    }
    let grant: Awaited<ReturnType<HostAccessBroker["requestFolderGrant"]>>;
    try {
      grant = await broker.requestFolderGrant({
        botId,
        botName,
        actorId: actor.id,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The folder was not granted.";
      return context.json(
        { error: message },
        error instanceof HostAccessRefusedError ? 409 : 500,
      );
    }
    if (auditStore) {
      const event = hostAccessEvent({
        actorUserId: actor.id,
        targetId: grant.id,
        change: "host_folder_granted",
        bot: botId,
        folder: grant.displayName,
      });
      try {
        await recordAuditEvent(auditStore, event);
      } catch (error) {
        /*
         * Escouade (#909) : un changement sans sa trace n'a pas lieu. Le dossier est retiré avant la
         * réponse. Avant, il restait donné, et la route répondait 500 avec le message de la base, qui
         * porte la requête et ses valeurs.
         */
        broker.revokeGrant(grant.id, actor.id);
        return (
          refusSansTrace(
            context,
            new TraceRefuseeError(event.eventType, error),
          ) ?? context.json({ error: "The folder was not granted." }, 500)
        );
      }
    }
    return context.json({ grant });
  });

  routes.delete("/grants/:id", requireUser, async (context) => {
    const actor = context.var.actor;
    // The catch below maps every error to 404, so a malformed id would read as "not found"
    // instead of malformed. Checked here, before the broker or audit row.
    const id = context.req.param("id");
    if (!id.trim()) {
      return context.json({ error: "A grant id is required." }, 400);
    }
    let grant: ReturnType<HostAccessBroker["revokeGrant"]>;
    try {
      grant = broker.revokeGrant(id, actor.id);
    } catch (error) {
      return context.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "The folder grant could not be revoked.",
        },
        404,
      );
    }
    // Escouade (#909) : un geste d'arrêt. Avant, un refus du registre répondait 404, avec le message de
    // la base, pour un dossier bel et bien retiré.
    return context.json({
      ok: true,
      ...(await stopGesture(
        auditStore,
        hostAccessEvent({
          actorUserId: actor.id,
          targetId: id,
          change: "host_folder_revoked",
          bot: grant.botId,
          folder: grant.displayName,
        }),
      )),
    });
  });

  routes.post("/stop", requireUser, async (context) => {
    const actor = context.var.actor;
    // The folders this ends, read before the broker marks them ended.
    const open = broker
      .statusFor(actor.id)
      .grants.filter((grant) => !grant.revoked);
    broker.stop(actor.id);
    const bots = new Set(open.map((grant) => grant.botId));
    // Escouade (#909) : un geste d'arrêt. Avant, un refus du registre répondait 500 pour un accès arrêté.
    return context.json({
      ok: true,
      ...(await stopGesture(
        auditStore,
        hostAccessEvent({
          actorUserId: actor.id,
          change: "host_access_stopped",
          ...(bots.size === 1 ? { bot: [...bots][0] } : {}),
          folders: open.map((grant) => grant.displayName),
        }),
      )),
    });
  });

  return routes;
}
