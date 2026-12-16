// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { z } from "zod";

/**
 * Escouade (#1704) : le schéma des paramètres d'un outil du serveur, écrit en JSON Schema par le
 * zod qui l'a créé, et non par celui du SDK.
 *
 * TROUVÉ EN MESURANT #1044. Le modèle ne recevait aucune description de paramètre des outils du
 * serveur (intégrés, Routines, applications), ni leurs bornes (`maxLength`, `minimum`…). Seuls les
 * outils du navigateur, qui arrivent déjà en JSON Schema, gardaient les leurs.
 *
 * DEUX COPIES DE ZOD. Le produit écrit ses schémas en zod 4.4 (`parametersFor`, ou à la main). Le
 * runtime de CopilotKit dépend de zod 3.25, et son SDK d'IA (`ai` 6, `@ai-sdk/provider-utils` 4)
 * convertit un schéma zod 4 avec le `zod/v4` de cette copie-là. zod 4.4 range une description
 * dans un registre partagé (`globalThis.__zod_globalRegistry`) ; le `zod/v4` de zod 3.25 lit le sien,
 * propre au module, et n'y trouve rien. Les bornes tombaient pour une raison voisine.
 *
 * LA CONVERSION DU ZOD QUI A CRÉÉ LE SCHÉMA. Les deux générateurs lisent d'abord
 * `_zod.toJSONSchema`, la méthode que zod déclare pour remplacer sa conversion. Chaque outil reçoit
 * donc une copie de son schéma (`clone`), dont la conversion est celle de zod 4.4. La méthode ne
 * reçoit pas les options du SDK : elle reprend celles que `zod4Schema` de `@ai-sdk/provider-utils`
 * 4.0.46 passe (`draft-7`, `io: "input"`, schémas réutilisés écrits en place). Le reste ne change
 * pas :
 * - la validation : la copie a la même définition, et le SDK la valide comme avant. Un appel
 *   invalide est refusé avant toute exécution (#251) ;
 * - ce que le SDK fait ensuite : il ferme chaque objet (`additionalProperties: false`), comme avant ;
 * - le schéma de l'outil lui-même, que le serveur lit ailleurs (`tool-search.ts`, la sélection) : seule
 *   la copie est remise au runtime.
 * Les descriptions sont celles que le serveur envoie déjà aux harnais distants (`copilot.ts`), par
 * le même zod. Seules les options diffèrent : `copilot.ts` écrit le schéma de sortie en draft
 * 2020-12, et un champ qui a une valeur par défaut y est requis.
 *
 * SEULEMENT UN SCHÉMA DE CE ZOD-CI. Un schéma écrit avec une autre copie de zod 4 (le `zod/v4` de
 * zod 3.25, par exemple) passe aussi `instanceof`, mais ses descriptions sont dans le registre de sa
 * copie, que ce zod-ci ne lit pas : il est laissé au SDK, comme avant. Une copie se reconnaît à
 * la version que chaque schéma porte (`_zod.version`, 4.0.0 pour le `zod/v4` de zod 3.25). Deux
 * chargements de la même version partagent le registre de `globalThis` : ils comptent pour un.
 *
 * POURQUOI PAS AUTREMENT.
 * - Un JSON Schema tout fait, remis au runtime : il l'enveloppe sans validation
 *   (`convertToolDefinitionsToVercelAITools`, `jsonSchema(…)` sans `validate`). Le SDK ne vérifierait
 *   plus les arguments, et un appel invalide s'exécuterait.
 * - Une seule version de zod : il faudrait imposer zod 4 au runtime, qui déclare `zod ^3.25`, et à
 *   tout ce qui en dépend. `bun.lock` et l'image changeraient, avec un risque dans le code d'un autre.
 *
 * Un schéma que zod 4.4 ne sait pas écrire (un type sans équivalent JSON) n'arrête pas l'outil : la
 * méthode ne rend rien, et le SDK le convertit comme avant, sans ses descriptions.
 */
export function decritParSonZod<T>(parameters: T): T {
  if (!(parameters instanceof z.ZodType) || !deCeZod(parameters))
    return parameters;
  const copie = parameters.clone();
  copie._zod.toJSONSchema = () => {
    try {
      return z.toJSONSchema(parameters, { target: "draft-7", io: "input" });
    } catch {
      return undefined;
    }
  };
  return copie as T;
}

/** Le schéma vient d'une copie de zod de la même version que celle-ci. */
function deCeZod(schema: z.ZodType): boolean {
  const { major, minor, patch } = schema._zod.version;
  const ici = z.core.version;
  return major === ici.major && minor === ici.minor && patch === ici.patch;
}

/** La configuration, chaque outil remis avec {@link decritParSonZod}. */
export function decritLesParametres(
  configuration: BuiltInAgentConfiguration,
): BuiltInAgentConfiguration {
  if ("factory" in configuration || !configuration.tools) return configuration;
  return {
    ...configuration,
    tools: configuration.tools.map((tool) => ({
      ...tool,
      parameters: decritParSonZod(tool.parameters),
    })),
  };
}
