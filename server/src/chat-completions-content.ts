// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les réponses de `/chat/completions` ramenées à la forme d'OpenAI, avant que quiconque les lise.
 *
 * MISTRAL EN DIRECT (`OPENAI_BASE_URL=https://api.eu.mistral.ai/v1`) NE RÉPOND PAS COMME OPENAI. Un
 * modèle qui raisonne (`mistral-large-4-0` raisonne toujours) met son raisonnement dans `content`,
 * sous forme de tableau de blocs, en flux comme hors flux :
 *
 *   {"type":"thinking","thinking":[{"type":"text","text":"…"}],"closed":true}
 *   {"type":"text","text":"…"}
 *
 * puis, en flux, la réponse en chaîne une fois le raisonnement fini. Le client compatible OpenAI de
 * l'AI SDK (`@ai-sdk/openai`, que `resolveModel` du runtime CopilotKit construit pour les collègues IA
 * intégrés) n'accepte qu'une chaîne : le premier bloc faisait échouer le tour entier
 * (`AI_TypeValidationError … expected string, received array`, 2026-12-04, issue #52). OpenRouter
 * aplatissait ces blocs, c'est pourquoi la panne n'apparaissait qu'en direct.
 *
 * Ce que fait la normalisation, et rien de plus :
 *
 * - les blocs `text` sont joints en une chaîne ;
 * - les blocs `thinking` sortent de `content`. En flux, leur texte passe dans `reasoning_content`
 *   (#109) : le client de l'AI SDK ne lit ce champ nulle part, et c'est `withChatReasoning`
 *   (`agents/chat-reasoning.ts`) qui le relit pour l'afficher. Hors flux, il est retiré. Les autres
 *   blocs (`reference`, `image_url`…) sont retirés aussi : rien ne les lirait ;
 * - un appel d'outil reçoit ce que le schéma d'OpenAI exige : un `index` en flux (le SDK de Mistral le
 *   rend facultatif), un `type` hors flux, des `arguments` en chaîne. Un nouvel appel (un nom, un `id`
 *   jamais vu sous cet `index`, des `arguments` qui ouvrent un objet ou un autre nom) arrivé sur
 *   l'`index` d'un appel déjà complet reçoit le suivant libre ; tout le reste garde son `index` (voir
 *   {@link streamedToolCall}).
 *
 * Tout le reste passe tel quel, octet pour octet : une réponse d'OpenAI, d'OpenRouter ou d'Albert n'a
 * jamais de tableau dans `content`, et une ligne qu'il n'y a pas lieu de réécrire n'est pas réécrite.
 * Limite : un flux étiqueté `application/json` alors que la requête ne demandait pas de flux est lu en
 * entier avant d'être rendu.
 *
 * POURQUOI SUR `fetch`. `resolveModel` construit le client sans option `fetch`, et l'AI SDK lit
 * `globalThis.fetch` à chaque appel : c'est le seul endroit où passer avant la validation, pour les
 * collègues IA intégrés et pour tout ce qui enveloppe leur modèle (`withToolSearch`,
 * `answersOnLastStep`, `oneMessagePerStep`). Seules les requêtes POST vers `/chat/completions` sous
 * `OPENAI_BASE_URL` sont touchées ; sans `OPENAI_BASE_URL` (OpenAI lui-même), rien ne l'est. Aucun
 * appel n'est ajouté : la normalisation lit une réponse déjà demandée. Elle est posée au démarrage
 * (`index.ts`) et à la construction de chaque collègue IA intégré (`builtInAgentConfiguration`), une
 * seule fois. Les Bots externes (`agent-bot`, `agent-langgraph`…) tournent dans leurs propres
 * processus et ne sont pas couverts.
 *
 * Les appels directs (titre, résumé vocal, routeur) lisent aussi `content` avec
 * {@link chatContentText}, pour ne pas dépendre de l'ordre de démarrage ni d'un `fetch` injecté.
 *
 * QUI ÉCOUTE LE FLUX (#109). Le client de l'AI SDK lit un flux en avance, jusqu'au premier chunk qui
 * porte du texte ou un appel d'outil, avant de rendre quoi que ce soit : tout le raisonnement qui
 * précède lui reste en main jusque-là. Un appel lancé par {@link listeningToChunks} entend donc chaque
 * chunk de son flux, normalisé, au moment où la normalisation le rend, avant ce client. C'est ainsi que
 * `withChatReasoning` (`agents/chat-reasoning.ts`) montre le raisonnement pendant qu'il arrive.
 * L'écoute ne change pas un octet du flux.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Le texte d'un `content` de Chat Completions : la chaîne elle-même, ou les blocs `text` d'un tableau
 * joints, sans le raisonnement. Undefined pour tout le reste (null, absent, autre type).
 */
export function chatContentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .flatMap((block) =>
      isRecord(block) && block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("");
}

/** Ce qu'un flux retient d'un chunk à l'autre, pour numéroter ses appels d'outil. */
type ToolCallIndexes = {
  /** L'index attribué à chaque appel, par son `id` : pour une suite qui ne porte pas d'`index`. */
  byId: Map<string, number>;
  /**
   * Le même, par `index reçu:id` : un `id` ne vaut que sous l'index où il a été ouvert. Un serveur
   * qui donne le même `id` à deux appels parallèles ne fait ainsi pas passer les `arguments` de l'un
   * dans l'autre.
   */
  byReceivedId: Map<string, number>;
  /** L'index attribué au dernier appel ouvert sous chaque index reçu. */
  byReceived: Map<number, number>;
  /** Le nom de l'appel ouvert sous chaque index attribué. */
  names: Map<number, string>;
  /** Les `arguments` reçus jusqu'ici, par index attribué : ceux que le SDK met bout à bout. */
  args: Map<number, string>;
  /** L'index du dernier appel ouvert, pour une suite qui ne porte ni `id` ni `index`. */
  last?: number;
};

/**
 * Une fonction qui normalise sur place un chunk de flux ou une réponse entière, et dit si elle l'a
 * modifié. Une par flux : la numérotation des appels d'outil vaut pour tout le flux.
 */
export function chatCompletionNormalizer(): (body: unknown) => boolean {
  const indexes = new Map<number, ToolCallIndexes>();
  const indexesOf = (choice: number) => {
    let found = indexes.get(choice);
    if (!found) {
      found = {
        byId: new Map(),
        byReceivedId: new Map(),
        byReceived: new Map(),
        names: new Map(),
        args: new Map(),
      };
      indexes.set(choice, found);
    }
    return found;
  };

  return (body) => {
    if (!isRecord(body) || !Array.isArray(body.choices)) return false;
    let changed = false;
    for (const [position, choice] of body.choices.entries()) {
      if (!isRecord(choice)) continue;
      const choiceIndex =
        typeof choice.index === "number" ? choice.index : position;
      if (isRecord(choice.delta)) {
        changed = flattenContent(choice.delta, "delta") || changed;
        if (Array.isArray(choice.delta.tool_calls))
          for (const call of choice.delta.tool_calls)
            changed = streamedToolCall(call, indexesOf(choiceIndex)) || changed;
      }
      if (isRecord(choice.message)) {
        changed = flattenContent(choice.message, "message") || changed;
        if (Array.isArray(choice.message.tool_calls))
          for (const call of choice.message.tool_calls)
            changed = completeToolCall(call) || changed;
      }
    }
    return changed;
  };
}

/**
 * Le texte des blocs `thinking` d'un `content` en tableau, joint, sans rien d'autre. Un bloc porte
 * son texte en tableau de blocs `text` (forme relevée le 2026-12-04, SDK de Mistral) ; une chaîne
 * est lue aussi, par précaution.
 */
export function chatContentReasoning(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!isRecord(block) || block.type !== "thinking") return [];
      if (typeof block.thinking === "string") return [block.thinking];
      if (!Array.isArray(block.thinking)) return [];
      return block.thinking.flatMap((part) =>
        isRecord(part) && part.type === "text" && typeof part.text === "string"
          ? [part.text]
          : [],
      );
    })
    .join("");
}

