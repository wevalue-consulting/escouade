/**
 * An app's read that failed for a reason that passes, tried again before the Bot hears of it.
 *
 * A timeout, a rate limit (429) or the app's own server failing (5xx) says nothing about the request:
 * the same read a second later usually answers. Handed to the model as it was, the Bot either gave
 * up on the lookup or spent a step of its run asking again, and a Bot sending 20 lookups at once
 * meets exactly these: an app answering a burst with 429s for its tail.
 *
 * Escouade (#404) : ces trois cas ne sont que des exemples. La liste entière de ce qui passe pour
 * passager, d'après le code ci-dessous, et telle que le guide du RSSI la donne (« Relances, et le
 * bouton Stop ») :
 *  - les états HTTP 408 (délai de la requête), 425 (trop tôt), 429 et 5xx, lus dans `status`,
 *    `statusCode`, `code` ou `response.status` ({@link passingStatus}) ;
 *  - le délai d'un serveur MCP qui n'a pas répondu (`-32001`, `ErrorCode.RequestTimeout`) ;
 *  - une connexion coupée, refusée ou qui ne s'ouvre pas, par son code (`ETIMEDOUT`, `ECONNRESET`,
 *    `ECONNREFUSED`, `EAI_AGAIN`, `EPIPE`, ceux d'undici et de Bun : {@link NETWORK_CODES}), et un
 *    `fetch` qui n'atteint pas l'application (`TypeError` « fetch failed », « Unable to connect ») ;
 *  - une erreur que le connecteur marque lui-même passagère (`transient === true`) ;
 *  - une RÉPONSE en erreur de l'application qui dit un délai, une limite de requêtes ou une
 *    indisponibilité, en mots ou par l'un de ces états ({@link transientAnswer}).
 * Une erreur est lue avec ses causes (`cause`), sur cinq niveaux. Jamais une erreur de la base du
 * déploiement ({@link ourDatabase}), ni une réponse que le connecteur marque définitive.
 *
 * ONLY A READ IS TRIED AGAIN, AND THE CALLER DECIDES WHICH IT IS. A write that timed out may have
 * landed, and sending it again could send the email twice; whether it did is for the Bot to find out,
 * not for this deployment to guess. `withReadRetries` is only ever handed a call `classifyTool`
 * called a read.
 */

import { productName } from "@openbot/shared/product-name";

/**
 * Escouade (#1046) : ce qui suit la phrase d'un service qui ne répond pas, quand rien ne dit que
 * l'accès est perdu : le service de connexion du fournisseur (`TokenServiceUnavailableError`,
 * `plugin-store/model.ts`), et Docs ou Fichiers eux-mêmes sur une lecture (`lectureIndisponible`,
 * `lasuite-docs.ts`). La connexion n'a pas changé ; reconnecter ne servirait à rien.
 */
export const CONNECTION_UNCHANGED =
  "The connection itself is unchanged: ask again in a few minutes, or ask an admin if it keeps happening. Reconnecting would not help.";

/** How long to wait before each further try: twice, half a second and then a second and a half. */
export const READ_RETRY_DELAYS_MS = [500, 1500] as const;

/** The HTTP statuses that say "not now" rather than "not this": request timeout, too early, 429, 5xx. */
function passingStatus(status: unknown): boolean {
  return (
    typeof status === "number" &&
    (status === 408 ||
      status === 425 ||
      status === 429 ||
      (status >= 500 && status <= 599))
  );
}

/**
 * Escouade (#1974) : ce qu'un connecteur intégré ajoute à sa réponse en erreur quand une lecture
 * échoue par un état HTTP qui passe (408, 425, 5xx). Il rend sa propre phrase, où
 * {@link transientAnswer} ne lit aucun mot connu : sans cette marque, rien n'était relancé. D'après
 * l'état, jamais d'après la phrase. Pas un 429 : le connecteur dit combien attendre, et réessayer
 * aussitôt prolongerait la limitation.
 */
