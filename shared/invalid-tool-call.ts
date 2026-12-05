// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { OutcomeLanguage } from "./approval-outcomes";

/**
 * Escouade (#251) : un appel d'outil que la validation des entrées a refusé avant toute exécution.
 *
 * Le modèle écrit les arguments d'un appel ; le runtime (le SDK d'IA, sous le `BuiltInAgent` de
 * CopilotKit) les confronte au schéma d'entrée de l'outil avant d'exécuter quoi que ce soit. Un
 * argument mal placé (`parent` dans chaque page au lieu du niveau de l'appel, relevé avec l'outil
 * `notion-create-pages` d'une application distante) fait refuser l'appel : rien ne s'exécute, et
 * c'est sain. Mais le refus revenait tel que le runtime l'écrit, aux deux lecteurs :
 *
 * - la personne lisait `Error: Invalid input for tool mcp__notion__notion-create-pages: Type
 *   validation failed: …`, brut et en anglais ;
 * - le modèle lisait le même texte, sans rien qui lui dise que l'option existe peut-être ailleurs
 *   dans le schéma, et il en a conclu qu'elle n'existait pas.
 *
 * Ce fichier connaît la formulation du runtime, et elle seule : `InvalidToolInputError` du SDK d'IA
 * (`Invalid input for tool <outil>: <cause>`), que CopilotKit renvoie précédée de `Error: `. Les deux
 * lecteurs en tirent chacun leur texte :
 *
 * - {@link invalidToolCallForModel} garde le texte exact et y ajoute, en anglais comme tout ce que
 *   lit le modèle, les champs en cause et où le schéma les déclare (`toolkit/src/copilotkit/invalid-calls.ts`) ;
 * - {@link invalidToolCallForPerson} donne une phrase pour la personne, dans sa langue, avec le
 *   détail technique à part pour qu'il reste replié. L'interface la lit par
 *   `app/src/lib/i18n/server-words.ts`, jamais directement (spec 11 : un texte du modèle montré à la
 *   personne passe par une variante pour la personne, jamais tel quel).
 *
 * La validation elle-même ne change pas : ce fichier ne fait que dire autrement ce qu'elle a refusé.
 */

/** Ce que le runtime écrit d'un appel refusé par la validation, `Error: ` compris ou non. */
const WORDING = /^(?:Error: )?(Invalid input for tool ([^\s:]+): [\s\S]+)$/;

/** Ce qui sépare, dans la cause, la valeur refusée des problèmes relevés (`TypeValidationError`). */
const ISSUES_AFTER = "\nError message: ";

/** Un problème relevé par la validation, tel que zod le rend. */
export type InvalidField = {
  /** Où, dans les arguments : `["pages", 0]` ; vide pour le niveau de l'appel. */
  path: (string | number)[];
  /** Le message de zod, en anglais (`Unrecognized key: "parent"`). */
  message: string;
  /** Pour une clé que le schéma n'accepte pas à cet endroit : la ou les clés en cause. */
  keys?: string[];
};

/** Un appel refusé par la validation des entrées, lu dans le texte du runtime. */
export type InvalidToolCall = {
  /** L'outil appelé, sous le nom offert au modèle. */
  toolName: string;
  /** Le texte exact du runtime, sans le `Error: ` que CopilotKit met devant. */
  detail: string;
  /** Les champs en cause. Vide quand la cause ne les donne pas (JSON illisible, autre validateur). */
  fields: InvalidField[];
};

/** L'appel refusé que dit ce texte, ou undefined pour tout autre texte. */
export function invalidToolCall(text: string): InvalidToolCall | undefined {
  const match = text.trim().match(WORDING);
  if (!match) return undefined;
  const [, detail = "", toolName = ""] = match;
  return { toolName, detail, fields: fieldsOf(detail) };
}

function fieldsOf(detail: string): InvalidField[] {
  const start = detail.indexOf(ISSUES_AFTER);
  if (start === -1) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail.slice(start + ISSUES_AFTER.length));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((issue): InvalidField[] => {
    if (!issue || typeof issue !== "object") return [];
    const { path, message, keys } = issue as Record<string, unknown>;
    if (typeof message !== "string" || !Array.isArray(path)) return [];
    const steps = path.filter(
      (step): step is string | number =>
        typeof step === "string" || typeof step === "number",
    );
    const named = Array.isArray(keys)
      ? keys.filter((key): key is string => typeof key === "string")
      : [];
    return [{ path: steps, message, ...(named.length ? { keys: named } : {}) }];
  });
}

/**
 * La première ligne de ce que le modèle lit en plus du texte du runtime. Elle sert aussi à ne pas
 * l'ajouter deux fois : le texte relu d'une conversation enregistrée repasse par ici à chaque tour.
 */
