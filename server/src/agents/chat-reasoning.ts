// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomUUID } from "node:crypto";
import type { BuiltInAgentClassicConfig } from "@copilotkit/runtime/v2";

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
 *   le raisonnement.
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
 * Les parties d'un flux du modèle, avec le raisonnement de ses chunks bruts en parties `reasoning-*`.
 * `keepRaw` : si l'appelant avait demandé les chunks bruts. `newId` : un test le fixe.
 */
export function reasoningFromRawChunks(
  keepRaw: boolean,
  newId: () => string = randomUUID,
): TransformStream<Part, Part> {
  let open: string | undefined;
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

/** `model`, dont le flux porte le raisonnement que ses chunks envoient dans `reasoning_content`. */
export function withChatReasoning(model: Model): Model {
  return {
    specificationVersion: "v3",
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    doGenerate: (options) => model.doGenerate(options),
    doStream: async (options) => {
      const result = await model.doStream({
        ...options,
        includeRawChunks: true,
      });
      return {
        ...result,
        stream: result.stream.pipeThrough(
          reasoningFromRawChunks(options.includeRawChunks === true),
        ),
      };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
