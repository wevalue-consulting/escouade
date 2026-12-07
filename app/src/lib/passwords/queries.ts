import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * A Bot's request to be signed in to a website, as the private form sees it.
 *
 * Never carries a credential: the form sends one and the server passes it to the Bot's computer.
 * `savedLogins` lists usernames only, and only while the workspace's password manager is on.
 */
export type SignInStatus =
  | "pending"
  | "filling"
  /** The site took the password and sent a verification code; the form asks for only that now. */
  | "code_required"
  | "taken_over"
  | "signed_in"
  | "failed"
  | "cancelled"
  | "expired";

export type SignInRequest = {
  id: string;
  botId: string;
  origin: string;
  reason: string | null;
  status: SignInStatus;
  method: "typed" | "saved" | "takeover" | "granted" | null;
  /** The last thing that happened, e.g. why a submitted login did not work. */
  outcome: string | null;
  /** The open chat's tool call that asked, so its card can find this request. */
  toolCallId: string | null;
  controlRequestId: string | null;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  passwordManager: boolean;
  savedLogins: { id: string; username: string }[];
  /**
   * Escouade (#225) : le nom du collègue IA, lu par le serveur. La raison écrite par le modèle est
   * présentée comme ses mots (« <nom> écrit : … »), jamais comme une consigne de l'écran.
   */
  botName?: string | null;
  /**
   * Escouade (#225) : la case de l'accord, quand le serveur l'accepterait. Le nom et l'origine
   * viennent du serveur, jamais du modèle (`grantLabel`).
   */
  grantOffer?: { botName: string; origin: string } | null;
};

/**
 * Escouade (#225, spec 13 §3) : le libellé de la case de l'accord, construit à partir du nom du
 * collègue IA et de l'origine exacte que le serveur a donnés.
 */
export function grantLabel(offer: { botName: string; origin: string }): string {
  return t(
    `Laisser ${offer.botName} se connecter à ${offer.origin} avec cet identifiant, sans me redemander`,
    `Let ${offer.botName} sign in to ${offer.origin} with this login without asking me again`,
  );
}

/** Escouade (#225) : la raison écrite par le modèle, présentée comme les mots du collègue IA. */
export function reasonInBotWords(
  reason: string,
  botName: string | null | undefined,
): string {
  return botName
    ? t(`${botName} écrit : « ${reason} »`, `${botName} writes: "${reason}"`)
    : t(`Le collègue IA écrit : « ${reason} »`, `The Bot writes: "${reason}"`);
}

export type SavedLogin = {
  id: string;
  origin: string;
  username: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
};

export const passwordKeys = {
  all: ["passwords"] as const,
  logins: () => ["passwords", "logins"] as const,
  signIn: (id: string) => ["passwords", "sign-in", id] as const,
  pending: () => ["passwords", "sign-in-requests"] as const,
};

export const FINAL_SIGN_IN: readonly SignInStatus[] = [
  "signed_in",
  "failed",
  "cancelled",
  "expired",
];

export function signInRequestQueryOptions(id: string) {
  return queryOptions({
    queryKey: passwordKeys.signIn(id),
    queryFn: async (): Promise<SignInRequest> =>
      (
        await client(`/api/sign-in-requests/${encodeURIComponent(id)}`, {
          fallback: t(
            "Impossible de charger cette demande de connexion",
            "Could not load this sign-in request",
          ),
        })
      ).json(),
  });
}

/** This person's open sign-in requests, newest first. */
export function pendingSignInRequestsQueryOptions() {
  return queryOptions({
    queryKey: passwordKeys.pending(),
    queryFn: async (): Promise<SignInRequest[]> =>
      (
        (await (
          await client("/api/sign-in-requests", {
            fallback: t(
              "Impossible de charger vos demandes de connexion",
              "Could not load your sign-in requests",
            ),
          })
        ).json()) as { requests: SignInRequest[] }
      ).requests,
  });
}

export function savedLoginsQueryOptions() {
  return queryOptions({
    queryKey: passwordKeys.logins(),
    queryFn: async (): Promise<{
      passwordManager: boolean;
      logins: SavedLogin[];
    }> =>
      (
        await client("/api/passwords", {
          fallback: t(
            "Impossible de charger vos mots de passe",
            "Could not load your passwords",
          ),
        })
      ).json(),
  });
}