/**
 * `content` en tableau ramené à une chaîne. Sans aucun bloc `text` (un chunk de raisonnement seul),
 * `content` est retiré d'un delta, pour qu'aucun bloc de texte vide ne s'ouvre avant un appel d'outil,
 * et vaut null dans un message entier, comme chez OpenAI pour un message qui n'appelle que des outils.
 *
 * En flux, le texte des blocs `thinking` passe dans `reasoning_content`, le champ où DeepSeek et vLLM
 * mettent le raisonnement (#109). Le schéma du client de l'AI SDK l'ignore ; `withChatReasoning`
 * (`agents/chat-reasoning.ts`) le relit dans le chunk brut et en fait le raisonnement du tour. Il
 * n'entre jamais dans `content`. Hors flux, le raisonnement reste retiré : seuls les appels directs
 * lisent une réponse entière, et aucun ne l'affiche.
 */
function flattenContent(
  holder: Record<string, unknown>,
  kind: "delta" | "message",
): boolean {
  if (!Array.isArray(holder.content)) return false;
  const hasText = holder.content.some(
    (block) => isRecord(block) && block.type === "text",
  );
  const reasoning =
    kind === "delta" ? chatContentReasoning(holder.content) : "";
  if (hasText) holder.content = chatContentText(holder.content);
  else if (kind === "message") holder.content = null;
  else delete holder.content;
  if (reasoning) holder.reasoning_content = reasoning;
  return true;
}

