import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { forgetFirstMessages } from "@/components/channels/transcript-messages";
import { forgetPendingStarts } from "@/lib/channels/pending-start";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { clearSkin } from "@/skins/store";
import { authKeys } from "./queries";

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

async function signOut(leave: LeaveForProviderLogout, departureMs: number) {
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
  // #555, #1098 : dès la fermeture de session, même avant le départ vers ProConnect,
  // oublier la file hors ligne et ne plus retenir la page pour un brouillon.
  forgetOfflineOutbox();
  forgetPendingStarts();
  forgetFirstMessages();
  const providerLogout = providerLogoutUrl(
    await response.json().catch(() => null),
  );
  if (!providerLogout) return;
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
  return mutationOptions({
    mutationFn: () => signOut(leave, departureMs),
    onSuccess: () => {
      clearSkin();
      queryClient.removeQueries({ queryKey: authKeys.all });
    },
  });
}

/** Saves the person's display name, then refreshes who they are. */
export function updateProfileNameMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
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
