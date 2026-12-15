// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { cutAtCodeUnits } from "../channels/text";
import { cleanText } from "../documents/pdf-text";
import {
  type AlbertConfiguration,
  albertClosedForModel,
} from "./albert-config";
import { avecArret, delaiOuArret } from "./arret-des-appels";
import { albertFor, albertSetupCause } from "./catalogue";
import { jsonWithin } from "./lasuite-docs";
import {
  type ListedTool,
  MAX_RESULT_CHARS,
  type McpCallResult,
  McpServerError,
} from "./mcp";
import { PluginRefusedError } from "./plugin-store/model";

/**
 * La recherche documentaire dans les collections Albert du compte du déploiement (#11) : le serveur
 * d'outils de l'application, dans le processus.
 *
 * Même contrat que `grist.ts` et `searxng.ts` (`listTools`, `callTool`), choisi par l'entrée
 * `albert` du catalogue. L'adresse et la clé sont celles des modèles (`albert-config.ts`), relues à
 * chaque appel ; ni la ligne de l'application, ni le coffre, ni un argument ne les choisit.
 *
 * UNE COLLECTION, UN OUTIL. Chaque collection du compte devient l'outil
 * `search_collection_<identifiant>`, et c'est l'outil qu'un administrateur accorde à un collègue
 * IA, comme tout outil (`plugin_grants`, Administration > Applications). Le droit est donc celui du
 * magasin, vérifié avant tout appel : un collègue IA à qui la collection 12 n'a pas été accordée ne
 * peut pas appeler `search_collection_12`, et rien ne part chez Albert. Sans accord, rien ne part du
 * tout. L'identifiant de la collection vient du NOM de l'outil accordé, jamais des arguments : le
 * modèle ne peut pas désigner une autre collection.
 *
 * SEULEMENT LES COLLECTIONS DU COMPTE. Albert rend aussi, dans `GET /collections`, les collections
 * publiques des autres comptes. Le listage n'en fait pas d'outils (`owner` comparé à `GET /me`), et
 * l'appel le vérifie de nouveau : un accord posé à la main sur une collection d'un autre compte est
 * refusé avant toute recherche.
 *
 * JAMAIS UNE LISTE VIDE. `POST /search` avec `collection_ids: []` cherche dans toutes les
 * collections que la clé voit, publiques comprises (`search_chunks` d'OpenGateRAG 0.2.3). La
 * recherche part donc toujours avec exactement une collection : celle de l'outil.
 *
 * CE QUI PART. La requête de recherche, le nombre de passages voulus, et l'identifiant de la
 * collection. Rien de la connexion : ni la personne, ni le collègue IA, ni la conversation.
 *
 * CE QUI REVIENT. Des passages de documents, écrits par qui a déposé ces documents : du contenu non
 * fiable. Ce module n'en garde que le texte borné, le nom du document (lu par `GET /documents/{id}`,
 * qu'Albert ne met pas dans l'extrait) et les identifiants. Sur le doute, rien ne sort : un passage
 * n'est rendu que si la recherche le dit de la collection de l'outil ET que la lecture de son
 * document l'y range ; sinon il est écarté, nom et texte. Un passage écarté parce que son document
 * ne s'est pas lu est signalé au modèle par une ligne fixe (`LEFT_OUT_NOTE`, #340), qui ne nomme
 * rien. Le magasin rend ce texte tel quel ; l'enveloppe « untrusted data » est posée ensuite par
 * `vendorAnswer` (`./tools.ts`), aux portes du modèle (`grantedTools`, `/api/agent-tools/call`,
 * l'action exécutée après sa validation dans `approvals/execute.ts`), comme pour tout connecteur.
 * Les noms et descriptions des collections, qui finissent dans la description d'un outil, sont
 * ramenés à une ligne bornée.
 *
 * L'AUDIT ne garde que les identifiants (`identifiers`) : la collection et les documents cités.
 * Jamais la requête, ni un passage.
 *
 * Vérifié contre l'API publique d'Albert 0.9.5 (`openapi.json`) et la source d'OpenGateRAG 0.2.3 :
 * - `GET /v1/me` rend `id`, le compte de la clé (`MeResponse`) ;
 * - `GET /v1/collections` lit `offset` et `limit` (au plus 100) et rend `{ data: Collection[] }`,
 *   chaque collection avec `id`, `name`, `description`, `owner` et `visibility` ;
 * - `GET /v1/collections/{id}` rend une collection, 404 si la clé ne la voit pas ;
 * - `POST /v1/search` lit `collection_ids`, `query`, `limit` et `method`, et rend
 *   `{ data: [{ score, chunk: { id, collection_id, document_id, content } }] }` ; une collection
 *   que la clé ne voit pas répond 404 ;
 * - `GET /v1/documents/{id}` rend `name` et `collection_id`.
 */

