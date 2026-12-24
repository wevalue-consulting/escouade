import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { cutAtCodeUnits } from "../channels/text";
import { transientFailure } from "./transient";

/**
 * The only place in this deployment that speaks MCP to somebody else's server.
 *
 * One door. Every call out is a credential leaving the building and a result coming back
 * that a model will read, so both directions want a single place to be careful in. A second client
 * somewhere else would be a second place to forget the timeout, the credential handling or the size
 * cap, and nothing about the second one would look wrong in review.
 *
 * No connection is kept. A client is built, used and closed for every listing and every call.
 * Streamable HTTP makes that cheap, and a pooled session would mean one Bot's request could arrive
 * on a session another Bot's credential opened, which is a whole class of bug we simply decline to
 * have.
 */

/** How long a server gets before we give up on it, for a listing and for a call. */
const LIST_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
/**
 * Escouade (#74, #313) : toute la lecture du compte au retour d'un consentement, poignée de main
 * comprise. La personne attend sur la redirection : un serveur muet la retient moins longtemps qu'un
 * appel d'outil ordinaire. Jusqu'à #313, ce délai ne bornait que l'appel de l'outil, et la poignée de
 * main (`initialize`, puis `notifications/initialized`) gardait celui du client MCP (60 s, et aucun
 * pour la notification) : la personne pouvait attendre 75 s et plus. Il borne maintenant l'ensemble
 * ({@link withClient}, `deadline`).
 */
const ACCOUNT_TIMEOUT_MS = 15_000;

/**
 * The most result text a call may return.
 *
 * A tool result goes straight into a model's context, so an unbounded one is somebody else's server
 * deciding how much of our context window to spend, and a truncation the model can see is far better
 * than a run that fails or a bill nobody expected. Truncated visibly, never silently.
 */
export const MAX_RESULT_CHARS = 20_000;

/**
 * What a vendor said, as the string a model will read.
 *
 * Its own function, and exported, because this is a decision rather than plumbing: it settles what a
 * model is told when a vendor answers with nothing, with something enormous, or with a part we
 * cannot render. Keeping it out of {@link callTool} means it can be asserted without a server to
 * talk to.
 *
 * The empty case is the one that earns the separation. A tool that matched nothing used to produce
 * an empty string, and an empty string is the worst thing to put in front of a model: it reads as
 * "the tool had nothing to say" rather than "there is nothing there", and the model closes the gap
 * from memory. For a knowledge connector that is precisely the failure the whole slice exists to
 * prevent — an answer with nothing behind it. So nothing is stated, in words.
 */
/**
 * How much of a resource link's title, name or description a model is shown.
 *
 * Long enough for a heading and a sentence, short enough that a link's own metadata cannot spend
 * the result cap its pointer has to fit in.
 */
const LINK_FIELD_CHARS = 400;

/**
 * A resource_link as the lines a model reads: the pointer first, then bounded metadata.
 *
 * The URI is the link's identity; the title or name and the description are metadata. The URI
 * therefore leads, whole, and the other two are cut, so that a server's long name cannot push its
 * own pointer past {@link MAX_RESULT_CHARS} below and leave the model holding a link with nowhere
 * to go. Truncation may lose what a resource was called, never where it is. Each line is labelled,
 * so the fields are told apart by name rather than by position.
 *
 * The spec's `title` is the name meant for people, `name` the one meant for programs; the title is
 * shown when a server gives one. Null when the link names nothing, so the caller names its type.
 */
