import {
  SSO_PROVIDERS_LIMIT,
  SSO_PROVIDERS_LIMIT_MESSAGE,
} from "@openbot/shared/sso-providers-limit";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client, tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";
import { serverWords } from "@/lib/i18n/server-words";
import { identityProviderKeys } from "./queries";

const FALLBACK = t(
  "Impossible de modifier ce fournisseur d'identité",
  "Could not change that identity provider",
);

function invalidateProviders(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: identityProviderKeys.all });
}

/**
 * What an administrator has to supply to register an identity provider.
 *
 * SAML wants the metadata XML their identity team gives them, which carries the entry point and the
 * signing certificate. OIDC wants an issuer and a client, because there is no equivalent document to
 * paste. Both want the domain, since that is what routes somebody to this provider rather than
 * another.
 */
export type IdentityProviderInput =
  | {
      protocol: "saml";
      providerId: string;
      domain: string;
      issuer: string;
      entryPoint: string;
      metadata: string;
    }
  | {
      protocol: "oidc";
      providerId: string;
      domain: string;
      issuer: string;
      clientId: string;
      clientSecret: string;
    };

/** The body Better Auth's own route expects, which is not the shape the form collects. */
function registerBody(input: IdentityProviderInput) {
  const common = {
    providerId: input.providerId,
    issuer: input.issuer,
    domain: input.domain,
  };

  if (input.protocol === "saml") {
    return {
      ...common,
      samlConfig: {
        entryPoint: input.entryPoint,
        idpMetadata: { metadata: input.metadata },
      },
    };
  }

  return {
    ...common,
    oidcConfig: {
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      // Let the provider describe itself rather than asking somebody to type six endpoints.
      discoveryEndpoint: `${input.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
    },
  };
}

/**
 * Escouade (#469) : la phrase d'un enregistrement refusé.
 *
 * Better Auth répond `{ message }`, et `client` ne lit que `{ error }` : sans ceci, l'administrateur
 * qui atteint la limite du plugin ne lisait que « Impossible de modifier ce fournisseur d'identité ».
 * Ce refus-là est reconnu à son texte (`shared/sso-providers-limit.ts`, qu'un test du serveur mesure)
 * et dit en français ; les autres gardent le chemin de `client` : `{ error }` s'il y en a un (la garde
 * des administrateurs), la phrase de repli sinon.
 */
async function registerRefusal(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    message?: unknown;
  } | null;
  if (body?.message === SSO_PROVIDERS_LIMIT_MESSAGE) {
    return t(
      `Vous avez déjà enregistré ${SSO_PROVIDERS_LIMIT} fournisseurs d'identité, le plus qu'un même administrateur puisse enregistrer. Retirez-en un que vous avez enregistré, ou demandez à un autre administrateur d'ajouter celui-ci.`,
      `You've already registered ${SSO_PROVIDERS_LIMIT} identity providers, the most one admin can register. Remove one you registered, or ask another admin to add this one.`,
    );
  }
  // Escouade (#196) : la garde porte un code, lu comme `client` le lit, avant la table des phrases.
  return (
    personMessage(body) ??
    serverWords(typeof body?.error === "string" ? body.error : FALLBACK)
  );
}

export function registerIdentityProviderMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (input: IdentityProviderInput): Promise<void> => {
      const response = await tryClient("/api/auth/sso/register", {
        method: "POST",
        body: registerBody(input),
      });
      if (!response.ok) throw new Error(await registerRefusal(response));
    },
    onSuccess: () => invalidateProviders(queryClient),
  });
}

/**
 * Remove one.
 *
 * Our own route, not Better Auth's `delete-provider`, which refuses unless the person asking is the
 * one who registered it. That left a provider nobody could remove the moment the administrator who
 * set it up had left, which is exactly when somebody needs to.
 *
 * Escouade (#469) : rend le nombre de comptes de personnes qui restent liés à l'identifiant
 * (`linkedAccountsKept`, #459), pour que l'écran le dise. Lu sans exiger la forme de la réponse : le
 * fournisseur est déjà retiré quand elle arrive, et une réponse sans ce nombre n'est pas un échec.
 */
export function deleteIdentityProviderMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (providerId: string): Promise<number | undefined> => {
      const response = await client(
        `/api/admin/identity-providers/${encodeURIComponent(providerId)}`,
        { method: "DELETE", fallback: FALLBACK },
      );
      const body = (await response.json().catch(() => null)) as {
        linkedAccountsKept?: unknown;
      } | null;
      const kept = body?.linkedAccountsKept;
      return typeof kept === "number" && Number.isInteger(kept) && kept >= 0
        ? kept
        : undefined;
    },
    onSuccess: () => invalidateProviders(queryClient),
  });
}