/**
 * Un appel d'outil en flux : `arguments` en chaîne, et l'`index` sous lequel le SDK le rangera.
 *
 * Le client de l'AI SDK range les appels par `index`, et seulement par lui : un `index` qu'il n'a pas
 * encore vu ouvre un appel (il lui faut alors un `id` et un nom), un `index` déjà vu ajoute ses
 * `arguments` à l'appel ouvert, jusqu'à la fin du flux. La règle suit la sienne, pour ne rien changer
 * à un flux qu'il lit déjà bien (OpenAI, OpenRouter, Albert, une passerelle qui renvoie un `id` neuf à
 * chaque suite) :
 *
 * - un `index` reçu pour la première fois ouvre un appel, sous cet `index` s'il est libre, sous le
 *   suivant libre si une renumérotation l'a déjà pris ;
 * - un `index` déjà reçu, dont l'appel a des `arguments` complets (du JSON entier), reçoit le suivant
 *   libre pour un nouvel appel : un nom, un `id` jamais vu sous cet `index`, et des `arguments` qui
 *   ouvrent un objet ou un autre nom. Ce sont deux appels parallèles envoyés sur le même `index`, que
 *   le SDK aurait collés en un seul (`{}{}`). Une passerelle qui répète le nom avec un `id` neuf sur
 *   une suite vide n'ouvre ainsi pas d'appel fantôme ;
 * - tout le reste est la suite d'un appel : celui de son `id` sous cet `index` s'il est connu, sinon
 *   le dernier ouvert sous cet `index` ;
 * - sans `index` (le schéma l'exige, le SDK de Mistral le rend facultatif) : l'appel de son `id` s'il
 *   est connu, un nouvel index s'il porte un nom, sinon le dernier appel ouvert.
 */
