import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { clearSkin } from "@/skins/store";
import { authKeys } from "./queries";

/** Quitte l'application pour l'adresse de déconnexion du fournisseur d'identité. */
export type LeaveForProviderLogout = (url: string) => void;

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

async function signOut(leave: LeaveForProviderLogout) {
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
   */
  await new Promise<never>(() => {});
}

/**
 * Every way out of OpenBot signs out through here, the skins' own menus included.
 *
 * The skin is the account's, and this browser only caches it to paint before the preferences load.
 * Clearing it here means the next person on a shared machine starts from the default rather than
 * from the last person's skin.
 *
 * Escouade (#4) : quand le fournisseur d'identité ferme aussi sa session, le navigateur y part par
 * `location.replace` : la page de l'application, connectée, ne reste pas dans l'historique, et le
 * bouton Précédent n'y ramène pas.
 */
export function signOutMutationOptions(
  queryClient: QueryClient,
  leave: LeaveForProviderLogout = (url) => window.location.replace(url),
) {
  return mutationOptions({
    mutationFn: () => signOut(leave),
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