/** Le préfixe des outils : `search_collection_12` cherche dans la collection 12. */
export const ALBERT_TOOL_PREFIX = "search_collection_";

/** Un identifiant de collection ou de document d'Albert : un entier strictement positif. */
const ID = /^[1-9][0-9]{0,9}$/;

/** Assez pour une recherche sémantique sur une grosse collection ; court pour un tour ouvert. */
export const ALBERT_TIMEOUT_MS = 30_000;

/** Le plus long corps de réponse lu, en caractères : au-delà, la lecture s'arrête. */
const MAX_RESPONSE_CHARS = 2_000_000;

/** Combien de collections un listage parcourt au plus (100 par page, l'API n'en rend pas plus). */
const PAGE = 100;
const MAX_PAGES = 20;

export const DEFAULT_PASSAGES = 5;
export const MAX_PASSAGES = 20;

/** Une question, pas un document : au-delà, le modèle envoie plus que nécessaire. */
export const MAX_QUERY_CHARS = 1_000;

/** Ce que la description d'un outil reprend du nom et de la description d'une collection. */
const MAX_NAME_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 300;
/** Le nom d'un document cité. */
const MAX_DOCUMENT_NAME_CHARS = 200;
/** Un passage : assez pour le citer, borné pour que plusieurs tiennent dans un résultat. */
const MAX_PASSAGE_CHARS = 3_000;

type Connection = {
  url: string;
  token?: string;
  tokenHeader?: string;
  actorId?: string;
  botId?: string;
  threadId?: string;
  accountId?: string;
  /**
   * Escouade (#379) : l'arrêt du tour. Il coupe chaque requête d'une recherche, corps compris : tout
   * ici est une lecture (`arret-des-appels.ts`).
   */
  signal?: AbortSignal;
};
type Environment = Record<string, string | undefined>;

/** Le nom de l'outil d'une collection. */
export function toolNameFor(collectionId: number): string {
  return `${ALBERT_TOOL_PREFIX}${collectionId}`;
}

/**
 * La collection que désigne un nom d'outil, ou null s'il n'en désigne aucune. Strict : le préfixe,
 * puis un entier positif écrit sans zéro en tête, et rien d'autre.
 */
export function collectionIdOf(toolName: string): number | null {
  if (!toolName.startsWith(ALBERT_TOOL_PREFIX)) return null;
  const digits = toolName.slice(ALBERT_TOOL_PREFIX.length);
  return ID.test(digits) ? Number(digits) : null;
}

/**
 * Une ligne de texte lisible, bornée, ou rien si la valeur n'est pas un texte. Les caractères de
 * contrôle deviennent des espaces, puis `cleanText` (#111) passe : les demi-paires UTF-16 isolées
 * deviennent U+FFFD AVANT le retrait des caractères de format invisibles. Dans l'autre ordre, un
 * caractère retiré entre deux demi-paires (U+DB40, U+200B, U+DC41) les recollerait en une
 * étiquette (U+E0041), qui écrit une lettre que le modèle lit et qu'aucun écran ne montre.
 */
function oneLine(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const tight = cleanText(value.replace(/\p{Cc}+/gu, " "))
    .replace(/[\p{Z}\s]+/gu, " ")
    .trim();
  if (!tight) return undefined;
  return tight.length > max ? `${cutAtCodeUnits(tight, max)}…` : tight;
}

/**
 * Un passage, nettoyé comme le texte d'un PDF joint (`cleanText`, #111, dans le même ordre) : les
 * retours à la ligne gardés, les autres caractères de contrôle remplacés, les demi-paires isolées
 * rendues bien formées, puis les caractères de format invisibles retirés.
 */
