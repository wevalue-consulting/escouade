import { IconCircleCheck } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  type ActionKind,
  approvalInboxOptions,
  type ConversationGrant,
  revokeConversationGrantMutationOptions,
} from "@/lib/approvals";
import { useInSubject } from "@/lib/channels/sujet";
import { t } from "@/lib/i18n";
import { approvalPhrase } from "@/lib/i18n/tool-words";
import { queryClient } from "@/query-client";

/** A kind of action, as the start of a sentence about where it is allowed. */
const KIND_WORDS: Record<ActionKind, string> = {
  deleting: t("Supprimer", "Deleting"),
  sending: t("Envoyer à d'autres personnes", "Sending to other people"),
  sharing: t("Partager", "Sharing"),
  publishing: t("Publier", "Posting"),
  payments: t("Payer", "Paying"),
  credentials: t(
    "Changer des identifiants de connexion",
    "Changing sign-in details",
  ),
  security_settings: t(
    "Changer des paramètres de sécurité",
    "Changing security settings",
  ),
};

/**
 * What a conversation answer allows, as its line says it. An app's tool by its name, "Send message
 * on Slack". A step on a website covers that kind of step there, whichever button it presses, so it
 * says the kind: "Sending to other people on chat.example.com". A plain "Click on …" would read as
 * every click.
 */
function allowedWords(grant: ConversationGrant): string {
  if (grant.toolRef.startsWith("computer_") && grant.kind)
    return t(
      `${KIND_WORDS[grant.kind]} sur ${grant.scope}`,
      `${KIND_WORDS[grant.kind]} on ${grant.scope}`,
    );
  const phrase = approvalPhrase(grant);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/**
 * What the person allowed for this conversation, above its composer: one line per action, each with
 * Turn off. Read from the same inbox the approval cards are, so a card answered with "Allow for this
 * conversation" shows its line here as soon as the inbox is read again.
 *
 * Turned off, the next such action in this conversation asks again. Nothing at all when nothing is
 * allowed here.
 */
export function ConversationAllowances({ threadId }: { threadId: string }) {
  const inbox = useQuery(approvalInboxOptions());
  const revoke = useMutation(
    revokeConversationGrantMutationOptions(queryClient),
  );
  const grants = (inbox.data?.conversationGrants ?? []).filter(
    (grant) => grant.threadId === threadId,
  );
  // Escouade (#505) : dans un sujet, les mots de sa carte, « Pour ce sujet ».
  const subject = useInSubject();
  if (grants.length === 0) return null;
  return (
    <section
      aria-label={
        subject
          ? t("Autorisé dans ce sujet", "Allowed in this topic")
          : t(
              "Autorisé dans cette conversation",
              "Allowed in this conversation",
            )
      }
      className="flex flex-col gap-1 pb-2"
    >
      {grants.map((grant) => {
        const action = allowedWords(grant);
        return (
          <div
            className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-sm"
            key={grant.id}
          >
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <p className="min-w-0 flex-1 truncate text-muted-foreground">
              {subject
                ? t("Autorisé dans ce sujet : ", "")
                : t("Autorisé dans cette conversation : ", "")}
              <span className="font-medium text-foreground">{action}</span>
              {subject
                ? t("", " is allowed in this topic.")
                : t("", " is allowed in this conversation.")}
            </p>
            <Button
              aria-label={t(`Désactiver : ${action}`, `Turn off: ${action}`)}
              className="shrink-0"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(grant.id)}
              size="xs"
              variant="ghost"
            >
              {t("Désactiver", "Turn off")}
            </Button>
          </div>
        );
      })}
      {revoke.error ? (
        <p className="text-destructive text-sm" role="alert">
          {revoke.error.message}
        </p>
      ) : null}
    </section>
  );
}
