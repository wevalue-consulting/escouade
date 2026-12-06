// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomUUID } from "node:crypto";
import type { BuiltInAgentClassicConfig } from "@copilotkit/runtime/v2";
import { listeningToChunks } from "../chat-completions-content";

/**
 * Le raisonnement d'un modèle servi sur Chat Completions, rendu au runtime pour qu'il s'affiche (#109).
 *
 * Mistral en direct envoie le raisonnement de `mistral-large-4-0` et de `zai-glm-5-4` en blocs
 * `thinking` dans `content`. La normalisation (`chat-completions-content.ts`) les sort de `content`
 * et met leur texte dans `delta.reasoning_content`, le champ de DeepSeek et de vLLM. Le client
 * compatible OpenAI de l'AI SDK (`@ai-sdk/openai` 3.0.99, `openai.chat`) ne lit ce champ nulle part :
 * sans aide, le tour n'a aucune partie `reasoning-*`, et la personne ne voit que « Réflexion… ».
 *
 * Cette enveloppe demande au client chaque chunk tel que reçu (`includeRawChunks`), y lit
 * `choices[0].delta.reasoning_content` et en tire les parties de raisonnement que le runtime
 * CopilotKit sait déjà traduire en événements AG-UI (`REASONING_START`, `REASONING_MESSAGE_*`,
 * `REASONING_END`). Le client émet le chunk brut avant ce qu'il en tire : le raisonnement d'un chunk
 * passe donc avant son texte ou son appel d'outil.
 *
 * Les règles, chacune tenue par un test (`mistral-thinking.test.ts`) :
 *
 * - UNE SEULE OUVERTURE PAR SUITE DE RAISONNEMENT. Le runtime ferme le raisonnement ouvert à toute
 *   partie autre qu'un `reasoning-delta`, ouverture comprise : une ouverture par chunk ferait un
 *   message par chunk. Et un `reasoning-delta` sans ouverture enverrait un contenu sans message
 *   ouvert, que le client AG-UI refuse en faisant échouer le tour ;
 * - FERMÉ AVANT TOUTE PARTIE QUE LE RUNTIME VOIT (texte, appel d'outil, fin, erreur), et à la fin
 *   du flux. Ne ferment rien les parties que `streamText` ne lui transmet pas : `stream-start`,
 *   `response-metadata`, un `text-delta` vide, et le chunk brut (voir plus bas). Mistral ouvre son
 *   flux par un `content` vide : c'est un `text-start` puis un `text-delta` vide, avant tout
 *   raisonnement. Le champ `closed` des blocs de Mistral n'est pas lu : il change d'un chunk à
 *   l'autre au milieu d'un même raisonnement ;
 * - UN IDENTIFIANT NEUF PAR SUITE. Le runtime garde l'identifiant d'une partie pour celui du message
 *   AG-UI, sauf `reasoning-0` et les nombres : un identifiant fixe ferait reprendre le même message à
 *   chaque pas et à chaque tour ;
 * - LE CHUNK BRUT N'EST TRANSMIS QUE SI L'APPELANT L'A DEMANDÉ : le flux reste celui qu'il était, plus
 *   le raisonnement ;
 * - PENDANT QU'IL ARRIVE, PAS AVEC LA RÉPONSE. Le client de l'AI SDK ne rend son flux qu'au premier
 *   chunk qui porte du texte, un appel d'outil ou une annotation (`throwIfOpenAIStreamErrorBeforeOutput`,
 *   pour lever une erreur du fournisseur avant toute sortie). Un chunk de raisonnement seul n'en porte
 *   pas : tout le raisonnement restait chez lui, puis sortait d'un bloc avec la réponse, déjà replié
 *   (essai réel du 2026-12-06). L'enveloppe écoute donc aussi le flux au niveau du `fetch`
 *   ({@link listeningToChunks}), avant ce client. Si un raisonnement y arrive avant que le client ait
 *   rendu son flux, elle rend le sien tout de suite, raisonnement en tête, et reprend le flux du client
 *   dès qu'il le rend, sans les chunks de raisonnement déjà rendus : comptés par rang, pas par texte.
 *   Elle cesse d'écouter au premier chunk qui rend la main au client (sortie ou erreur), pour qu'aucun
 *   raisonnement venu après ne passe devant le texte qui le précède. Une erreur du client avant tout
 *   raisonnement est levée comme avant (le SDK réessaie un 429 ou un 5xx) ; une erreur après un
 *   raisonnement déjà montré devient une partie `error`, que le runtime rend en fin de tour en échec.
 *   Ce que ce chemin ne rend pas, faute de l'avoir encore : la requête et les en-têtes de la réponse
 *   du pas (`request`, `response`), et les avertissements du client, dont le `stream-start` arrive
 *   après le raisonnement (`streamText` a déjà ouvert le pas sans eux, et ne les journalise pas). Ni
 *   le runtime CopilotKit ni Escouade ne les lisent (relu le 2026-12-06). {@link endsTheWait} recopie
 *   la règle du client : une montée de `@ai-sdk/openai` qui la change se relit ici.
 *
 * Hors flux (`doGenerate`), rien ne change : la normalisation retire le raisonnement d'une réponse
 * entière, et seuls les appels directs en lisent une.
 *
 * Un hôte qui envoie `reasoning_content` de lui-même (vLLM, DeepSeek) voit aussi son raisonnement
 * affiché. Le champ `reasoning` d'OpenRouter n'est pas lu.
 */