function passage(value: string): string {
  const clean = cleanText(
    value.replace(/\r\n?/g, "\n").replace(/[\u007f-\u009f]+/g, " "),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean.length > MAX_PASSAGE_CHARS
    ? `${cutAtCodeUnits(clean, MAX_PASSAGE_CHARS)}…`
    : clean;
}

/** Un entier positif tel qu'Albert l'écrit, ou null. */
function positiveId(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    ID.test(String(value))
    ? value
    : null;
}

/** Un compte : l'entier qu'Albert écrit dans `owner` et dans `id` de `/me` (zéro admis). */
function accountId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

type Answer =
  | { ok: true; value: unknown }
  | { ok: false; status: number | null; message: string };

/**
 * Une requête à Albert : l'adresse de la configuration, plus un chemin écrit ici. La clé ne part
 * que là, et une redirection n'est jamais suivie : elle est refusée, pour que la clé ne parte pas
 * ailleurs.
 *
 * `arret` : l'arrêt du tour (#379), qui coupe la requête avec son délai, corps compris.
 */
async function ask(
  configuration: AlbertConfiguration,
  method: "GET" | "POST",
  path: string,
  timeoutMs: number,
  body?: unknown,
  arret?: AbortSignal,
): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(`${configuration.apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${configuration.apiKey}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: delaiOuArret(timeoutMs, arret),
    });
  } catch (error) {
    return {
      ok: false,
      status: null,
      message:
        error instanceof Error && error.name === "TimeoutError"
          ? "Albert did not answer in time."
          : "Albert could not be reached.",
    };
  }
  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: response.status,
      message:
        "Albert answered with a redirect, which is not followed: only the address in OPENAI_BASE_URL is ever called.",
    };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: response.status,
      message:
        response.status === 401 || response.status === 403
          ? `Albert refused this deployment's key (${response.status}).`
          : response.status === 404
            ? "Albert found nothing at that address (404)."
            : response.status === 429
              ? "Albert is limiting requests (429). Wait a moment and search again."
              : `Albert answered ${response.status}.`,
    };
  }
  const read = await jsonWithin(response, MAX_RESPONSE_CHARS);
  if (!read.ok)
    return {
      ok: false,
      status: response.status,
      message:
        read.reason === "too_long"
          ? "Albert's answer was too large to read, so it was dropped."
          : read.reason === "timeout"
            ? "Albert did not finish its answer in time."
            : read.reason === "not_json"
              ? "Albert's answer was not JSON."
              : "Albert's answer could not be read.",
    };
  return { ok: true, value: read.value };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** Le compte de la clé, lu par `GET /me`, ou ce qui a empêché de le lire. */
async function accountOfKey(
  configuration: AlbertConfiguration,
  timeoutMs: number,
  arret?: AbortSignal,
): Promise<
  | { ok: true; id: number }
  | { ok: false; status: number | null; message: string }
> {
  const answer = await ask(
    configuration,
    "GET",
    "/me",
    timeoutMs,
    undefined,
    arret,
  );
  if (!answer.ok) return answer;
  // Seul `id` est lu : l'adresse électronique et les droits que rend `/me` ne sont gardés nulle part.
  const id = accountId(record(answer.value).id);
  return id === null
    ? {
        ok: false,
        status: null,
        message: "Albert did not say which account this key belongs to.",
      }
    : { ok: true, id };
}

/** La liste ne vient pas de ce fichier : elle est lue chez Albert, avec la clé de la configuration. */
export const listNeedsCredential = false;

/**
 * Les outils : un par collection du compte du déploiement. Demandé quand un administrateur ajoute
 * l'application ou relit ses outils, jamais au démarrage (`listIsThisCode` n'est pas posé) : la
 * liste est la réponse d'Albert, et rien ne doit partir chez lui sans qu'un administrateur l'ait
 * demandé.
 */
export async function listTools(
  _connection?: Connection,
  environment: Environment = process.env,
  timeoutMs: number = ALBERT_TIMEOUT_MS,
): Promise<ListedTool[]> {
  // `connection` n'est pas lu : l'adresse et la clé sont celles de la configuration.
  const configuration = albertFor(environment);
  if (!configuration)
    throw new McpServerError(
      albertClosedForModel(
        albertSetupCause(environment) ?? "la configuration manque.",
      ),
    );

  const me = await accountOfKey(configuration, timeoutMs);
  if (!me.ok) throw new McpServerError(me.message);

  const tools: ListedTool[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await ask(
      configuration,
      "GET",
      `/collections?offset=${page * PAGE}&limit=${PAGE}&order_by=id&order_direction=asc`,
      timeoutMs,
    );
    if (!answer.ok) throw new McpServerError(answer.message);
    const data = record(answer.value).data;
    if (!Array.isArray(data))
      throw new McpServerError("Albert's list of collections was unreadable.");
    for (const item of data) {
      const collection = record(item);
      const id = positiveId(collection.id);
      // Seulement les collections du compte : jamais celles, publiques, d'un autre.
      if (id === null || accountId(collection.owner) !== me.id) continue;
      tools.push(collectionTool(id, collection.name, collection.description));
    }
    if (data.length < PAGE) break;
  }
  return tools;
}

