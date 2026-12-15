import { personError } from "@openbot/shared/person-messages";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import { auMieux } from "../trace-obligatoire";
import {
  githubAuthorizationUrl,
  githubRedirectUri,
  sealGithubState,
} from "./github-oauth";
import { PROVIDERS } from "./providers";
import type { IdentityStore } from "./store";

export type IdentityRouteOptions = {
  slackLinking?: boolean;
  github?: { clientId: string; publicUrl: string; encryptionKey: string };
};

/**
 * A person's own linked accounts.
 *
 * Every route is the asker's own: there is no administrator view of somebody else's links and no
 * way to link an account on another person's behalf. What leaves here is what the settings page
 * draws; realm, subject and credential stay on the server.
 */
export function identityRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  store?: Pick<IdentityStore, "identitiesFor" | "unlink" | "issueChallenge">,
  auditStore?: AuditStore,
  options: IdentityRouteOptions = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.header("cache-control", "no-store");
    await next();
  });
  app.use("*", requireUser);
  if (!store) {
    /*
     * The code is what tells the settings page "this deployment has no identity store" apart from a
     * proxy or platform 503, which must surface as an error rather than hide the section. Escouade
     * (#196) : the codes of this file are in the catalogue (`shared/person-messages.ts`), under the
     * names they already had, which the page reads.
     */
    app.all("*", (context) =>
      context.json(personError("identity_unavailable"), 503),
    );
    return app;
  }
  const live = store;

  app.get("/providers", (context) =>
    context.json({
      providers: {
        slack: Boolean(options.slackLinking),
        github: Boolean(options.github),
      },
    }),
  );

  app.post("/challenges", async (context) => {
    if (!options.slackLinking)
      return context.json(personError("identity_provider_unavailable"), 404);
    const parsed = z
      .strictObject({ provider: z.literal("slack") })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success)
      return context.json(personError("identity_invalid_request"), 400);
    const { code, expiresAt } = await live.issueChallenge(
      context.var.actor.id,
      "slack",
    );
    return context.json({
      challenge: {
        code,
        expiresAt: expiresAt.toISOString(),
        instruction: PROVIDERS.slack.instruction?.(code) ?? "",
      },
    });
  });

  app.post("/github/connect", async (context) => {
    const github = options.github;
    if (!github)
      return context.json(personError("identity_provider_unavailable"), 404);
    const authorizationUrl = githubAuthorizationUrl({
      clientId: github.clientId,
      redirectUri: githubRedirectUri(github.publicUrl),
      state: await sealGithubState(context.var.actor.id, github.encryptionKey),
    });
    return context.json({ connect: { authorizationUrl } });
  });

  app.get("/links", async (context) => {
    const links = await live.identitiesFor(context.var.actor.id);
    return context.json({
      links: links.map((link) => ({
        id: link.id,
        provider: link.provider,
        title: PROVIDERS[link.provider].title,
        handle: link.handle,
        status: link.status,
        createdAt: link.createdAt.toISOString(),
      })),
    });
  });

  app.delete("/links/:id", async (context) => {
    const actorId = context.var.actor.id;
    const id = context.req.param("id");
    const removed = await live.unlink(actorId, id);
    /*
     * The code is what tells the settings page "this link is already gone" apart from a proxy,
     * missing-route or SPA-fallback 404, which must surface as a failed disconnect.
     */
    if (!removed)
      return context.json(personError("identity_link_not_found"), 404);
    /*
     * Escouade (#909) : délier un compte est un geste d'arrêt (#549, « déconnecter un accès ») : le
     * lien est retiré, et son jeton révoqué, même registre en panne. Sa ligne s'écrit après lui, au
     * mieux ; une ligne manquée part au journal du serveur (`identity-audit-write-failed`), sans la
     * requête. Avant, un registre en panne faisait échouer la requête, le lien déjà retiré.
     *
     * Names the link and its provider only. The subject, realm and credential id stay out of the
     * trail, as they stay out of every response here.
     */
    await auMieux(auditStore, "identity-audit-write-failed", {
      eventType: "identity.unlinked",
      targetType: "identity_link",
      targetId: id,
      actorUserId: actorId,
      payload: { actor: actorId, provider: removed.provider },
    });
    return context.body(null, 204);
  });

  return app;
}