function resourceLinkText(item: {
  uri?: unknown;
  name?: unknown;
  title?: unknown;
  description?: unknown;
}): string | null {
  const field = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" ? value : null;
  const bounded = (value: string) =>
    value.length > LINK_FIELD_CHARS
      ? `${cutAtCodeUnits(value, LINK_FIELD_CHARS)}…`
      : value;
  const lines: string[] = [];
  const uri = field(item.uri);
  if (uri !== null) lines.push(`uri: ${uri}`);
  const title = field(item.title);
  const name = field(item.name);
  if (title !== null) lines.push(`title: ${bounded(title)}`);
  else if (name !== null) lines.push(`name: ${bounded(name)}`);
  const description = field(item.description);
  if (description !== null) {
    lines.push(`description: ${bounded(description)}`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function resultText(
  content: unknown,
  structuredContent?: unknown,
): {
  text: string;
  truncated: boolean;
} {
  const parts = Array.isArray(content) ? content : [];
  let joined = parts
    .map((part) => {
      if (!part || typeof part !== "object") return "[unknown]";
      const item = part as {
        type?: string;
        text?: string;
        uri?: unknown;
        name?: unknown;
        title?: unknown;
        description?: unknown;
        resource?: { text?: unknown } | null;
      };
      if (item.type === "text" && typeof item.text === "string") {
        return item.text;
      }
      // An embedded resource with text in it is text, and often the answer itself: GitHub's MCP
      // server returns a file it read as one, beside a line saying the download worked. A resource
      // carrying bytes (`blob`) has no text to read and is named below like any other part.
      if (item.type === "resource" && typeof item.resource?.text === "string") {
        return item.resource.text;
      }
      // A resource_link is a pointer, not the file: a URI, a name, sometimes a title, and often a
      // sentence of what it is. Named as "[resource_link]", the model was told a link arrived and
      // never shown where it went, so a search that answered with pages produced no page it could
      // open.
      if (item.type === "resource_link") {
        const shown = resourceLinkText(item);
        if (shown !== null) return shown;
      }
      // A non-text part is named rather than dropped. A model told "[image]" can say the tool
      // returned an image; a model handed nothing concludes the tool returned nothing.
      return `[${item.type ?? "unknown"}]`;
    })
    .join("\n");

  // Trimmed only to decide emptiness, never to alter a result that has something in it. A vendor
  // that sent one newline has said nothing, and which shape of nothing arrived should not change
  // what the model is told.
  if (joined.trim() === "") {
    /*
     * MCP tools with an output schema often put the answer in `structuredContent` and leave
     * `content` empty. Treating that as "nothing was found" is the same lie an empty string was:
     * the tool answered, and the model fills the gap from memory. Read only when `content` had
     * nothing; a text part already present is the representation the server chose to show.
     */
    const structured =
      structuredContent !== null &&
      structuredContent !== undefined &&
      typeof structuredContent === "object"
        ? JSON.stringify(structuredContent)
        : "";
    if (structured === "") {
      return {
        text: "The tool returned no content. Nothing was found, so there is nothing here to answer from.",
        truncated: false,
      };
    }
    joined = structured;
  }

  if (joined.length <= MAX_RESULT_CHARS) {
    return { text: joined, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(joined, MAX_RESULT_CHARS)}\n\n[truncated: the tool returned ${joined.length} characters]`,
    truncated: true,
  };
}

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/**
 * A tool as a transport listed it, including anything that transport happens to know about it.
 *
 * Three optional fields rather than a separate type per transport, so `refreshTools` reads
 * `tool.effect` with no cast and no `"effect" in tool` sniffing. Optional because a transport may
 * know none of it for a given tool, and a field always left undefined would be an invitation to
 * read it as meaning something.
 *
 * AN MCP SERVER CAN PUBLISH AN EFFECT, and this docblock used to say it could not. That sentence
 * was not a stale comment, it was load bearing: the argument that surfacing a recorded effect could
 * not disturb any existing curated read rested on MCP listings never carrying one, which was true
 * only because {@link listTools} was discarding `annotations`. The specification defines
 * `annotations.destructiveHint`, servers publish it, and a tool a vendor declared destructive was
 * classifying as a read for any curated entry whose hand-written `writeTools` happened to omit the
 * name. Version is the field MCP genuinely has no concept of; effect and destructive are not.
 *
 * `McpTool` stays exactly what a `tools/list` answer contains, because that is what it is for.
 */
export type ListedTool = McpTool & {
  /**
   * The vendor's own spelling, when it differs from the name this deployment records.
   *
   * ABSENT MEANS THEY ARE THE SAME STRING, which is the honest answer for every transport but
   * Arcade: Composio's `GMAIL_FETCH_EMAILS`, an MCP server's names and the Drive REST names are all
   * offerable to a model exactly as the vendor spells them, so there is nothing to keep apart.
   *
   * THE TRANSPORT DECIDES, because only it knows the vendor's naming convention. Arcade's listing
   * answers `Toolkit.Action` and the dot is illegal in a model tool name, so its transport splits
   * the two: `name` is the action, this is the qualified name the vendor is called by. Deriving it
   * here instead would make a rule out of the shape of one vendor's listing. See
   * {@link mcpTools.vendorName}.
   */
  vendorName?: string;
  /** What the vendor said this action does, when it said anything. */
  effect?: "read" | "write";
  /** Whether the vendor marked it as destroying something. */
  destructive?: boolean;
  /**
   * A broker listed it and said nothing about what it does: no read-only, destructive, create or
   * update label from Composio, no behaviour flag from Arcade. Recorded as a write that is not
   * destructive, and kept apart so a background read treats it as cautiously as a destructive one.
   * An MCP server's silence is a null `effect` instead, which its reviewed lists decide.
   */
  unclassified?: boolean;
  /**
   * Whether the server marked it read-only (`annotations.readOnlyHint`), recorded as said.
   *
   * NOT AN EFFECT, and never folded into `effect`: that field decides whether chat asks first, and
   * {@link declaredEffect} explains why a read-only hint is not believed there. This is read only by
   * a check-in, and only for an app the person connected with their own account (see
   * `labelledRead` in `catalogue.ts`).
   */
  declaredRead?: boolean;
  /** The vendor's version string, when calling the action requires one. */
  version?: string;
};

export class McpServerError extends Error {
  constructor(
    message: string,
    /**
     * Whether what failed passes (a timeout, a 429, the server's own 5xx), so a read may be tried
     * again. Decided from the transport's error before it is flattened into the sentence above, which
     * keeps only some statuses. See `./transient`.
     */
    readonly transient = false,
  ) {
    super(message);
    this.name = "McpServerError";
  }
}

type Connection = {
  url: string;
  /** The bearer token for this server, already decrypted. Absent for a server that needs none. */
  token?: string;
  /** The header the token goes in, sent as stored, when the vendor does not read `Authorization`. */
  tokenHeader?: string;
};

/**
 * The vendor's own sentence out of a failure, when there is one worth reading.
 *
 * The transport puts the response body in the message, after a fixed prefix. Two shapes turn up: a
 * plain error object, and — from Google's Workspace servers — a JSON-RPC result whose `content` holds
 * the explanation as text under `isError`. Both are worth surfacing; the tool list, which arrives in
 * the same position under a 403, is not.
 */
function reasonFrom(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const body = message.slice(message.indexOf("{"));
  if (!body.startsWith("{")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }

  const asRecord = (value: unknown) =>
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};

  // `{"error": {"message": "..."}}` — how Google's REST APIs refuse.
  const restMessage = asRecord(asRecord(parsed).error).message;
  if (typeof restMessage === "string" && restMessage) {
    return trimmed(restMessage);
  }

  // `{"result": {"content": [{"text": "..."}], "isError": true}}` — how its MCP servers refuse.
  const result = asRecord(asRecord(parsed).result);
  if (result.isError === true && Array.isArray(result.content)) {
    const text = result.content
      .map((part) => asRecord(part).text)
      .find((value): value is string => typeof value === "string" && !!value);
    if (text) return trimmed(text);
  }

  return null;
}

/** Long enough for a sentence and a URL, short enough not to be the wall of JSON this replaced. */
const trimmed = (value: string) =>
  value.length > 400 ? `${cutAtCodeUnits(value, 400)}…` : value;

/**
 * A vendor's failure, as one sentence an operator can act on.
 *
 * WHAT THIS REPLACES. The transport throws `Error POSTing to endpoint: <the whole response body>`,
 * and the status lives on the error object rather than in the message — so rewrapping by `.message`
 * alone threw away the only part that says what went wrong and kept the part that does not.
 *
 * Google's Workspace MCP servers make that worse than it sounds. Asked for a tool list with a token
 * they will not accept, they answer **401, or 403, with a complete and valid tool list in the body** —
 * verified against the live endpoint. So the message was a wall of successful-looking JSON attached
 * to a failure, which reads as a parsing bug here rather than as a refusal there.
 *
 * The status leads, and the well-known ones are named. A 403 also keeps the vendor's own sentence
 * where there is one, because that is where Google says which API is not enabled — and each Workspace
 * product is two APIs, so nothing else can tell "I enabled it" from "it is enabled".
 */
function vendorFailure(error: unknown): string {
  const status =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;

  if (status === 401) {
    return "The app turned down this account (401). Reconnect the account and try again. If it keeps happening, the account may not have access to this app.";
  }
  if (status === 403) {
    /*
     * A 403 keeps its reason, unlike a 401.
     *
     * This cost a diagnosis. Google refuses a Workspace MCP server with 403 when the API behind it is
     * not enabled for the project — and the sentence saying so, with the console URL to fix it, is in
     * the response body. Dropping the body left "the account may lack access, or the API may not be
     * enabled", which is a guess between two very different problems when the vendor had already
     * answered the question.
     *
     * Worse, each Workspace product is TWO APIs: enabling `drive.googleapis.com` does not enable
     * `drivemcp.googleapis.com`, so "I enabled it" and "it is enabled" are not the same claim and
     * only the body can tell them apart.
     *
     * Trimmed, because the body may instead be the tool list — the same server answers `tools/list`
     * with a full, valid list under a 403 — and a wall of JSON is what made the original error
     * unreadable.
     */
    const detail = reasonFrom(error);
    return detail
      ? `The app refused the request (403). It said: ${detail}`
      : "The app refused the request (403). The account may not have access, or the API may not be turned on for this project.";
  }
  if (typeof status === "number") {
    return `The vendor answered ${status}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Authorization header a stored token becomes.
 *
 * Bearer by default, which is what an MCP server's own token usually is. A token that already
 * names its scheme is sent as written, because some vendors forward the header straight to an API
 * that only speaks Basic: DataForSEO's hosted server answers the handshake and the tool listing to
 * anything, then returns 401 on every real call made with Bearer, so a deployment that could only
 * say Bearer looked connected and never worked. The scheme travels with the credential rather than
 * as a setting on the server row, so rotating a token can change how it is presented and nothing
 * else has to know.
 */
export function authorizationHeader(token: string): string {
  const trimmed = token.trim();
  return /^(basic|bearer)\s+\S/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

/** Escouade (#1929) : le nombre de redirections suivies pour une requête, sur le même serveur. */
const REDIRECTS_MAX = 3;

/**
 * Escouade (#1929) : le `fetch` du client MCP, qui ne suit une redirection que sur la même origine
 * (protocole, hôte et port).
 *
 * L'adresse d'un serveur est jugée une fois, quand un administrateur l'ajoute (`customUrlRefusal`),
 * ou fixée par le catalogue. Le `fetch` ordinaire suit une redirection sans rien rejuger : c'était
 * alors le serveur qui choisissait où Escouade envoie la demande, avec les arguments de l'outil, et
 * de qui le modèle lit la réponse. Une redirection vers une autre origine est donc une erreur, et rien
 * n'y part. Sur la même origine (une barre finale, un autre chemin), elle est suivie, comme `fetch`
 * le ferait : 303, ou 301 et 302 après un POST, deviennent un GET sans corps ; 307 et 308 renvoient la
 * demande telle quelle.
 */
async function fetchOnSameOrigin(
  address: string | URL,
  init?: RequestInit,
): Promise<Response> {
  let url = new URL(address);
  let request: RequestInit = { ...init, redirect: "manual" };
  for (let followed = 0; ; followed += 1) {
    const response = await fetch(url, request);
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location)
      return response;
    await response.body?.cancel().catch(() => {});
    const next = URL.canParse(location, url) ? new URL(location, url) : null;
    if (next?.origin !== url.origin)
      throw new Error(
        "The app answered with a redirect to another address, so nothing was sent there. An administrator can check the app's address, and add the app again at its final address.",
      );
    if (followed >= REDIRECTS_MAX)
      throw new Error(
        "The app kept redirecting the request on its own address, so it was given up.",
      );
    const method = request.method?.toUpperCase() ?? "GET";
    if (
      (response.status === 303 && method !== "GET") ||
      ((response.status === 301 || response.status === 302) &&
        method === "POST")
    ) {
      const headers = new Headers(request.headers);
      headers.delete("content-type");
      const { body: _body, ...rest } = request;
      request = { ...rest, method: "GET", headers };
    }
    url = next;
  }
}

/**
 * Build, use and close a client.
 *
 * The `finally` closes the transport whatever happened, because a thrown error is the case where a
 * leaked connection is most likely and least noticed.
 *
 * Escouade (#313) : `deadline`, facultatif, borne TOUT l'échange, poignée de main comprise. Le délai
 * d'une requête (`timeout`) ne couvre que la requête qui le porte : ni `initialize` sans option, ni
 * la notification `notifications/initialized`, que le SDK envoie sans délai aucun. À l'échéance, le
 * client est fermé : le transport coupe chaque requête HTTP en cours (son `AbortController`), et
 * chaque requête en attente du SDK échoue aussitôt (« Connection closed »), ce qui fait lever
 * `connect` comme l'appel. Seule la lecture du compte au retour d'un consentement le pose
 * ({@link accountOfTool}) ; les autres appels gardent leurs délais.
 */
async function withClient<T>(
  connection: Connection,
  use: (client: Client) => Promise<T>,
  deadline?: AbortSignal,
): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
    fetch: fetchOnSameOrigin,
    requestInit: connection.token
      ? {
          headers: connection.tokenHeader
            ? { [connection.tokenHeader]: connection.token.trim() }
            : { Authorization: authorizationHeader(connection.token) },
        }
      : undefined,
  });
  const client = new Client({ name: "openbot", version: "1.0.0" });
  const giveUp = () => {
    void client.close().catch(() => {});
  };
  deadline?.addEventListener("abort", giveUp, { once: true });

  try {
    await client.connect(transport);
    return await use(client);
  } catch (error) {
    // Rewrapped so a caller never has to care whether the failure came from the transport, the
    // handshake or the call, and so the message that reaches an audit row and an admin page is one
    // sentence rather than a stack.
    throw new McpServerError(vendorFailure(error), transientFailure(error));
  } finally {
    deadline?.removeEventListener("abort", giveUp);
    await client.close().catch(() => {
      // A server that will not say goodbye is not a failure of the work that just succeeded.
    });
  }
}

/**
 * A remote server will not list its tools to nobody, so a credential is required to ask.
 *
 * Declared rather than assumed, because the other transport in this deployment answers differently
 * and the difference is the whole shape of an administrator's setup flow. See {@link ./transport}.
 */
export const listNeedsCredential = true;

/**
 * ONLY THE HINT THAT NARROWS IS BELIEVED, and the omission of the other one is the decision here.
 *
 * The SDK declares four hints on `annotations` — `readOnlyHint`, `destructiveHint`,
 * `idempotentHint`, `openWorldHint` — and warns in the same place that a client should never make
 * tool use decisions from annotations a server it does not trust supplied. That warning is the
 * whole design of this function. `destructiveHint` can only ever move an action from read to write,
 * so a server that lies with it can restrict itself and nothing else. `readOnlyHint` moves an
 * action the other way, and `classifyTool` exists to make sure nothing but review can do that.
 *
 * WHAT HONOURING `readOnlyHint` WOULD ACTUALLY BUY, which is the reason withholding it costs
 * nothing. For a curated vendor it changes no answer: an advertised name absent from the reviewed
 * `writeTools` already classifies as a read, so recording `read` for it lands on the same result by
 * a worse route. For a name the reviewed list DOES hold, `classifyTool` consults review first and
 * ignores the column, so the hint would be discarded anyway. The single case where it would change
 * an answer is a server an administrator added by URL, which has no reviewed list behind it and
 * whose every tool is a write for exactly that reason — and there, believing it means letting an
 * arbitrary server declare its own tools harmless and be believed. Zero accuracy gained, one
 * fail-open introduced, so it is not read here.
 *
 * IT IS RECORDED BESIDE THE EFFECT, as {@link ListedTool.declaredRead}, for one reader with a
 * different question: a check-in, which may call a tool only when it says it only reads, and only on
 * an app the person connected with their own account. That reader never changes what this function
 * answers for chat. Escouade (#887) : et pour un second, la confirmation d'un administrateur
 * (`lecture-confirmee.ts`). Sur un serveur ajouté par adresse, un outil ne se confirme en lecture que
 * si le serveur le déclare ainsi. C'est alors la personne qui confirme qui change la réponse de la
 * conversation, jamais la déclaration seule.
 *
 * `destructiveHint` is taken on presence of `true` only, never inverted. The specification gives it
 * a default of true when a tool is not read-only, and applying that default would reclassify every
 * unannotated action of every MCP vendor as a write — correct by the letter and a mass revocation
 * of grants people already hold. An absent hint stays absent, which leaves the reviewed list
 * deciding exactly as it did before, and only an explicit declaration narrows anything.
 *
 * A server that sets both hints is contradicting itself, and is read as destructive. The
 * specification says `destructiveHint` is meaningless while `readOnlyHint` is true, but resolving
 * an incoherent listing towards the permissive reading is the one direction that could hurt.
 */
function declaredEffect(annotations: ToolAnnotations | undefined) {
  if (annotations?.destructiveHint !== true) return {};
  return { effect: "write", destructive: true } as const;
}

/**
 * The server's `readOnlyHint`, as it said it, for a check-in to read (see {@link ListedTool}).
 *
 * Only an explicit `true` counts, and never beside `destructiveHint: true`: a listing that says both
 * contradicts itself, and {@link declaredEffect} already reads it as destructive.
 */
function declaredRead(annotations: ToolAnnotations | undefined) {
  return annotations?.readOnlyHint === true &&
    annotations.destructiveHint !== true
    ? ({ declaredRead: true } as const)
    : {};
}

/** What this server says it offers, right now. */
export async function listTools(connection: Connection): Promise<ListedTool[]> {
  return withClient(connection, async (client) => {
    const result = await client.listTools(undefined, {
      timeout: LIST_TIMEOUT_MS,
    });
    return result.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
      ...declaredEffect(tool.annotations),
      ...declaredRead(tool.annotations),
    }));
  });
}