type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** Les parties que `streamText` ne transmet pas au runtime : elles ne ferment pas un raisonnement ouvert. */
const SILENT: ReadonlySet<string> = new Set([
  "raw",
  "stream-start",
  "response-metadata",
]);

function isSilent(part: Part): boolean {
  if (SILENT.has(part.type)) return true;
  // `streamText` ne transmet un `text-delta` que s'il porte du texte ou des métadonnées.
  return (
    part.type === "text-delta" &&
    part.delta === "" &&
    part.providerMetadata === undefined
  );
}

/** Le raisonnement d'un chunk de Chat Completions tel que reçu : `choices[0].delta.reasoning_content`. */
export function chunkReasoning(chunk: unknown): string {
  if (!isRecord(chunk) || !Array.isArray(chunk.choices)) return "";
  const choice: unknown = chunk.choices[0];
  if (!isRecord(choice) || !isRecord(choice.delta)) return "";
  const text = choice.delta.reasoning_content;
  return typeof text === "string" ? text : "";
}

/**
 * Si un chunk rend la main au client de l'AI SDK, qui cesse alors de lire en avance et rend son flux :
 * du texte, un appel d'outil ou une annotation dans l'un de ses choix (la règle du client,
 * `isOpenAIChatOutputChunk` de `@ai-sdk/openai` 3.0.99), ou une erreur, qui le fait échouer.
 */
export function endsTheWait(chunk: unknown): boolean {
  if (!isRecord(chunk)) return false;
  if ("error" in chunk) return true;
  if (!Array.isArray(chunk.choices)) return false;
  return chunk.choices.some((choice: unknown) => {
    if (!isRecord(choice) || !isRecord(choice.delta)) return false;
    const { content, tool_calls: calls, annotations } = choice.delta;
    return (
      (typeof content === "string" && content.length > 0) ||
      (Array.isArray(calls) && calls.length > 0) ||
      (Array.isArray(annotations) && annotations.length > 0)
    );
  });
}

/**
 * Le raisonnement entendu au niveau du `fetch`, avant que le client de l'AI SDK ait rendu son flux.
 *
 * `hear` reçoit chaque chunk normalisé ; il garde le raisonnement de ceux qui arrivent avant le premier
 * chunk qui rend la main au client ({@link endsTheWait}), celui-là compris, et ignore la suite.
 * `started` se résout au premier morceau. `deliverTo` rend les morceaux gardés, puis chaque suivant à
 * mesure. `stop` cesse d'écouter et dit combien de chunks de raisonnement ont été rendus : le flux du
 * client les répète, et ce sont ses premiers chunks de raisonnement, dans le même ordre.
 */
export function reasoningHeardAhead() {
  let listening = true;
  let deliver: ((delta: string) => void) | undefined;
  const kept: string[] = [];
  let delivered = 0;
  let start = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  return {
    started,
    hear(chunk: unknown) {
      if (!listening) return;
      const delta = chunkReasoning(chunk);
      if (delta && deliver) {
        deliver(delta);
        delivered += 1;
      } else if (delta) {
        kept.push(delta);
        start();
      }
      if (endsTheWait(chunk)) listening = false;
    },
    deliverTo(to: (delta: string) => void) {
      for (const delta of kept.splice(0)) {
        to(delta);
        delivered += 1;
      }
      deliver = to;
    },
    stop(): number {
      listening = false;
      deliver = undefined;
      return delivered;
    },
  };
}

/**
 * Les parties d'un flux du modèle, avec le raisonnement de ses chunks bruts en parties `reasoning-*`.
 * `keepRaw` : si l'appelant avait demandé les chunks bruts. `newId` : un test le fixe. `ahead` : un
 * raisonnement déjà rendu en avance, encore ouvert sous `open`, dont les `skip` premiers chunks de
 * raisonnement du flux répètent le texte.
 */