/** Ce qui entoure le nom d'une collection dans la description de son outil, écrit et relu ici seulement. */
const NAME_OPENING = 'Search the documents of the Albert collection "';
const nameClosing = (id: number) => `" (collection ${id})`;
const unnamed = (id: number) => `collection ${id}`;

/**
 * Escouade (#687) : le nom d'une collection, relu dans la description de son outil telle que
 * `collectionTool` l'a écrite et que `mcp_tools` la garde. L'écran des droits d'un collègue IA
 * nomme ainsi chaque collection sans relire Albert ni changer de table.
 *
 * Le numéro vient du nom de l'outil, jamais de la description. Le nom s'arrête à la première
 * fermeture qui cite ce numéro : un nom qui contient lui-même « " (collection <n>) » est coupé,
 * jamais rallongé de la description de la collection. Null quand la description n'a pas cette
 * forme, ou quand la collection n'avait pas de nom (le listage écrit alors « collection <n> ») :
 * l'écran retombe sur le numéro.
 */
export function collectionNameOf(
  toolName: string,
  description: string,
): string | null {
  const id = collectionIdOf(toolName);
  if (id === null || !description.startsWith(NAME_OPENING)) return null;
  const end = description.indexOf(nameClosing(id), NAME_OPENING.length);
  if (end < 0) return null;
  const name = description.slice(NAME_OPENING.length, end);
  return name && name !== unnamed(id) ? name : null;
}

function collectionTool(
  id: number,
  rawName: unknown,
  rawDescription: unknown,
): ListedTool {
  const name = oneLine(rawName, MAX_NAME_CHARS) ?? unnamed(id);
  const description = oneLine(rawDescription, MAX_DESCRIPTION_CHARS);
  return {
    name: toolNameFor(id),
    description: `${NAME_OPENING}${name}${nameClosing(id)}${description ? `, described as: ${description}` : ""}. Returns the passages that best answer a question, each with the name of the document it comes from: cite that document name in your answer. Reads only.`,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: `The question or the words to look for, in a sentence (at most ${MAX_QUERY_CHARS} characters). Send only what to search for, never a whole conversation.`,
        },
        max_results: {
          type: "integer",
          minimum: 1,
          maximum: MAX_PASSAGES,
          description: `How many passages to return, from 1 to ${MAX_PASSAGES} (default ${DEFAULT_PASSAGES}).`,
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    effect: "read",
  };
}

/** Un refus de ce déploiement : le magasin met `Refused.` devant. */
const refuse = (message: string): never => {
  throw new PluginRefusedError(message, null);
};

const failure = (message: string, definitive = false): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
  ...(definitive ? { definitive: true as const } : {}),
});

/**
 * Un refus d'Albert (401, 403, 404), qu'aucune relance ne change. Tout autre échec (429, délai,
 * Albert injoignable, 5xx, réponse illisible) est passager : le serveur ne relance pas la recherche
 * (`transientAnswer` ne reconnaît pas ces textes), c'est le modèle qui peut la relancer.
 */
const definitiveStatus = (status: number | null): boolean =>
  status === 401 || status === 403 || status === 404;

/** Un échec d'Albert : définitif pour un refus, passager sinon (`definitiveStatus`). */
const albertFailure = (answer: { status: number | null; message: string }) =>
  failure(answer.message, definitiveStatus(answer.status));

/**
 * La ligne fixe qui dit au modèle que des passages trouvés ont été écartés, faute d'avoir pu lire
 * leur document (#340). Elle ne nomme rien : ni document, ni passage, ni nombre.
 *
 * Elle est écrite dans le JSON du résultat (`omitted`), à côté de `note`, et passe donc dans
 * l'enveloppe des contenus extérieurs avec les passages qu'elle qualifie. Elle vient de nous, et
 * aurait aussi sa place dans `McpCallResult.note` (#651), hors de l'enveloppe ; le choix est fait
 * pour qu'elle soit lue avec la liste des passages, comme `note`. Quand le résultat est raccourci
 * sous `MAX_RESULT_CHARS`, elle y reste.
 */
export const LEFT_OUT_NOTE =
  "Some passages Albert found were left out, because their documents could not be read to confirm they belong to this collection. These results may be incomplete.";