export type McpCallResult = {
  /** Empreintes internes des organisations Grist qui ont fourni le résultat. */
  gristOrganizations?: readonly string[];
  /** The result as text, which is what a model reads. Truncated visibly if it was enormous. */
  text: string;
  /** True when the server itself reported the call as an error rather than failing to answer. */
  isError: boolean;
  truncated: boolean;
  /**
   * The vendor no longer holds the account this call was made in, though this deployment still has
   * a row for it. Only the Composio transport sets it, and only on an `isError` result; the store
   * turns it into a refusal that offers Reconnect and ends the row. Absent everywhere else.
   */
  accountGone?: true;
  /**
   * The vendor refused this account THIS ACTION, and did not say whether the account itself is
   * still there. Only the Arcade transport sets it, and only on an `isError` result: Arcade answers
   * the same way for a connection that is gone and for one that holds other actions but not this
   * one. The store offers Reconnect either way, and ends the row only where the broker then confirms
   * the account holds nothing for the app, which is {@link accountGone} reached by asking.
   */
  actionNotAllowed?: true;
  /**
   * Escouade (#111) : une réponse d'erreur que les relances ne rejouent jamais
   * (`../transient`), quoi que dise son texte. Le plus souvent un refus que le même appel recevrait
   * encore une seconde plus tard ; mais le transport le pose aussi sur une erreur qu'un nouvel essai
   * pourrait lever, quand rejouer coûterait plus que cela ne rapporte (Microsoft Graph : une lecture
   * de PDF occupée ou qui a échoué, un téléchargement interrompu). Son texte peut porter ce qu'un
   * tiers a écrit, comme le nom d'un fichier (« timeout.pdf »), que la lecture des mots de
   * `transientAnswer` prendrait sinon pour une panne. Les transports Microsoft Graph et messagerie
   * (`read_attachment`, #295) le posent, sur un `isError`.
   */
  definitive?: true;
  /**
   * Escouade (#1785) : une réponse d'erreur qui dit une panne passagère (`./transient`), que les
   * relances rejouent quel que soit son texte. Le pendant de `definitive`, posé par Légifrance.
   */
  transient?: true;
  /** #1044 : Graph a refusé la liste des événements (HTTP 403). */
  calendarAccessDenied?: true;
  /** #1044 : la liste des événements a dépassé le délai local de lecture. */
  calendarTimedOut?: true;
  /**
   * Ce que l'appel a touché, par identifiants : messages, brouillon, événement, fichiers,
   * destinataires. Jamais un sujet, un corps ou un texte de recherche. Le registre d'audit le garde
   * à la place du résultat, qu'il ne garde pas. Les transports Microsoft Graph et messagerie le
   * remplissent.
   */
  identifiers?: Readonly<Record<string, string | readonly string[]>>;
  /**
   * Escouade (#651) : ce que le connecteur dit de sa propre lecture (où elle s'arrête, l'appel qui
   * lit la suite), posé par `vendorAnswer` (`./tools.ts`) APRÈS l'enveloppe des contenus
   * extérieurs, et non dedans : il vient de nous, pas du tiers. Il n'y met donc rien que le tiers
   * écrive (ni nom de fichier, ni texte lu). Microsoft 365, Fichiers et Google Drive le posent pour
   * la suite d’un fichier texte (`./text-lines.ts`, #651, #694) et pour la note d’un document Word
   * ou OpenDocument ou d’un classeur (`../documents/office-result.ts`, #658) ; Microsoft 365 aussi
   * pour le repli sans agenda (#1044).
   */
  note?: string;
};

