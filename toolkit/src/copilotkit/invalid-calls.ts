// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type BuiltInAgentClassicConfig,
  type BuiltInAgentConfiguration,
  resolveModel,
} from "@copilotkit/runtime/v2";
import { invalidToolCallForModel } from "@openbot/shared/invalid-tool-call";

// The model contract of the runtime we ship, as `step-messages.ts` reads it.
type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type CallOptions = Parameters<Model["doStream"]>[0];

/**
 * Escouade (#251) : ce que le modèle lit d'un appel d'outil refusé par la validation des entrées.
 *
 * POURQUOI ICI. Dans une exécution, le SDK d'IA construit l'étape suivante à partir de sa propre
 * erreur (`error-text`, le message d'`InvalidToolInputError`), sans lire l'évènement
 * `TOOL_CALL_RESULT` que CopilotKit en tire pour l'interface. Changer cet évènement n'aurait rien
 * changé pour le modèle au moment où il décide quoi faire de son erreur, et c'est là qu'il concluait
 * qu'une option n'existait pas. Seul ce qui part vers le fournisseur du modèle est sûr d'être lu :
 * chaque appel du modèle passe par ici, comme pour `step-messages.ts`.
 *
 * L'ORIGINE, PAS LE TEXTE. La note dit au modèle que rien n'a été fait. Elle ne doit donc aller
 * qu'à un appel refusé avant toute exécution, jamais à un outil qui a tourné et qui a renvoyé, ou
 * levé, un texte de la même forme : le modèle referait une action déjà faite, un envoi par exemple.
 * Le texte ne suffit pas à le dire (revue de la PR 261). L'enveloppe note donc chaque appel dont
 * l'`execute` a commencé, et la note ne va qu'à :
 * - une erreur de l'étape en cours (`error-text`, que seul le SDK écrit) ;
 * - pour un appel dont l'`execute` n'a jamais commencé ;
 * - dont le texte est celui du SDK, au nom de l'outil même de ce résultat (un outil qui relaie
 *   l'erreur d'un autre ne la reçoit pas).
 * Un outil du navigateur n'a pas d'`execute` sur le serveur : une erreur à son nom, pendant
 * l'exécution, ne peut venir que de la validation. Les deux outils d'état que le runtime ajoute
 * (`AGUISendStateSnapshot`, `AGUISendStateDelta`) ne lèvent rien.
 *
 * Une conversation relue (`text`, avec `Error: ` devant) ne dit plus d'où venait l'erreur : un outil
 * qui a levé ce texte s'y écrit de la même façon. Elle passe donc telle quelle, sans note.
 *
 * CE QUI CHANGE. Le texte exact reste en tête, suivi de la note de `shared/invalid-tool-call.ts` :
 * rien n'a été fait, et chaque champ en cause avec sa position. Le schéma des outils n'est pas lu.
 * Rien d'autre n'est touché, ni les schémas ni la validation : un appel invalide ne s'exécute
 * toujours pas. Ce que voit la personne vient de l'évènement, inchangé, et l'interface le dit avec
 * ses propres mots.
 *
 * Une configuration que le runtime construit lui-même (`factory`), ou un modèle qu'il ne résout pas
 * ici, est rendue telle quelle.
 */
export function explainsInvalidCalls(
  configuration: BuiltInAgentConfiguration,
): BuiltInAgentConfiguration {
  if ("factory" in configuration) return configuration;
  let model: unknown;
  try {
    model = resolveModel(configuration.model, configuration.apiKey);
  } catch {
    return configuration;
  }
  if (!isModel(model)) return configuration;
  const inner = model;
  // One set per configuration, and so per run: the runtime clones the agent before every run.
  const started = new Set<string>();
  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: (options) =>
      inner.doGenerate(withInvalidCallsExplained(options, started)),
    doStream: (options) =>
      inner.doStream(withInvalidCallsExplained(options, started)),
  };
  return {
    ...configuration,
    model: wrapped,
    ...(configuration.tools
      ? {
          tools: configuration.tools.map((tool) =>
            tool.execute
              ? { ...tool, execute: noted(tool.execute, started) }
              : tool,
          ),
        }
      : {}),
  };
}

/** The tool's execute, which first notes its call as started. The AI SDK hands it the call's id. */
function noted<A extends unknown[], R>(
  execute: (...args: A) => R,
  started: Set<string>,
): (...args: A) => R {
  return (...args) => {
    const id = (args[1] as { toolCallId?: unknown } | undefined)?.toolCallId;
    if (typeof id === "string") started.add(id);
    return execute(...args);
  };
}

/**
 * Les options d'un appel du modèle, chaque appel refusé par la validation pendant cette exécution
 * suivi de sa note. `started` : les appels dont l'`execute` a commencé, qui n'en reçoivent jamais.
 */
export function withInvalidCallsExplained(
  options: CallOptions,
  started: ReadonlySet<string>,
): CallOptions {
  let changed = false;
  const prompt = options.prompt.map((message) => {
    if (message.role !== "tool") return message;
    let touched = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const { output } = part;
      if (output.type !== "error-text" || started.has(part.toolCallId))
        return part;
      const value = invalidToolCallForModel(output.value, part.toolName);
      if (value === undefined) return part;
      touched = true;
      return { ...part, output: { ...output, value } };
    });
    if (!touched) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? { ...options, prompt } : options;
}

function isModel(model: unknown): model is Model {
  return (
    typeof model === "object" &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === "v3"
  );
}
