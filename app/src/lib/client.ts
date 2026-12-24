import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";
import { serverWords } from "@/lib/i18n/server-words";
import { isOnline } from "@/lib/online";
/**
 * The one place the browser talks to the API server.
 *
 * WHAT THIS REPLACES. Every read opened with the same four lines — fetch with `credentials`, check
 * `ok`, throw a sentence, unwrap the envelope — and every entity that wrote more than once grew its
 * own private copy of the same request helper: `agentRequest`, `componentRequest`, and two others,
 * identical apart from the fallback sentence. Four copies of one function is four places for the
 * `body.error` extraction to be forgotten, and it had been, in more than one of them.
 *
 * WHAT IT DOES NOT DO. It owns the transport and nothing about meaning. The envelope key and the
 * sentence a person reads are per-endpoint facts, so they stay at the call site — a client that
 * guessed the envelope would be a client that had to be argued with.
 */

export type ClientOptions = {
  /** Absent means GET. */
  method?: string;
  /** Serialised as JSON, which is also what sets the content type. */
  body?: unknown;
  /**
   * What a person reads when the server sent no message of its own.
   *
   * Name the entity in it — "Couldn't load your Bots." rather than "Request failed" — because this
   * is the sentence that reaches the screen when the server is the one that broke.
   */
  fallback?: string;
  /** For the calls a Bot makes on a person's behalf, which are abandoned when the turn is. */
  signal?: AbortSignal;
  /**
   * Escouade (#155) : des en-têtes de plus, pour les rares appels qui nomment quelque chose hors du
   * corps (le run en cours d'une action d'ordinateur, `lib/computers/call.ts`).
   */
  headers?: Record<string, string>;
  /** Escouade (#1910) : la requête finit même si la page s'en va (`fetch`, `keepalive`). */
  keepalive?: boolean;
};

// #1265. Chaque connexion garde le contrôle de la session qui l'a ouverte.
// Un refus tardif ne doit jamais provoquer le départ du compte suivant.
type CaptureCheck = () => (() => void) | undefined;
let capture: CaptureCheck | undefined;

export function watchRefusals(listener: CaptureCheck) {
  capture = listener;
  return () => {
    if (capture === listener) capture = undefined;
  };
}

export function sessionCheckOnRefusal() {
  return capture?.();
}

// Les seuls refus de la garde de session. Un droit d’administration manquant
// ou le refus du fournisseur d'une application ne concerne pas la session.
export async function isSessionRefusal(response: Response) {
  if (response.status !== 401 && response.status !== 403) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (!body || typeof body !== "object" || !("code" in body)) return false;
  return response.status === 401
    ? body.code === "auth.sign_in_required"
    : body.code === "auth.no_access";
}

/**
 * Escouade (#1612) : `fetch` lève quand le réseau coupe, avec le texte du navigateur, en anglais
 * (« Failed to fetch », « Load failed », « NetworkError when attempting to fetch resource. »), que
 * les écrans montraient tel quel. Il est remplacé ici par une phrase pour la personne, l'erreur
 * d'origine en `cause`. Un arrêt demandé (signal, délai) reste ce qu'il est : son appelant le lit.
 *
 * Une lecture coupée n'a rien changé : elle dit ce qui n'a pas été chargé (le `fallback`) et de
 * réessayer. Un envoi coupé a pu arriver au serveur avant la coupure : il ne dit pas qu'il a échoué,
 * pour que la personne vérifie avant de refaire la même action.
 */
function unreachable(error: unknown, options: ClientOptions): unknown {
  // Les trois navigateurs lèvent une `TypeError` pour une coupure ; tout le reste passe tel quel.
  if (options.signal?.aborted || !(error instanceof TypeError)) return error;
  const offline = !isOnline();
  const read = (options.method ?? "GET").toUpperCase() === "GET";
  const said = read
    ? [
        options.fallback,
        offline
          ? t(
              "Vous êtes hors ligne. Réessayez au retour du réseau.",
              "You're offline. Try again once you're back online.",
            )
          : t(
              "Le serveur n'a pas pu être joint. Vérifiez votre connexion, puis réessayez.",
              "The server couldn't be reached. Check your connection, then try again.",
            ),
      ]
        .filter(Boolean)
        .join(" ")
    : offline
      ? t(
          "Vous êtes hors ligne : la réponse du serveur n'est pas arrivée. Au retour du réseau, vérifiez si le changement a été pris en compte avant de recommencer.",
          "You're offline, so the server's answer didn't arrive. Once you're back online, check whether the change was made before trying again.",
        )
      : t(
          "La réponse du serveur n'est pas arrivée. Vérifiez votre connexion, puis si le changement a été pris en compte avant de recommencer.",
          "The server's answer didn't arrive. Check your connection, then whether the change was made before trying again.",
        );
  return new Error(said, { cause: error });
}