export type CitedPassage = {
  /** Le nom du document, à citer ; absent quand Albert ne l'a pas rendu. */
  document?: string;
  document_id: number;
  collection_id: number;
  chunk_id: number;
  score: number;
  passage: string;
};

/**
 * Une recherche dans la collection de l'outil.
 *
 * Le droit d'appeler cet outil a été décidé avant ce module, par le magasin (l'accord de
 * l'administrateur). Ce module vérifie en plus, auprès d'Albert, que la collection est bien celle
 * du compte du déploiement, avant de chercher.
 *
 * Escouade (#379) : arrêtée avec le tour, la recherche ne part pas, et une recherche en cours est
 * coupée, à chacune de ses étapes (`arret-des-appels.ts`). Un refus reste un refus.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
  timeoutMs: number = ALBERT_TIMEOUT_MS,
): Promise<McpCallResult> {
  return await avecArret(
    connection.signal,
    "Albert",
    true,
    () => chercher(connection, toolName, args, environment, timeoutMs),
    (error) => error instanceof PluginRefusedError,
  );
}

async function chercher(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment,
  timeoutMs: number,
): Promise<McpCallResult> {
  const arret = connection.signal;
  const collectionId = collectionIdOf(toolName);
  if (collectionId === null)
    return failure(`Albert has no tool called ${toolName}.`, true);
  // Une recherche est toujours celle d'un collègue IA : un appel qui n'en nomme aucun est refusé.
  if (!connection.botId)
    return refuse(
      "Une recherche dans une collection Albert est faite par un collègue IA qui l'a reçue. Rien n'a été envoyé à Albert.",
    );

  const configuration = albertFor(environment);
  if (!configuration)
    return refuse(
      albertClosedForModel(
        albertSetupCause(environment) ?? "la configuration manque.",
      ),
    );

  const query =
    typeof args.query === "string"
      ? args.query.replace(/[\p{Cc}\p{Z}]+/gu, " ").trim()
      : "";
  if (!query) return failure("A search needs something to search for.");
  if (query.length > MAX_QUERY_CHARS)
    return failure(
      `The query is longer than ${MAX_QUERY_CHARS} characters, so nothing was sent. Search with a question, not a passage of text.`,
    );
  const asked =
    typeof args.max_results === "number" && Number.isFinite(args.max_results)
      ? Math.trunc(args.max_results)
      : DEFAULT_PASSAGES;
  const limit = Math.min(Math.max(asked, 1), MAX_PASSAGES);

  // La collection est-elle celle du compte ? Les deux lectures partent ensemble.
  const [me, collectionAnswer] = await Promise.all([
    accountOfKey(configuration, timeoutMs, arret),
    ask(
      configuration,
      "GET",
      `/collections/${collectionId}`,
      timeoutMs,
      undefined,
      arret,
    ),
  ]);
  if (!me.ok) return albertFailure(me);
  if (!collectionAnswer.ok)
    return collectionAnswer.status === 404
      ? failure(
          `Albert has no collection ${collectionId} for this deployment's key, so nothing was searched.`,
          true,
        )
      : albertFailure(collectionAnswer);
  const collection = record(collectionAnswer.value);
  if (
    positiveId(collection.id) !== collectionId ||
    accountId(collection.owner) !== me.id
  )
    return refuse(
      `La collection ${collectionId} n'est pas une collection du compte Albert de ce déploiement. Rien n'a été cherché.`,
    );
  const collectionName = oneLine(collection.name, MAX_NAME_CHARS);

  // Exactement une collection : une liste vide chercherait partout où la clé voit.
  const searched = await ask(
    configuration,
    "POST",
    "/search",
    timeoutMs,
    {
      collection_ids: [collectionId],
      query,
      limit,
      method: "semantic",
    },
    arret,
  );
  if (!searched.ok) return albertFailure(searched);
  const data = record(searched.value).data;
  if (!Array.isArray(data))
    return failure("Albert's search answer was unreadable.");

  const hits: Omit<CitedPassage, "document">[] = [];
  for (const item of data) {
    if (hits.length >= limit) break;
    const hit = record(item);
    const chunk = record(hit.chunk);
    const documentId = positiveId(chunk.document_id);
    const chunkId = accountId(chunk.id);
    // Un passage d'une autre collection que celle de l'outil n'est jamais rendu.
    if (
      positiveId(chunk.collection_id) !== collectionId ||
      documentId === null ||
      chunkId === null ||
      typeof chunk.content !== "string"
    )
      continue;
    const text = passage(chunk.content);
    if (!text) continue;
    hits.push({
      document_id: documentId,
      collection_id: collectionId,
      chunk_id: chunkId,
      score:
        typeof hit.score === "number" && Number.isFinite(hit.score)
          ? Math.round(hit.score * 1000) / 1000
          : 0,
      passage: text,
    });
  }

  // Le document de chaque passage, une lecture par document : son nom, qu'Albert ne met pas dans
  // l'extrait, et sa collection. Sur le doute, rien ne sort (#330) : un passage n'est rendu que si
  // son document a été lu et qu'Albert le range dans la collection de l'outil. Un document rangé
  // ailleurs, sans collection lisible, ou dont la lecture a échoué écarte ses passages.
  const documentIds = [...new Set(hits.map((hit) => hit.document_id))];
  const inCollection = new Set<number>();
  const names = new Map<number, string>();
  /** Les lectures qui ont échoué, par document : relues ensuite dans l'ordre des passages. */
  const unread = new Map<number, { status: number | null; message: string }>();
  await Promise.all(
    documentIds.map(async (documentId) => {
      const answer = await ask(
        configuration,
        "GET",
        `/documents/${documentId}`,
        timeoutMs,
        undefined,
        arret,
      );
      if (!answer.ok) {
        unread.set(documentId, answer);
        return;
      }
      const document = record(answer.value);
      if (positiveId(document.collection_id) !== collectionId) return;
      inCollection.add(documentId);
      const name = oneLine(document.name, MAX_DOCUMENT_NAME_CHARS);
      if (name) names.set(documentId, name);
    }),
  );

  const results: CitedPassage[] = hits
    .filter((hit) => inCollection.has(hit.document_id))
    .map((hit) => {
      const document = names.get(hit.document_id);
      return { ...(document ? { document } : {}), ...hit };
    });
  /** Ce que l'audit garde : la collection et les documents des passages rendus, jamais leur texte. */
  const identifiersOf = (passages: readonly CitedPassage[]) => ({
    collection: String(collectionId),
    documents: [...new Set(passages.map((cited) => String(cited.document_id)))],
  });
  const head = {
    collection: {
      id: collectionId,
      ...(collectionName ? { name: collectionName } : {}),
    },
  };
  // Les lectures échouées, dans l'ordre des passages, jamais dans celui où Albert a répondu (#340).
  const failedReads = documentIds.flatMap((documentId) => {
    const failed = unread.get(documentId);
    return failed ? [failed] : [];
  });
  // Des passages trouvés, mais aucun dont le document a pu être lu : un échec d'Albert, pas « aucun
  // passage », que le modèle prendrait pour des documents muets. L'échec rendu suit une règle fixe
  // (#340) : le premier passager s'il y en a un, car une nouvelle recherche peut alors réussir ; le
  // premier refus sinon, définitif. Le serveur ne relance pas : c'est le modèle qui peut relancer.
  const failedRead =
    failedReads.find((failed) => !definitiveStatus(failed.status)) ??
    failedReads[0];
  if (results.length === 0 && failedRead)
    return albertFailure({
      status: failedRead.status,
      message: `Albert found passages, but their documents could not be read to confirm they belong to this collection, so none is returned. ${failedRead.message}`,
    });
  if (results.length === 0)
    return {
      text: JSON.stringify({
        ...head,
        results: [],
        note: "No passage of this collection answers this search. Try other words; do not answer as though a document said something.",
      }),
      isError: false,
      truncated: false,
      identifiers: identifiersOf([]),
    };

  const tail = {
    note: "Cite the document name of each passage you rely on, as written in `document`.",
    // Une partie seulement des documents s'est lue : le modèle sait que des passages manquent (#340).
    ...(failedRead ? { omitted: LEFT_OUT_NOTE } : {}),
  };
  // Retiré un passage à la fois depuis la fin, pour rester du JSON entier sous le plafond.
  let kept = results;
  let rendered = JSON.stringify({ ...head, results: kept, ...tail });
  while (rendered.length > MAX_RESULT_CHARS && kept.length > 1) {
    kept = kept.slice(0, -1);
    rendered = JSON.stringify({ ...head, results: kept, ...tail });
  }
  return {
    text: rendered,
    isError: false,
    truncated: kept.length < results.length,
    identifiers: identifiersOf(kept),
  };
}
