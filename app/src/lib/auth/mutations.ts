import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { clearSkin } from "@/skins/store";
import { type AuthenticatedUser, authKeys } from "./queries";
import { signedOutBy } from "./return-page";
import { sessionMutationOptions } from "./session-mutation";
import { signOutOnce } from "./session-watch";

/** Quitte l'application pour l'adresse de déconnexion du fournisseur d'identité. */
export type LeaveForProviderLogout = (url: string) => void;

/**
 * Escouade (#324) : combien de temps la déconnexion attend que la page parte chez le fournisseur
 * d'identité, en millisecondes, avant de se terminer sans lui.
 */
export const PROVIDER_LOGOUT_DEPARTURE_MS = 10_000;

/**
 * Escouade (#4) : l'adresse de déconnexion du fournisseur d'identité, quand le serveur en rend une.
 *
 * Une personne connectée par ProConnect doit aussi fermer sa session ProConnect : Better Auth répond
 * alors `url`, l'adresse de `end_session_endpoint` avec `id_token_hint`, `post_logout_redirect_uri`
 * et `state`. Seule une adresse `https:` est suivie, comme l'est toujours celle de ProConnect.
 * Cette adresse porte l'id_token : elle n'est ni affichée ni journalisée, seulement ouverte.
 */
export function providerLogoutUrl(answer: unknown): string | undefined {
  const url =
    answer && typeof answer === "object"
      ? (answer as { url?: unknown }).url
      : undefined;
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

async function signOut(
  queryClient: QueryClient,
  leave: LeaveForProviderLogout,
  departureMs: number,
  session: number,
) {
  return signOutOnce(queryClient, session, async (attempt) => {
    const response = await client("/api/auth/sign-out", {
      method: "POST",
      // L'adresse de déconnexion du fournisseur vient dans la réponse, sans en-tête `Location`.
      body: { disableRedirect: true },
      // What a refused sign-out means whoever answers it (Better Auth puts its sentence where `client` does not read).
      fallback: t(
        "La déconnexion n'a pas abouti. Réessayez.",
        "Signing out did not finish. Try again.",
      ),
    });
    attempt.accept();
    // Escouade (#2029) : une déconnexion voulue ne ramène personne à la page quittée.
    signedOutBy(
      queryClient.getQueryData<AuthenticatedUser | null>(authKeys.currentUser())
        ?.id,
    );
    const providerLogout = providerLogoutUrl(
      await response.json().catch(() => null),
    );
    attempt.check();
    if (providerLogout) {
      clearSkin();
      leave(providerLogout);
      /*
       * La page s'en va vers ProConnect, qui ramène sur la page de connexion. La déconnexion reste en
       * cours jusque-là, pour qu'aucun appelant ne navigue dans l'application entre-temps : une
       * navigation de l'application pourrait couper le départ.
       *
       * Escouade (#324) : jusque-là, mais pas au-delà de `departureMs`. Si la page est encore là (le
       * navigateur, une extension ou une politique a bloqué le départ), la déconnexion se termine comme
       * sans fournisseur : la session d'ici est déjà fermée, l'appelant va à la page de connexion, et le
       * bouton n'attend plus un départ qui ne viendra pas. La session chez le fournisseur reste alors
       * ouverte.
       */
      await new Promise<void>((resolve) => setTimeout(resolve, departureMs));
      attempt.check();
    }
    clearSkin();
    queryClient.removeQueries({ queryKey: authKeys.all });
  });
}

/**
 * Every way out of OpenBot signs out through here, the skins' own menus included.
 *
 * The skin is the account's, and this browser only caches it to paint before the preferences load.
 * Clearing it here means the next person on a shared machine starts from the default rather than
 * from the last person's skin.
 *
 * Escouade (#4) : quand le fournisseur d'identité ferme aussi sa session, le navigateur y part par
 * `location.replace`. Il ne remplace dans l'historique que l'entrée de la page quittée (#324) : les
 * pages de l'application visitées avant elle y restent, et Précédent peut y ramener. Leur session
 * n'existe plus : le serveur refuse ce qu'elles demandent.
 */
export function signOutMutationOptions(
  queryClient: QueryClient,
  leave: LeaveForProviderLogout = (url) => window.location.replace(url),
  departureMs = PROVIDER_LOGOUT_DEPARTURE_MS,
) {
  // TanStack fige le contexte au clic, même si les options changent pendant
  // la pause. Changer de clé ici détacherait le bouton dès la déconnexion
  // locale, avant la fin du départ vers ProConnect.
  const session = outboxSession();
  return mutationOptions<void>({
    meta: { session },
    mutationFn: (_, context) =>
      signOut(
        queryClient,
        leave,
        departureMs,
        typeof context?.meta?.session === "number"
          ? context.meta.session
          : session,
      ),
  });
}

/** Saves the person's display name, then refreshes who they are. */
export function updateProfileNameMutationOptions(queryClient: QueryClient) {
  return sessionMutationOptions({
    mutationFn: (name: string) =>
      client("/api/me/profile", "profile", {
        method: "PATCH",
        body: { name },
        fallback: t(
          "Votre nom n'a pas pu être enregistré",
          "Your name could not be saved",
        ),
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: authKeys.currentUser(),
        refetchType: "all",
      }),
  });
}