export function siStatutPassager(status: unknown): { transient?: true } {
  return status !== 429 && passingStatus(status) ? { transient: true } : {};
}

/**
 * Escouade (#1974) : de même pour un `fetch` qui n'aboutit pas (connexion coupée ou refusée). Pas un
 * délai dépassé : la personne a déjà attendu 15 à 30 secondes, et trois essais feraient plus d'une
 * minute. Ni un appel arrêté par la personne.
 */
export function siConnexionPerdue(
  error: unknown,
  arret?: AbortSignal,
): { transient?: true } {
  const nom = error instanceof Error ? error.name : "";
  return arret?.aborted || nom === "TimeoutError" || nom === "AbortError"
    ? {}
    : { transient: true };
}

/**
 * Escouade (#1974) : le refus d'un téléchargement coupé en route. Il est `definitive` parce que son
 * texte nomme le fichier ({@link transientAnswer}) ; si la coupure est une panne qui passe, il ne l'est
 * plus, et la lecture est relancée.
 */
export function telechargementCoupe<T extends { definitive?: boolean }>(
  refus: T,
  passager: { transient?: true },
): T {
  return passager.transient
    ? { ...refus, definitive: false, transient: true }
    : refus;
}

/** MCP's own "the server did not answer in time" (`ErrorCode.RequestTimeout`). */
const MCP_REQUEST_TIMEOUT = -32001;

/** A connection that dropped or never opened, by the code Node, Bun and undici give it. */
const NETWORK_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "ConnectionRefused",
  "ConnectionClosed",
]);

/**
 * How an app says "not now" in words: a rate limit, an overload, a timeout. Read only on an app's
 * own error ANSWER, never on a thrown error, whose message can be anything (this deployment's own
 * database saying "statement timeout" among them).
 */
const PASSING_WORDS =
  /\b(timed? ?out|timeout|Too Many Requests|rate[- ]limit(?:ed)?|Service Unavailable|Bad Gateway|Gateway Time-?out|temporarily unavailable)\b/i;

type ErrorLike = {
  name?: unknown;
  transient?: unknown;
  status?: unknown;
  statusCode?: unknown;
  code?: unknown;
  response?: { status?: unknown };
  message?: unknown;
  cause?: unknown;
};

/**
 * THIS DEPLOYMENT'S OWN DATABASE IS NEVER A VENDOR THAT MIGHT ANSWER NEXT TIME. A query it refused
 * is a fault of ours, said elsewhere without its statement (`withoutStatement`), and trying it again
 * here would only hide that behind three tries.
 */
function ourDatabase(value: ErrorLike): boolean {
  return (
    value.name === "DrizzleQueryError" ||
    value.name === "PostgresError" ||
    (typeof value.message === "string" &&
      value.message.startsWith("Failed query:"))
  );
}

/**
 * Whether a thrown failure is one that passes. Looks at the error and what it was caused by, since a
 * transport's error is often wrapped (Composio's SDK wraps a 500 in a "could not fetch" error).
 */
export function transientFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return false;
    const value = current as ErrorLike;
    if (ourDatabase(value)) return false;
    if (value.transient === true) return true;
    if (
      passingStatus(value.status) ||
      passingStatus(value.statusCode) ||
      passingStatus(value.code) ||
      passingStatus(value.response?.status)
    )
      return true;
    if (value.code === MCP_REQUEST_TIMEOUT) return true;
    if (typeof value.code === "string" && NETWORK_CODES.has(value.code))
      return true;
    // `fetch` itself, when the app could not be reached at all.
    if (
      value.name === "TypeError" &&
      typeof value.message === "string" &&
      /fetch failed|Unable to connect/i.test(value.message)
    )
      return true;
    current = value.cause;
  }
  return false;
}