function streamedToolCall(call: unknown, seen: ToolCallIndexes): boolean {
  if (!isRecord(call)) return false;
  let changed = argumentsAsText(call);
  const fn = isRecord(call.function) ? call.function : undefined;
  const named = typeof fn?.name === "string" && fn.name.length > 0;
  const id =
    typeof call.id === "string" && call.id.length > 0 ? call.id : undefined;
  const received = typeof call.index === "number" ? call.index : undefined;

  const open = (index: number) => {
    if (id !== undefined) {
      seen.byId.set(id, index);
      if (received !== undefined)
        seen.byReceivedId.set(`${received}:${id}`, index);
    }
    if (received !== undefined) seen.byReceived.set(received, index);
    if (named) seen.names.set(index, fn.name as string);
    seen.args.set(index, "");
    seen.last = index;
    return index;
  };

  let index: number;
  if (received !== undefined) {
    const holder = seen.byReceived.get(received);
    const knownHere =
      id === undefined ? undefined : seen.byReceivedId.get(`${received}:${id}`);
    if (holder === undefined)
      index = open(seen.args.has(received) ? nextFree(seen.args) : received);
    else if (
      named &&
      id !== undefined &&
      knownHere === undefined &&
      (opensObject(fn.arguments) || seen.names.get(holder) !== fn.name) &&
      isCompleteJson(seen.args.get(holder))
    )
      index = open(nextFree(seen.args));
    else index = knownHere ?? holder;
  } else {
    const known = id === undefined ? undefined : seen.byId.get(id);
    if (known !== undefined) index = known;
    else if (named) index = open(nextFree(seen.args));
    else index = seen.last ?? 0;
  }

  if (typeof fn?.arguments === "string")
    seen.args.set(index, (seen.args.get(index) ?? "") + fn.arguments);
  if (call.index !== index) {
    call.index = index;
    changed = true;
  }
  return changed;
}

/** Si des `arguments` reçus ouvrent un objet JSON : le début d'un appel, pas la suite d'un autre. */
function opensObject(text: unknown): boolean {
  return typeof text === "string" && text.trimStart().startsWith("{");
}

/** Si des `arguments` forment déjà un objet JSON entier : l'appel qu'ils portent est complet. */
function isCompleteJson(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Un appel d'outil d'une réponse entière : le `type` que le schéma d'OpenAI exige, `arguments` en chaîne. */
function completeToolCall(call: unknown): boolean {
  if (!isRecord(call)) return false;
  let changed = argumentsAsText(call);
  if (call.type == null) {
    call.type = "function";
    changed = true;
  }
  return changed;
}

/** Le SDK de Mistral admet des `arguments` en objet ; OpenAI les envoie toujours en chaîne JSON. */
function argumentsAsText(call: Record<string, unknown>): boolean {
  const fn = call.function;
  if (!isRecord(fn) || !isRecord(fn.arguments)) return false;
  fn.arguments = JSON.stringify(fn.arguments);
  return true;
}

function nextFree(used: Map<number, unknown>): number {
  let index = 0;
  while (used.has(index)) index += 1;
  return index;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Un flux SSE de Chat Completions, normalisé ligne à ligne. Une ligne `data:` n'est réécrite que si
 * son chunk a changé ; toutes les autres (`[DONE]`, commentaires, lignes vides) passent telles quelles,
 * avec leur fin de ligne (`\n`, `\r\n` ou `\r` seul, que le format SSE admet). Le décodage tient les
 * caractères coupés entre deux paquets réseau.
 *
 * `listener` entend chaque chunk JSON, normalisé, quand sa ligne est complète : avant que la ligne
 * reparte vers le client, mais après qu'elle a été écrite. Ni une erreur de l'écouteur, ni ce qu'il
 * fait du chunk ne touchent le flux.
 */
export function normalizeChatCompletionsStream(
  body: ReadableStream<Uint8Array>,
  listener?: ChunkListener,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const encoder = new TextEncoder();
  const normalize = chatCompletionNormalizer();
  let pending = "";
  /** Jusqu'où `pending` a déjà été parcouru sans fin de ligne : une longue ligne n'est lue qu'une fois. */
  let scanned = 0;
  /** Si `pending` finit par un `\r` retenu, que le paquet suivant peut compléter en `\r\n`. */
  let held = false;

  const rewrite = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const payload = line.slice("data:".length).trimStart();
    if (!payload.startsWith("{")) return line;
    let chunk: unknown;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return line;
    }
    const changed = normalize(chunk);
    // La ligne est écrite avant que l'écouteur ne reçoive le chunk : ce qu'il en fait, même s'il le
    // modifie, ne change pas un octet de ce qui part vers le client (#322).
    const out = changed ? `data: ${JSON.stringify(chunk)}` : line;
    if (listener) {
      try {
        listener(chunk);
      } catch {
        // Écouter est un plus : le flux passe, quoi qu'il arrive à l'écouteur.
      }
    }
    return out;
  };

  /** Les lignes entières de `pending`, réécrites ; le reste attend la suite. */
  const complete = (final: boolean): string => {
    let out = "";
    let start = 0;
    let at = scanned;
    held = false;
    for (; at < pending.length; at += 1) {
      const char = pending[at];
      if (char !== "\n" && char !== "\r") continue;
      // Un `\r` en fin de paquet est peut-être la moitié d'un `\r\n` : il attend le paquet suivant.
      if (char === "\r" && at === pending.length - 1 && !final) {
        held = true;
        break;
      }
      const end = char === "\r" && pending[at + 1] === "\n" ? at + 2 : at + 1;
      out += rewrite(pending.slice(start, at)) + pending.slice(at, end);
      start = end;
      at = end - 1;
    }
    // Reprise au `\r` retenu, ou après le dernier caractère lu.
    scanned = Math.max(0, at - start);
    pending = pending.slice(start);
    if (final && pending) {
      out += rewrite(pending);
      pending = "";
    }
    return out;
  };

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, controller) {
        const text = decoder.decode(bytes, { stream: true });
        pending += text;
        // Un paquet sans fin de ligne n'achève aucune ligne, sauf un `\r` retenu : `pending` n'est
        // pas relu. Lire, à chaque paquet, une chaîne construite par `+=` la recopie en entier : une
        // longue ligne reçue en petits paquets coûtait le carré de sa longueur.
        if (!held && !/[\r\n]/.test(text)) return;
        const out = complete(false);
        if (out) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        pending += decoder.decode();
        const out = complete(true);
        if (out) controller.enqueue(encoder.encode(out));
      },
    }),
  );
}