/**
 * Call one tool.
 *
 * Whether the call was permitted is not decided here. This function's only job is to speak the
 * protocol; the grant and the policy are settled before anything reaches it. Keeping the two apart
 * means the permission check cannot be accidentally satisfied by a code path that also happens to
 * make the call.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return withClient(connection, async (client) => {
    const result = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      { timeout: CALL_TIMEOUT_MS },
    );

    const { text, truncated } = resultText(
      result.content,
      "structuredContent" in result ? result.structuredContent : undefined,
    );
    return { text, isError: result.isError === true, truncated };
  });
}

/**
 * Escouade (#74) : les adresses du compte auquel ce jeton appartient, selon l'outil que l'entrée du
 * catalogue nomme (`CatalogueEntry.accountTool`), ou null quand le serveur ne le dit pas. Appelé au
 * retour d'un consentement, avec le jeton d'accès que l'échange du code vient de rendre, avant que
 * rien ne soit rangé (`./account-check`).
 *
 * La forme lue est celle de `notion-get-self`, le seul outil nommé aujourd'hui : un bloc de texte qui
 * porte un objet JSON `{ workspace, user }`, où `user.email` n'est donné que pour un compte de
 * personne (`user.type: "person"`). Un robot, une adresse absente, un résultat en erreur, un texte qui
 * n'est pas du JSON ou une autre forme rendent null : le doute ferme, la connexion est refusée.
 *
 * Le texte brut du premier bloc de texte, et non {@link resultText} : celle-ci coupe un résultat trop
 * long et remplace un résultat vide par une phrase pour le modèle. Rien de ce que le serveur rend ici
 * ne va à un modèle ni au registre.
 *
 * Par la même porte que les appels d'outils ({@link withClient}) : l'adresse du catalogue, aucun
 * nouvel hôte, un client ouvert puis fermé, et un seul délai pour toute la lecture, poignée de main
 * comprise ({@link ACCOUNT_TIMEOUT_MS}, #313) : un serveur muet fait refuser la connexion
 * (`account_unknown`) au bout de ce délai, pas plus tard. Comme pour tout appel MCP, une redirection
 * de ce serveur n'est suivie que sur la même origine ({@link fetchOnSameOrigin}) ; Docs et Google
 * Drive, eux, n'en suivent aucune pour cette lecture.
 *
 * `deadlineMs` n'existe que pour les tests, qui ne peuvent pas attendre 15 s.
 */