/**
 * Whether an app's own error answer says "not now": an MCP server that answers a rate limit or an
 * upstream outage as an `isError` result rather than as an HTTP status. Read only on an error answer,
 * so a document that happens to mention a 503 is never taken for one.
 *
 * Escouade (#111) : une réponse marquée `definitive` n'est jamais une panne passagère, quoi que dise
 * son texte. Un refus de lecture de PDF nomme le fichier, et un fichier nommé « timeout.pdf » était
 * téléchargé et lu trois fois.
 *
 * Escouade (#1785) : à l'inverse, une réponse en erreur que le connecteur marque `transient` est une
 * panne passagère, sans que son texte doive porter un mot que cette fonction reconnaisse.
 */
export function transientAnswer(answer: {
  text: string;
  isError: boolean;
  definitive?: boolean;
  transient?: boolean;
}): boolean {
  if (answer.definitive === true) return false;
  if (answer.transient === true) return answer.isError;
  return (
    answer.isError &&
    (PASSING_WORDS.test(answer.text) ||
      /\b(?:HTTP|status|error)[ :]*(?:408|425|429|5\d\d)\b/i.test(answer.text))
  );
}

/**
 * The failure given back after every try, saying it was tried, so the Bot does not spend a step
 * trying it again at once. The error itself is kept, class and cause and all, because what reads it
 * next (the trail, the refusal and fault checks) decides by what it is.
 */
function saysItWasTried(error: unknown, tries: number): unknown {
  if (error instanceof Error) {
    try {
      error.message = `${error.message.trim().replace(/\.?$/, ".")} ${productName()} tried it ${tries} times over a few seconds and it failed each time.`;
    } catch {
      // A message that cannot be written is given back as it was.
    }
  }
  return error;
}

/**
 * Escouade (#350) : l'attente avant un nouvel essai, que l'arrêt de l'appel abrège. Rend `false`
 * quand l'appel est arrêté, avant ou pendant l'attente : il n'y a pas de nouvel essai.
 */
async function waitBeforeTryingAgain(
  attempt: number,
  sleep: (milliseconds: number) => Promise<unknown>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const delay = READ_RETRY_DELAYS_MS[attempt - 1] ?? 0;
  if (!signal) {
    await sleep(delay);
    return true;
  }
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    await Promise.race([sleep(delay), stopped]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return !signal.aborted;
}

/**
 * One read, tried again on a failure that passes: {@link READ_RETRY_DELAYS_MS} apart, then given back.
 *
 * A failure that does not pass (a refusal, a 404, a bad argument, a fault of ours) is given back at
 * once, as it was. An error ANSWER that passes is tried again too, and the last one given back as it
 * is, since the app's own words are the best account of it.
 *
 * Escouade (#350) : `signal` est celui de l'appel, que le bouton Stop fait tomber avec le tour. Il
 * est lu avant chaque NOUVEL essai, et il abrège l'attente qui le précède : une lecture arrêtée
 * n'est jamais relancée. Son dernier échec est rendu tel quel, réponse ou erreur, sans dire qu'elle
 * a été essayée trois fois, puisqu'elle ne l'a pas été. Le premier essai, lui, part comme avant :
 * ce qu'un connecteur fait d'un appel déjà arrêté se décide chez lui.
 */
export async function withReadRetries<
  T extends {
    text: string;
    isError: boolean;
    definitive?: boolean;
    transient?: boolean;
  },
>(
  read: () => Promise<T>,
  sleep: (milliseconds: number) => Promise<unknown> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  signal?: AbortSignal,
): Promise<T> {
  const tries = READ_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; ; attempt++) {
    let answer: T;
    try {
      answer = await read();
    } catch (error) {
      if (!transientFailure(error)) throw error;
      if (attempt >= tries) throw saysItWasTried(error, tries);
      if (!(await waitBeforeTryingAgain(attempt, sleep, signal))) throw error;
      continue;
    }
    if (!transientAnswer(answer) || attempt >= tries) return answer;
    if (!(await waitBeforeTryingAgain(attempt, sleep, signal))) return answer;
  }
}
