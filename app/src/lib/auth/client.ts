import { ssoClient } from "@better-auth/sso/client";
import { createAuthClient } from "better-auth/react";
import { t } from "@/lib/i18n";
import { isOnline } from "@/lib/online";
import type { AuthProviderId } from "./queries";

export const authClient = createAuthClient({ plugins: [ssoClient()] });

/** What each provider is called on the button, since none of them are called by their id. */
const PROVIDER_NAMES: Record<AuthProviderId, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
  proconnect: "ProConnect",
};

export function providerName(provider: AuthProviderId): string {
  return PROVIDER_NAMES[provider];
}

/** What a sign-in attempt came back with, which is either nothing or a reason. */
type SocialResult = {
  error?: { message?: string; status?: number } | null;
};

/**
 * Escouade (#2027) : la phrase d'une connexion qui n'a pas pu commencer, choisie d'après le statut de
 * la réponse. Le message reçu (Better Auth, fournisseur, navigateur) est en anglais et parle au
 * développeur : il n'est jamais montré. Il va à la console du navigateur, pour l'administrateur qui
 * cherche pourquoi un fournisseur ne s'ouvre pas, et reste en `cause`.
 */
function startFailure(
  cause: unknown,
  status: number | undefined,
  otherwise: string,
): Error {
  console.error("sign-in could not start", cause);
  return new Error(
    status === 429
      ? t(
          "Trop de connexions ont été demandées en même temps. Attendez quelques secondes, puis réessayez.",
          "Too many sign-ins were started at once. Wait a few seconds, then try again.",
        )
      : otherwise,
    { cause },
  );
}

/**
 * Lancer la demande. `fetch` lève une `TypeError` quand le réseau coupe (#1612) : rien n'a commencé,
 * la personne peut réessayer sans rien vérifier d'abord.
 */
async function begin(
  run: () => Promise<SocialResult>,
  otherwise: string,
): Promise<SocialResult> {
  try {
    return await run();
  } catch (cause) {
    if (!(cause instanceof TypeError))
      throw startFailure(cause, undefined, otherwise);
    throw new Error(
      isOnline()
        ? t(
            "Le serveur n'a pas pu être joint. Vérifiez votre connexion, puis réessayez.",
            "The server couldn't be reached. Check your connection, then try again.",
          )
        : t(
            "Vous êtes hors ligne. Réessayez au retour du réseau.",
            "You're offline. Try again once you're back online.",
          ),
      { cause },
    );
  }
}

const tryAgain = () =>
  t(
    "Réessayez ; si cela recommence, adressez-vous à votre administrateur.",
    "Try again, and ask your admin if it happens again.",
  );

/**
 * Escouade (#510) : l'adresse où un refus renvoie, posée seulement quand l'appelant en a une
 * (`signPageUrlFor`, `lib/auth/resume.ts`). Absente, Better Auth prend l'adresse de la configuration.
 */
function refusalReturn(errorCallbackURL: string | undefined) {
  return errorCallbackURL === undefined ? {} : { errorCallbackURL };
}

/**
 * Start sign-in with one provider.
 *
 * One call for all three, including Okta. Okta is served by the generic OAuth plugin rather than as
 * a named provider, but the plugin registers under a provider id like any other, so the browser does
 * not need to know which kind it is asking for. Keeping that distinction on the server is the point:
 * a deployment can gain a provider without the app being rebuilt.
 *
 * `start` is injectable because Better Auth's client is a proxy, so a test cannot replace the method
 * on it. Named so it cannot shadow anything it defaults to.
 */
export async function signInWith(
  provider: AuthProviderId,
  start: (input: {
    provider: string;
    callbackURL: string;
    errorCallbackURL?: string;
  }) => Promise<SocialResult> = (input) =>
    authClient.signIn.social(input as never) as Promise<SocialResult>,
  // Where the browser returns to. Defaults to the origin, which is what every caller without
  // somewhere particular to resume has always got. Same origin as the app, so Better Auth's
  // trusted-origin check treats it as it treated the bare origin.
  callbackURL: string = window.location.origin,
  errorCallbackURL?: string,
) {
  // Naming the provider matters more with three buttons than it did with one: "Could not start
  // sign-in" leaves somebody looking at three of them with no idea which one refused.
  const otherwise = `${t(
    `Impossible de commencer la connexion avec ${providerName(provider)}.`,
    `Could not start ${providerName(provider)} sign-in.`,
  )} ${tryAgain()}`;
  const result = await begin(
    () => start({ provider, callbackURL, ...refusalReturn(errorCallbackURL) }),
    otherwise,
  );

  if (result.error)
    throw startFailure(result.error, result.error.status, otherwise);
}

/**
 * Start sign-in through whichever identity provider covers this address.
 *
 * The email is not a credential here and no password is asked for: only the part after the @ is
 * used, to decide which registered provider to hand somebody to. A company with two IdPs mid-merger
 * has two domains, and this is how somebody reaches theirs without being asked which one they are.
 *
 * Injectable for the same reason as `signInWith`: the Better Auth client is a proxy.
 */
export async function signInWithEmailDomain(
  email: string,
  start: (input: {
    email: string;
    callbackURL: string;
    errorCallbackURL?: string;
  }) => Promise<SocialResult> = (input) =>
    (
      authClient as unknown as {
        signIn: { sso: (i: unknown) => Promise<SocialResult> };
      }
    ).signIn.sso(input),
  callbackURL: string = window.location.origin,
  errorCallbackURL?: string,
) {
  const otherwise = `${t(
    "Impossible de commencer la connexion avec votre compte professionnel.",
    "Could not start sign-in with your company account.",
  )} ${tryAgain()}`;
  const result = await begin(
    () => start({ email, callbackURL, ...refusalReturn(errorCallbackURL) }),
    otherwise,
  );

  if (result.error)
    throw startFailure(
      result.error,
      result.error.status,
      // Better Auth répond 404 quand aucun fournisseur enregistré ne couvre le domaine de l'adresse.
      result.error.status === 404
        ? t(
            "Cette adresse n'est reliée à aucune organisation connue ici. Vérifiez-la, ou adressez-vous à votre administrateur.",
            "No identity provider is registered for that address. Check it, or ask your admin.",
          )
        : otherwise,
    );
}