export const INVALID_CALL_NOTE =
  "This call was not run, so nothing was done: its arguments did not pass the check against the tool's input schema. This is a mistake in the call, not a sign that the tool lacks the option.";

/** Au plus autant d'endroits nommés pour une clé, et de champs pour un appel. */
const MOST_PLACES = 3;
const MOST_FIELDS = 10;

/**
 * Le texte du runtime, suivi de ce qu'il faut corriger, pour le modèle : chaque champ en cause, et,
 * pour une clé refusée là où elle est, les endroits où le schéma d'entrée de l'outil la déclare.
 * Undefined pour tout autre texte, et pour un texte qui porte déjà la note.
 *
 * Le texte du runtime reste en entier, en tête : c'est le détail exact de la validation.
 */
export function invalidToolCallForModel(
  text: string,
  inputSchema?: unknown,
): string | undefined {
  if (text.includes(INVALID_CALL_NOTE)) return undefined;
  const call = invalidToolCall(text);
  if (!call) return undefined;
  const lines = call.fields
    .slice(0, MOST_FIELDS)
    .map((field) => `- ${fieldLine(field, inputSchema)}`);
  return [
    text,
    "",
    INVALID_CALL_NOTE,
    ...(lines.length ? ["What to fix:", ...lines] : []),
    "Correct the arguments against the tool's input schema and call the tool again.",
  ].join("\n");
}

function fieldLine(field: InvalidField, inputSchema: unknown): string {
  const where =
    field.path.length === 0
      ? "the top level of the arguments"
      : `\`${pathText(field.path)}\``;
  if (!field.keys?.length) return `${where}: ${field.message}`;
  return field.keys
    .map((key) => {
      const refused = `${where}: "${key}" is not accepted at this position.`;
      if (inputSchema === undefined) return refused;
      const here = schemaPath(field.path);
      const places = declaredAt(inputSchema, key).filter(
        (place) => place !== here,
      );
      if (places.length === 0)
        return `${refused} The tool's input schema does not declare "${key}" anywhere else.`;
      return `${refused} The tool's input schema declares "${key}" ${places
        .map(placeText)
        .join(" and ")}.`;
    })
    .join("\n- ");
}

/** `["pages", 0, "content"]` écrit `pages[0].content`. */
function pathText(path: (string | number)[]): string {
  return path
    .map((step, index) =>
      typeof step === "number" ? `[${step}]` : index === 0 ? step : `.${step}`,
    )
    .join("");
}

/** Le même endroit dans le schéma : tout élément d'une liste est `[]`. `pages[]`, ou "" en tête. */
function schemaPath(path: (string | number)[]): string {
  return pathText(path).replace(/\[\d+\]/g, "[]");
}

function placeText(place: string): string {
  return place === "" ? "at the top level of the arguments" : `in \`${place}\``;
}

/**
 * Les endroits du schéma d'entrée où `key` est une propriété déclarée : "" pour le niveau de
 * l'appel, `pages[]` pour chaque élément de `pages`. Les variantes (`anyOf`, `oneOf`, `allOf`) sont
 * lues au même endroit ; les renvois (`$ref`) ne sont pas suivis.
 */
function declaredAt(schema: unknown, key: string): string[] {
  const found = new Set<string>();
  const walk = (node: unknown, place: string, depth: number) => {
    if (found.size >= MOST_PLACES || depth > 8) return;
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const { properties, items, anyOf, oneOf, allOf } = node as Record<
      string,
      unknown
    >;
    if (properties && typeof properties === "object") {
      if (Object.hasOwn(properties, key)) found.add(place);
      for (const [name, child] of Object.entries(properties))
        walk(child, place === "" ? name : `${place}.${name}`, depth + 1);
    }
    for (const child of Array.isArray(items) ? items : [items])
      walk(child, `${place}[]`, depth + 1);
    for (const variants of [anyOf, oneOf, allOf])
      if (Array.isArray(variants))
        for (const variant of variants) walk(variant, place, depth + 1);
  };
  walk(schema, "", 0);
  return [...found];
}

/** Ce que lit la personne, dans chaque langue de l'interface. */
const FOR_PERSON: Readonly<Record<OutcomeLanguage, string>> = {
  en: "The tool call was malformed; the Bot fixes it and tries again.",
  fr: "L'appel à l'outil était mal formé ; le collègue IA corrige et réessaie.",
};

/**
 * Ce que lit la personne d'un appel refusé par la validation : une phrase dans sa langue, et le
 * texte exact du runtime à part, pour un détail replié. Undefined pour tout autre texte.
 */
export function invalidToolCallForPerson(
  text: string,
  language: OutcomeLanguage = "en",
): { sentence: string; detail: string } | undefined {
  const call = invalidToolCall(text);
  return call
    ? { sentence: FOR_PERSON[language], detail: call.detail }
    : undefined;
}
