import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  issueCallbackTokenMutationOptions,
  revokeCallbackTokenMutationOptions,
} from "@/lib/agents/mutations";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * The credential this coworker presents when it calls a tool back.
 *
 * Only for a coworker that runs somewhere else. The Bot in the box has no endpoint and nothing to
 * authenticate as, and offering it a token would imply otherwise.
 *
 * Shown once, and said plainly. This deployment keeps a hash, so there is no screen that can show the
 * token again: an operator who loses it rotates, and rotating retires the old one, which is also how a
 * leak is handled.
 *
 * A coworker with no token can still hold a conversation. What it cannot do is reach anything outside
 * one, which is the right default for a URL somebody pasted.
 *
 * A Bot OpenBot runs itself, the harness picked in setup, is handed OpenBot's key on every run and
 * uses its tools with none of its own. The panel says so and offers nothing to generate: it used to
 * tell the personal starter it "can't use tools" while it searched the web and used the browser.
 */
export const KEY_FROM_OPENBOT = t(
  `${PRODUCT} fait fonctionner ce collègue IA : il peut utiliser ses outils sans clé.`,
  `${PRODUCT} runs this Bot, so it can use its tools without a key.`,
);

export function CallbackTokenPanel({
  agentId,
  hasToken,
  fromOpenBot = false,
}: {
  agentId: string;
  hasToken: boolean;
  fromOpenBot?: boolean;
}) {
  const queryClient = useQueryClient();
  const issue = useMutation(issueCallbackTokenMutationOptions(queryClient));
  const revoke = useMutation(revokeCallbackTokenMutationOptions(queryClient));

  /** Held in state, not in a query cache: it must not survive a refetch or a navigation. */
  const [token, setToken] = useState<string | null>(null);
  const error = issue.error ?? revoke.error;

  const heading = (
    <h2 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
      {t("Clé pour les outils", "Key for tools")}
    </h2>
  );

  if (fromOpenBot) {
    return (
      <section className="mt-6 grid gap-2">
        {heading}
        <p className="text-muted-foreground text-sm">{KEY_FROM_OPENBOT}</p>
      </section>
    );
  }

  return (
    <section className="mt-6 grid gap-2">
      {heading}

      <p className="text-muted-foreground text-sm">
        {hasToken
          ? t(
              "Ce collègue IA a une clé : il peut utiliser ses outils. Si vous créez une nouvelle clé, l'ancienne cesse aussitôt de fonctionner.",
              "This Bot has a key, so it can use its tools. If you make a new key, the old one stops working right away.",
            )
          : t(
              "Ce collègue IA n'a pas encore de clé. Il peut discuter mais pas utiliser d'outils. Générez une clé et ajoutez-la à la configuration de votre agent externe.",
              "This Bot has no key yet. It can talk but can't use tools. Generate a key and add it to your agent's configuration.",
            )}
      </p>

      {token ? (
        <div className="grid gap-2 rounded-lg border border-border bg-card p-3">
          <p className="font-medium text-sm">
            {t(
              "Copiez cette clé maintenant. Vous ne la reverrez plus.",
              "Copy this key now. You won't see it again.",
            )}
          </p>
          {/*
           * Selectable and wrapped rather than a copy button alone: somebody pasting this into a
           * deployment config on another machine may not have a clipboard between the two.
           */}
          <code className="block break-all rounded bg-foreground/5 p-2 font-mono text-xs">
            {token}
          </code>
          <p className="text-muted-foreground text-xs">
            {t(
              "Si vous la perdez, créez-en une nouvelle.",
              "If you lose it, make a new one.",
            )}
          </p>
          <Button onClick={() => setToken(null)} size="sm" variant="outline">
            {t("Terminé", "Done")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={issue.isPending}
            onClick={async () => setToken(await issue.mutateAsync(agentId))}
            size="sm"
            variant="outline"
          >
            {issue.isPending
              ? t("Génération…", "Generating…")
              : hasToken
                ? t("Créer une nouvelle clé", "Make a new key")
                : t("Générer une clé", "Generate key")}
          </Button>
          {hasToken ? (
            <Button
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(agentId)}
              size="sm"
              variant="outline"
            >
              {revoke.isPending
                ? t("Révocation…", "Revoking…")
                : t("Révoquer la clé", "Revoke key")}
            </Button>
          ) : null}
        </div>
      )}

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
    </section>
  );
}
