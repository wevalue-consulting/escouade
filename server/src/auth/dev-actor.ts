import type { MiddlewareHandler } from "hono";
import type { SingleUserAccess } from "../config";
import type { Database } from "../db/client";
import { callerOf, singleUserRefusalBody } from "../request-trust";
import { users } from "../db/schema";
import type { AppVariables, AuthenticatedActor } from "./guards";

/**
 * A signed-in person, without signing in.
 *
 * A deployment with no identity provider is one administrator and no sign-in, so `bun run dev`
 * reaches the product without registering an OAuth client first. Nobody should have to set up Entra
 * to look at a Bot. `.env.example` ships that line switched on, so a clone still runs with no
 * configuration at all.
 *
 * The lock is the flag and nothing else. It used to be `NODE_ENV`, which is exactly backwards:
 * `NODE_ENV` is unset by default, so the one case it had to catch was the one it let through. A
 * container run on a VM with a hand-written env file and no provider served every visitor on the
 * internet as an administrator, and said nothing, because it looked like it was working. Now the
 * deployment refuses to start unless somebody wrote down that they meant it.
 *
 * The actor is an administrator so admin surfaces can be reached too, and its id is fixed so
 * Intelligence threads and memory stay attached to the same person across restarts.
 */

export const DEV_ACTOR: AuthenticatedActor = {
  id: "dev-local-user",
  email: "dev@openbot.local",
  role: "admin",
};

type UserWriter = Pick<Database, "insert">;

export async function initializeDevActorUser(
  database: UserWriter,
  enabled: boolean,
): Promise<boolean> {
  if (!enabled) return false;

  const name = DEV_ACTOR.name ?? DEV_ACTOR.email;
  await database
    .insert(users)
    .values({
      id: DEV_ACTOR.id,
      email: DEV_ACTOR.email,
      name,
      emailVerified: false,
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        email: DEV_ACTOR.email,
        updatedAt: new Date(),
      },
    });

  return true;
}

/**
 * Whether this deployment admits everybody as one administrator.
 *
 * Only ever true when no identity provider is configured: a provider always wins, so a deployment
 * cannot half sign people in.
 *
 * @param hasProvider whether any identity provider is configured
 */
export function singleUserEnabled(
  environment: Record<string, string | undefined>,
  hasProvider: boolean,
): boolean {
  if (hasProvider) return false;

  // Said explicitly, which is the only way to run with no sign-in at all. Not a default, and not
  // inferred from anything: every signal that could stand in for "this is only my laptop" is absent
  // by default on a server too, which is what made the previous NODE_ENV check useless.
  const asked =
    environment.OPENBOT_SINGLE_USER?.trim() === "true" ||
    // The name this had before. Still honoured so an existing .env keeps working.
    environment.OPENBOT_DEV_NO_AUTH?.trim() === "true";
  if (asked) return true;

  throw new Error(
    "Aucun fournisseur d'identité n'est configuré, et OPENBOT_SINGLE_USER ne vaut pas true : le serveur ne démarre pas, pour ne pas faire de chaque visiteur un administrateur. Pour ouvrir l'instance à des agents, remplissez dans .env PROCONNECT_* (ou GOOGLE_OAUTH_*, MICROSOFT_OAUTH_*, OKTA_OAUTH_*), BETTER_AUTH_SECRET, BETTER_AUTH_URL et INITIAL_ADMIN_EMAILS. Pour un essai seul sur cette machine, sans connexion, écrivez OPENBOT_SINGLE_USER=true. Puis redémarrez.",
  );
}

/**
 * A guard that admits as {@link DEV_ACTOR} every request this machine's own person could have made: from
 * this machine where the server runs on it, addressed to one of its own names (`singleUserRefusal`).
 * Only ever mounted when singleUserEnabled().
 *
 * `access` is the deployment's (`config.singleUserAccess`). Absent, the strictest: this machine only.
 */
export function createDevRequireUser(
  access?: SingleUserAccess,
): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (context, next) => {
    const refused = singleUserRefusalBody(
      context.req.raw,
      callerOf(context),
      access,
    );
    if (refused) return context.json(refused, 403);
    context.set("actor", DEV_ACTOR);
    await next();
  };
}
