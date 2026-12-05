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
 * CE QUI CHANGE. Un résultat d'outil qui est un appel refusé par la validation, celui de l'étape
 * précédente (`error-text`) comme celui d'une conversation relue (`text`, avec `Error: ` devant),
 * garde son texte exact et gagne la note de `shared/invalid-tool-call.ts` : rien n'a été fait, les
 * champs en cause, et où le schéma d'entrée de l'outil les déclare, lu dans les outils de l'appel.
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
  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: (options) =>
      inner.doGenerate(withInvalidCallsExplained(options)),
    doStream: (options) => inner.doStream(withInvalidCallsExplained(options)),
  };
  return { ...configuration, model: wrapped };
}

/** Les options d'un appel du modèle, chaque appel refusé par la validation suivi de sa note. */
export function withInvalidCallsExplained(options: CallOptions): CallOptions {
  const schemas = new Map<string, unknown>();
  for (const tool of options.tools ?? [])
    if (tool.type === "function") schemas.set(tool.name, tool.inputSchema);
  let changed = false;
  const prompt = options.prompt.map((message) => {
    if (message.role !== "tool") return message;
    let touched = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const { output } = part;
      if (output.type !== "error-text" && output.type !== "text") return part;
      const value = invalidToolCallForModel(
        output.value,
        schemas.get(part.toolName),
      );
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
