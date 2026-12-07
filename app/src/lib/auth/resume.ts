/**
 * Where somebody goes once they are signed in, when they were sent to sign-in carrying a handle.
 *
 * This is the return half of the decision `signInUrlFor` makes on the way out (server/src/plugins/
 * routes.ts): the verifier sends a browser with no session here carrying its `flow_id`, and this is
 * what lets signing back in as the same person pick that flow up where it was left.
 *
 * THE HANDLE IS A VALUE, NEVER A DESTINATION. `flow_id` arrives in a URL and is therefore somebody
 * else's input. It is encoded into a path this code builds, on an origin this code was given. It is
 * never used as a redirect target, never concatenated into one, and there is no `next=`: a return
 * address somebody else gets a say in is an open redirect, and a handle that can only ever be a
 * query value on this deployment's own verifier cannot be pointed anywhere else.
 */

/** The route that resumes a flow. This deployment's own, on its own origin. */
const VERIFIER_PATH = "/api/plugins/arcade/verify";

/**
 * Longer than any handle the server issues, short enough that a crafted link cannot make the
 * callback URL arbitrarily large. Over the cap the value is not truncated: a truncated handle is a
 * different handle, so it is treated as no handle at all.
 */
const MAX_FLOW_ID_LENGTH = 256;

function usable(flowId: string | undefined): flowId is string {
  return (
    typeof flowId === "string" &&
    flowId.length > 0 &&
    flowId.length <= MAX_FLOW_ID_LENGTH
  );
}

/** The verifier's path with the handle as a query value, or null when there is no usable handle. */
export function verifierPathFor(flowId: string | undefined): string | null {
  return usable(flowId)
    ? `${VERIFIER_PATH}?flow_id=${encodeURIComponent(flowId)}`
    : null;
}

/**
 * Where sign-in should send the browser back to: the verifier carrying the handle, or the origin
 * itself when there is none. Pure, so the resume is pinned without a DOM, a router or Better Auth.
 */
export function resumeUrlFor(
  origin: string,
  flowId: string | undefined,
): string {
  const path = verifierPathFor(flowId);
  return path === null ? origin : `${origin}${path}`;
}

/**
 * Escouade (#510) : où un refus renvoie la personne quand elle se connectait avec un handle : la page
 * de connexion de cette origine, qui garde le handle (`/sign?flow_id=…`), ou rien sans handle
 * utilisable.
 *
 * Passé à Better Auth comme `errorCallbackURL`. Un refus au retour du fournisseur y ajoute son code
 * (`&error=<code>`) au lieu d'aller à l'adresse fixe de la configuration (`onAPIError.errorURL`,
 * `server/src/auth/index.ts`), qui ne porte pas le handle : la personne refusée qui se reconnecte
 * reprend alors l'autorisation en cours. Même règle que plus haut : le handle n'est qu'une valeur,
 * encodée dans un chemin fixe de cette origine, et Better Auth contrôle encore l'adresse contre les
 * origines de confiance. Sans handle, rien n'est envoyé : l'adresse de la configuration suffit.
 */
export function signPageUrlFor(
  origin: string,
  flowId: string | undefined,
): string | undefined {
  return usable(flowId)
    ? `${origin}/sign?flow_id=${encodeURIComponent(flowId)}`
    : undefined;
}

/** Les paramètres d'un refus, que la page de connexion lit une fois et retire de l'adresse. */
const REFUSAL_PARAMETERS = new Set(["error", "error_description"]);

/**
 * Escouade (#510) : la partie `?…` d'une adresse sans les paramètres d'un refus, les autres gardés
 * tels qu'ils étaient écrits.
 *
 * Chaque clé est lue par `URLSearchParams`, qui la décode comme le routeur (`+`, `%xx`). Les paires
 * gardées ne sont pas réécrites : `URLSearchParams.toString()` réécrirait `%20` en `+`, et une
 * adresse gardée en favori ou partagée changerait sous la personne. Rend `""` quand il ne reste rien.
 */
export function searchWithoutRefusal(search: string): string {
  const pairs = search.replace(/^\?/, "").split("&");
  const kept = pairs.filter((pair) => {
    if (pair === "") return false;
    const [key] = [...new URLSearchParams(pair).keys()];
    return key === undefined || !REFUSAL_PARAMETERS.has(key);
  });
  return kept.length > 0 ? `?${kept.join("&")}` : "";
}