export async function accountOfTool(
  connection: { url: string; token: string },
  toolName: string,
  deadlineMs: number = ACCOUNT_TIMEOUT_MS,
): Promise<readonly string[] | null> {
  const deadline = AbortSignal.timeout(deadlineMs);
  const result = await withClient(
    connection,
    (client) =>
      client.callTool({ name: toolName, arguments: {} }, undefined, {
        timeout: deadlineMs,
      }),
    deadline,
  );
  if (result.isError === true) return null;
  const parts: unknown[] = Array.isArray(result.content) ? result.content : [];
  const first = parts.find(
    (part): part is { type: "text"; text: string } =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string",
  );
  if (!first) return null;
  let answer: unknown;
  try {
    answer = JSON.parse(first.text);
  } catch {
    return null;
  }
  const user = (answer as { user?: { type?: unknown; email?: unknown } } | null)
    ?.user;
  if (user?.type !== "person") return null;
  return typeof user.email === "string" && user.email.trim() !== ""
    ? [user.email]
    : null;
}

/** #569 : seul le titre du parent sort de cette lecture, jamais le contenu de la page. */
export async function notionParentTitle(
  connection: Connection & { signal?: AbortSignal },
  id: string,
): Promise<string | null> {
  const timeout = AbortSignal.timeout(ACCOUNT_TIMEOUT_MS);
  const signal = connection.signal
    ? AbortSignal.any([connection.signal, timeout])
    : timeout;
  signal.throwIfAborted();
  try {
    const result = await withClient(
      connection,
      (client) =>
        client.callTool(
          { name: "notion-fetch", arguments: { id } },
          undefined,
          { signal },
        ),
      signal,
    );
    if (result.isError) return null;
    const block = Array.isArray(result.content)
      ? result.content.find((part) => part?.type === "text")
      : undefined;
    const value =
      typeof block?.text === "string"
        ? JSON.parse(block.text)
        : result.structuredContent;
    return typeof value?.title === "string" &&
      value.title.trim() &&
      value.title.length <= 240
      ? value.title.trim()
      : null;
  } catch {
    connection.signal?.throwIfAborted();
    return null;
  }
}