/**
 * Une réponse de `/chat/completions` normalisée : le flux réécrit au fil de l'eau, le JSON réécrit
 * s'il le faut. Une erreur HTTP, ou une réponse qui n'a rien à changer, est rendue telle quelle.
 */
export async function normalizeChatCompletionsResponse(
  response: Response,
  /** Si la requête demandait un flux (`"stream": true`) : il est lu en flux, quelle que soit son étiquette. */
  streamed = false,
  /** Qui entend les chunks d'un flux : voir {@link listeningToChunks}. Une réponse entière n'est pas écoutée. */
  listener?: ChunkListener,
): Promise<Response> {
  // Un `fetch` de remplacement (un test) peut rendre autre chose qu'une `Response` : rendu tel quel.
  if (!(response instanceof Response) || !response.ok || !response.body)
    return response;
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream") || streamed)
    return new Response(
      normalizeChatCompletionsStream(response.body, listener),
      {
        status: response.status,
        statusText: response.statusText,
        headers: rewrittenHeaders(response.headers),
      },
    );
  if (!type.includes("json")) return response;
  let body: unknown;
  try {
    body = JSON.parse(await response.clone().text());
  } catch {
    return response;
  }
  if (!chatCompletionNormalizer()(body)) return response;
  await response.body.cancel().catch(() => {});
  return new Response(JSON.stringify(body), {
    status: response.status,
    statusText: response.statusText,
    headers: rewrittenHeaders(response.headers),
  });
}

/** Le corps n'est plus celui qui a été reçu : ni sa longueur ni son encodage ne valent plus. */
function rewrittenHeaders(headers: Headers): Headers {
  const copy = new Headers(headers);
  copy.delete("content-length");
  copy.delete("content-encoding");
  return copy;
}