export function reasoningFromRawChunks(
  keepRaw: boolean,
  newId: () => string = randomUUID,
  ahead?: { open: string; skip: number },
): TransformStream<Part, Part> {
  let open: string | undefined = ahead?.open;
  let skip = ahead?.skip ?? 0;
  const close = (controller: TransformStreamDefaultController<Part>) => {
    if (open === undefined) return;
    controller.enqueue({ type: "reasoning-end", id: open });
    open = undefined;
  };
  return new TransformStream<Part, Part>({
    transform(part, controller) {
      if (part.type === "raw") {
        if (keepRaw) controller.enqueue(part);
        const delta = chunkReasoning(part.rawValue);
        if (!delta) return;
        if (skip > 0) {
          skip -= 1;
          return;
        }
        if (open === undefined) {
          open = newId();
          controller.enqueue({ type: "reasoning-start", id: open });
        }
        controller.enqueue({ type: "reasoning-delta", id: open, delta });
        return;
      }
      if (!isSilent(part)) close(controller);
      controller.enqueue(part);
    },
    flush(controller) {
      close(controller);
    },
  });
}

type Outcome = { result: StreamResult } | { error: unknown };

/**
 * Le flux rendu avant le client de l'AI SDK : le raisonnement entendu en avance, ouvert, à mesure qu'il
 * arrive ; puis, dès que le client a rendu le sien, la suite de ce flux, sans les chunks déjà rendus.
 * Si le client échoue entre-temps, le raisonnement est fermé et l'erreur suit en partie `error`.
 */
function reasonedAhead(
  heard: ReturnType<typeof reasoningHeardAhead>,
  outcome: Promise<Outcome>,
  keepRaw: boolean,
  newId: () => string,
): ReadableStream<Part> {
  const id = newId();
  let reader: ReadableStreamDefaultReader<Part> | undefined;
  /** Annulé par qui le lisait (le tour est arrêté) : plus rien n'y entre, et le client est annulé. */
  let cancelled = false;
  return new ReadableStream<Part>({
    start(controller) {
      controller.enqueue({ type: "reasoning-start", id });
      heard.deliverTo((delta) =>
        controller.enqueue({ type: "reasoning-delta", id, delta }),
      );
    },
    async pull(controller) {
      if (!reader) {
        const settled = await outcome;
        // Annulé pendant l'attente : `cancel` annule le flux du client, qui ne doit pas être pris ici.
        if (cancelled) return;
        const skip = heard.stop();
        if ("error" in settled) {
          controller.enqueue({ type: "reasoning-end", id });
          controller.enqueue({ type: "error", error: settled.error });
          controller.close();
          return;
        }
        reader = settled.result.stream
          .pipeThrough(
            reasoningFromRawChunks(keepRaw, newId, { open: id, skip }),
          )
          .getReader();
      }
      const { done, value } = await reader.read();
      if (cancelled) return;
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      cancelled = true;
      heard.stop();
      if (reader) return reader.cancel(reason);
      // Le flux du client n'est pas encore là : il est annulé dès qu'il arrive.
      void outcome.then((settled) => {
        if ("result" in settled)
          settled.result.stream.cancel(reason).catch(() => {});
      });
    },
  });
}

/**
 * `model`, dont le flux porte le raisonnement que ses chunks envoient dans `reasoning_content`, dès
 * qu'il arrive. `newId` : un test le fixe.
 */
export function withChatReasoning(
  model: Model,
  newId: () => string = randomUUID,
): Model {
  return {
    specificationVersion: "v3",
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    doGenerate: (options) => model.doGenerate(options),
    doStream: async (options) => {
      const keepRaw = options.includeRawChunks === true;
      const heard = reasoningHeardAhead();
      const outcome: Promise<Outcome> = Promise.resolve(
        listeningToChunks(heard.hear, () =>
          model.doStream({ ...options, includeRawChunks: true }),
        ),
      ).then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      );
      const first = await Promise.race([
        outcome,
        heard.started.then(() => undefined),
      ]);
      if (first === undefined)
        return { stream: reasonedAhead(heard, outcome, keepRaw, newId) };
      // Le client a rendu son flux, ou échoué, avant tout raisonnement : comme sans écoute.
      heard.stop();
      if ("error" in first) throw first.error;
      return {
        ...first.result,
        stream: first.result.stream.pipeThrough(
          reasoningFromRawChunks(keepRaw, newId),
        ),
      };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
