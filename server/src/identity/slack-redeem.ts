import type { AuditStore } from "../audit";
import { inscription } from "../trace-obligatoire";
import { slackRealm } from "./providers";
import type { IdentityStore } from "./store";
import {
  IdentityConflictError,
  IdentityInputError,
  IdentityLinkError,
} from "./types";

/**
 * Redeems a link code a person sent from Slack, or (`discard`) cancels one they exposed in a shared
 * conversation, reporting whether a live Slack code was cancelled. Failures a person can cause (a bad or used code, or a
 * blank or rejected team id, all reported as "invalid") become a result; any other error propagates. Escouade (#549) : the audit event is written
 * in the link's own transaction, so a trail that refuses it undoes the link, leaves the code unspent, and propagates as
 * `TraceRefuseeError`. It names the link and provider, never the realm or Slack subject.
 */
export function slackCodeRedeemer(
  store: Pick<IdentityStore, "redeemChallenge" | "discardChallenge">,
  auditStore?: AuditStore,
): {
  redeem(
    code: string,
    sender: { teamId: string; userId: string },
  ): Promise<"linked" | "conflict" | "invalid">;
  discard(code: string): Promise<boolean>;
} {
  return {
    discard: (code) => store.discardChallenge(code, "slack"),
    async redeem(code, sender) {
      try {
        const realm = slackRealm({
          connectionId: "opentag",
          installationId: "opentag",
          workspaceId: sender.teamId,
        });
        // Escouade (#549) : la trace du lien s'écrit dans sa transaction ; un refus du registre le
        // défait et laisse le code inutilisé.
        await store.redeemChallenge(
          code,
          { provider: "slack", realm, subject: sender.userId },
          undefined,
          inscription<{ id: string; userId: string }>(auditStore, (linked) => ({
            eventType: "identity.linked",
            targetType: "identity_link",
            targetId: linked.id,
            actorUserId: linked.userId,
            payload: { actor: linked.userId, provider: "slack" },
          })),
        );
      } catch (error) {
        if (
          error instanceof IdentityLinkError ||
          error instanceof IdentityInputError
        )
          return "invalid";
        if (error instanceof IdentityConflictError) return "conflict";
        throw error;
      }
      return "linked";
    },
  };
}