/** Every request in this app is authenticated, and every one of them is JSON or nothing. */
async function send(path: string, options: ClientOptions): Promise<Response> {
  const headers = {
    ...(options.body === undefined
      ? {}
      : { "content-type": "application/json" }),
    ...options.headers,
  };
  const check = sessionCheckOnRefusal();
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method,
      credentials: "include",
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    throw unreachable(error, options);
  }
  if (
    check &&
    !response.ok &&
    path.startsWith("/api/") &&
    path !== "/api/me" &&
    (await isSessionRefusal(response))
  )
    check();
  return response;
}

/**
 * A request whose failure is a value rather than a throw.
 *
 * For the endpoints where a refusal is the answer: the gateway declining a component call, or the
 * catalogue announcement that is allowed to come back empty. Those callers read the status
 * themselves, and turning a refusal into an exception would make the boundary working look like the
 * boundary breaking.
 */
export function tryClient(
  path: string,
  options: ClientOptions = {},
): Promise<Response> {
  return send(path, options);
}

/**
 * The error a failed response stands for, worded as `client` words it.
 *
 * The server's message is the useful one: it names the field or the permission that failed. The
 * fallback is only for the cases where it sent none, or sent something that is not JSON. Exported
 * for a `tryClient` caller for which one status is an answer and every other is a failure
 * (Escouade #181 : `/api/host-access` en 404 veut dire « pas de bureau »).
 */
export async function failureOf(
  response: Response,
  fallback?: string,
): Promise<Error> {
  const body: unknown = await response.json().catch(() => undefined);
  const message =
    typeof body === "object" && body !== null
      ? (body as { error?: string }).error
      : undefined;
  // Escouade (#187) : un code connu est dit dans la langue de l'interface, par le catalogue
  // (`lib/i18n/person-messages`). Sinon, une phrase du serveur connue est montrée en français
  // (`lib/i18n/server-words`).
  const failure = new Error(
    personMessage(body) ??
      serverWords(
        message ??
          fallback ??
          t("La requête a échoué.", "That request failed."),
      ),
  );
  // Escouade (#909) : le code du refus aussi, pour l'écran dont la suite en dépend (`failureCode`).
  const code =
    typeof body === "object" && body !== null
      ? (body as { code?: unknown }).code
      : undefined;
  return Object.assign(failure, {
    status: response.status,
    ...(typeof code === "string" ? { code } : {}),
  });
}

/** Escouade (#909) : le code que le serveur a donné à son refus (`shared/person-messages`), ou rien. */
export function failureCode(error: unknown): string | undefined {
  const code = error instanceof Error && "code" in error && error.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * A request that throws when the server says no, carrying the server's own message.
 *
 * With a `key`, the JSON body is parsed and that key unwrapped, so a caller receives the payload
 * rather than the envelope it arrived in. Without one, the `Response` is returned for a caller that
 * only needed to know it worked.
 */
export async function client<T>(
  path: string,
  key: string,
  options?: ClientOptions,
): Promise<T>;
export async function client(
  path: string,
  options?: ClientOptions,
): Promise<Response>;
export async function client<T>(
  path: string,
  keyOrOptions?: string | ClientOptions,
  maybeOptions?: ClientOptions,
): Promise<T | Response> {
  const key = typeof keyOrOptions === "string" ? keyOrOptions : undefined;
  const options =
    (typeof keyOrOptions === "string" ? maybeOptions : keyOrOptions) ?? {};

  const response = await send(path, options);

  if (!response.ok) throw await failureOf(response, options.fallback);

  if (key === undefined) return response;

  // A 204 or a non-JSON body used to throw a bare SyntaxError, and `null` or an array body threw
  // a TypeError on property access. Malformed success is a failed request with the fallback.
  const body = (await response.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(
      options.fallback ?? t("La requête a échoué.", "That request failed."),
    );
  }
  return (body as Record<string, T>)[key];
}