/** Si cette requête est un appel de `/chat/completions` sous `OPENAI_BASE_URL`. */
export function isChatCompletionsCall(
  url: string,
  method: string,
  environment: Record<string, string | undefined>,
): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const base = environment.OPENAI_BASE_URL?.trim();
  if (!base) return false;
  let target: URL;
  let root: URL;
  try {
    target = new URL(url);
    root = new URL(base);
  } catch {
    return false;
  }
  const prefix = root.pathname.replace(/\/+$/, "");
  return (
    target.origin === root.origin &&
    (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`)) &&
    target.pathname.endsWith("/chat/completions")
  );
}

/**
 * Si le corps de la requête demande un flux : le JSON qu'envoient l'AI SDK et ses semblables. Le
 * corps n'est lu que s'il contient `"stream": true` quelque part, et seule la clé du haut compte : un
 * schéma d'outil peut contenir les mêmes mots.
 */
function asksForStream(body: unknown): boolean {
  if (typeof body !== "string" || !/"stream"\s*:\s*true/.test(body))
    return false;
  try {
    const request: unknown = JSON.parse(body);
    return isRecord(request) && request.stream === true;
  } catch {
    return false;
  }
}

/** Ce qu'on fait d'un chunk de flux, normalisé, au moment où la normalisation le rend. */
export type ChunkListener = (chunk: unknown) => void;

/** L'écouteur de l'appel en cours : porté par le contexte asynchrone, du modèle jusqu'à son `fetch`. */
const listening = new AsyncLocalStorage<ChunkListener>();

/**
 * `call`, dont les flux de `/chat/completions` font entendre à `listener` chacun de leurs chunks,
 * normalisé, dès que la normalisation le rend (#109). Le `fetch` normalisé lit l'écouteur au moment de
 * la requête : un appel fait hors de `call` n'est pas écouté, et une réponse entière non plus.
 *
 * Par le contexte asynchrone plutôt que par un `fetch` donné au client : `resolveModel` construit le
 * client sans option `fetch` (voir plus haut), et le construire à part ferait dériver son API, sa clé
 * ou son adresse de celles que choisit le runtime.
 */
export function listeningToChunks<T>(
  listener: ChunkListener,
  call: () => T,
): T {
  return listening.run(listener, call);
}

const INSTALLED = Symbol.for("escouade.chat-completions-content");

/** Un `fetch` normalisé porte, sous ce symbole, le `fetch` qu'il enveloppe. */
type Fetch = typeof fetch & { [INSTALLED]?: typeof fetch };

/** `fetchImpl`, avec les réponses de `/chat/completions` sous `OPENAI_BASE_URL` normalisées. */
export function withChatCompletionsNormalized(
  fetchImpl: typeof fetch,
  environment: Record<string, string | undefined> = process.env,
): typeof fetch {
  const normalized = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    // Lu avant toute attente : c'est l'appel qui a lancé la requête qui écoute.
    const listener = listening.getStore();
    const response = await fetchImpl(input, init);
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    return isChatCompletionsCall(url, method, environment)
      ? normalizeChatCompletionsResponse(
          response,
          asksForStream(init?.body),
          listener,
        )
      : response;
  };
  return Object.assign(normalized, {
    preconnect: fetchImpl.preconnect?.bind(fetchImpl),
    [INSTALLED]: fetchImpl,
  }) as typeof fetch;
}

/** Le `fetch` sous la normalisation s'il y en a une, sinon `fetchImpl` : pour un test qui veut la réponse brute. */
export function withoutChatCompletionsNormalizer(
  fetchImpl: typeof fetch = globalThis.fetch,
): typeof fetch {
  return (fetchImpl as Fetch)[INSTALLED] ?? fetchImpl;
}

/**
 * Pose la normalisation sur `globalThis.fetch`, une fois : un second appel ne l'empile pas. Rend de
 * quoi la retirer, pour un test. `OPENAI_BASE_URL` est relu à chaque appel.
 */
export function installChatCompletionsNormalizer(
  environment: Record<string, string | undefined> = process.env,
): () => void {
  const current = globalThis.fetch as Fetch;
  if (current[INSTALLED]) return () => {};
  const wrapped = withChatCompletionsNormalized(current, environment);
  globalThis.fetch = wrapped;
  return () => {
    if (globalThis.fetch === wrapped) globalThis.fetch = current;
  };
}
