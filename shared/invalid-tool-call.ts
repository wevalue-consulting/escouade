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
 * - le modèle lisait le même texte, sans rien qui lui dise que l'option existe peut-être à un autre
 *   niveau des arguments, et il en a conclu qu'elle n'existait pas.
 *
 * Ce fichier connaît la formulation du runtime, et elle seule : `InvalidToolInputError` du SDK d'IA
 * (`Invalid input for tool <outil>: <cause>`), que CopilotKit renvoie précédée de `Error: `. Les deux
 * lecteurs en tirent chacun leur texte :
 *
 * - {@link invalidToolCallForModel} garde le texte exact et y ajoute, en anglais comme tout ce que
 *   lit le modèle, chaque champ en cause et sa position (`toolkit/src/copilotkit/invalid-calls.ts`) ;
 * - {@link invalidToolCallForPerson} donne une phrase pour la personne, dans sa langue, avec le
 *   détail technique à part pour qu'il reste replié. L'interface la lit par
 *   `app/src/lib/i18n/server-words.ts`, jamais directement (spec 11 : un texte du modèle montré à la
 *   personne passe par une variante pour la personne, jamais tel quel).
 *
 * La validation elle-même ne change pas : ce fichier ne fait que dire autrement ce qu'elle a refusé.
 *
 * LE SCHÉMA N'EST PAS LU. Une première version cherchait dans le schéma d'entrée de l'outil où une
 * clé refusée était déclarée. Le schéma vient d'un serveur distant, que d'autres contrôlent : suivre
 * ses renvois coûtait, sur un schéma permis par les fournisseurs, des secondes de calcul synchrone
 * dans le serveur à chaque appel du modèle, et chaque construction non lue risquait de faire dire
 * « nulle part » à tort (revues de la PR 261). La note dit donc le champ refusé, sa position, et qu'il
 * peut appartenir à un autre niveau ; le modèle a le schéma sous les yeux, dans la définition de
 * l'outil. Rien ici ne dépend de la taille du schéma : seulement du texte du runtime, borné ci-dessous.
 */

/** Ce que le runtime écrit d'un appel refusé par la validation, `Error: ` compris ou non. */
const WORDING = /^(?:Error: )?(Invalid input for tool ([^\s:]+): [\s\S]+)$/;

/** Ce qui sépare, dans la cause, la valeur refusée des problèmes relevés (`TypeValidationError`). */
const ISSUES_AFTER = "\nError message: ";

/** Au plus autant de champs dits pour un appel, et de clés pour un champ. */
const MOST_FIELDS = 10;
const MOST_KEYS = 5;

/** Au plus autant de caractères pour un nom (clé, étape d'un chemin) et pour un message. */
const LONGEST_NAME = 64;
const LONGEST_MESSAGE = 200;

/** Au plus autant d'étapes dites dans un chemin. */
const DEEPEST_PATH = 12;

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
 * l'ajouter deux fois : un texte qui la porte déjà est laissé tel quel.
 */
export const INVALID_CALL_NOTE =
  "This call was not run, so nothing was done: its arguments did not pass the check against the tool's input schema. This is a mistake in the call, and is not by itself a sign that the tool lacks the option.";

/**
 * Le texte du runtime, suivi de ce qu'il faut corriger, pour le modèle : chaque champ en cause et
 * sa position, et, pour une clé refusée là où elle est, qu'elle peut appartenir à un autre niveau.
 * Undefined pour tout autre texte, pour un texte qui porte déjà la note, et pour le refus d'un autre
 * outil que `toolName`, celui du résultat : un outil qui relaie l'erreur d'un autre a, lui, tourné.
 *
 * La note dit que rien n'a été fait : l'appelant ne la demande que pour un appel dont il sait qu'il
 * n'a pas commencé (`toolkit/src/copilotkit/invalid-calls.ts`), le texte seul ne le disant pas.
 *
 * Le texte du runtime reste en entier, en tête : c'est le détail exact de la validation. Ce qui est
 * ajouté est borné et neutralisé : les noms viennent des arguments du modèle et les messages de la
 * validation, et aucun ne peut écrire sa propre ligne dans la note.
 */
export function invalidToolCallForModel(
  text: string,
  toolName: string,
): string | undefined {
  if (text.includes(INVALID_CALL_NOTE)) return undefined;
  const call = invalidToolCall(text);
  if (!call || call.toolName !== toolName) return undefined;
  const lines = call.fields
    .slice(0, MOST_FIELDS)
    .flatMap((field) => fieldLines(field).map((line) => `- ${line}`));
  const more =
    call.fields.length > MOST_FIELDS
      ? [`- … and ${call.fields.length - MOST_FIELDS} more.`]
      : [];
  return [
    text,
    "",
    INVALID_CALL_NOTE,
    ...(lines.length ? ["What to fix:", ...lines, ...more] : []),
    "Correct the arguments against the tool's input schema and call the tool again.",
  ].join("\n");
}

function fieldLines(field: InvalidField): string[] {
  const where =
    field.path.length === 0
      ? "the top level of the arguments"
      : `\`${pathText(field.path)}\``;
  if (!field.keys?.length) return [`${where}: ${oneLine(field.message)}`];
  const keys = field.keys
    .slice(0, MOST_KEYS)
    .map(
      (key) =>
        `${where}: ${quoted(key)} is not accepted at this position. It may belong at another level of the arguments: check where the tool's input schema declares it.`,
    );
  return field.keys.length > MOST_KEYS
    ? [
        ...keys,
        `${where}: ${field.keys.length - MOST_KEYS} more keys are not accepted at this position.`,
      ]
    : keys;
}

/**
 * Un nom entre guillemets, échappé comme en JSON, coupé à {@link LONGEST_NAME} caractères. En plus de
 * ce qu'échappe `JSON.stringify`, sont écrits `\uXXXX` : l'apostrophe inverse, les caractères de
 * contrôle qu'il laisse passer (U+007F, U+0085 et les autres C1) et les séparateurs de ligne et de
 * paragraphe (U+2028, U+2029). Un nom tient ainsi sur sa ligne, comme un message ({@link oneLine}).
 */
function quoted(name: string): string {
  return JSON.stringify(cut(name, LONGEST_NAME)).replace(
    /[\p{Cc}\p{Zl}\p{Zp}`]/gu,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function cut(text: string, most: number): string {
  return text.length > most ? `${text.slice(0, most)}…` : text;
}

/** Un message sur une seule ligne, sans apostrophe inverse, coupé à {@link LONGEST_MESSAGE}. */
function oneLine(message: string): string {
  return cut(
    message
      // Control characters, and the line and paragraph separators.
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
      .replace(/`/g, "'")
      .trim(),
    LONGEST_MESSAGE,
  );
}

/**
 * `["pages", 0, "content"]` écrit `pages[0].content`. Une étape qui n'est pas un nom simple est
 * écrite entre crochets, échappée par {@link quoted} ; au-delà de {@link DEEPEST_PATH} étapes, le
 * chemin est coupé.
 */
function pathText(path: (string | number)[]): string {
  const shown = path
    .slice(0, DEEPEST_PATH)
    .map((step, index) =>
      typeof step === "number"
        ? `[${step}]`
        : /^[A-Za-z_$][\w$-]{0,63}$/.test(step)
          ? index === 0
            ? step
            : `.${step}`
          : `[${quoted(step)}]`,
    );
  return `${shown.join("")}${path.length > DEEPEST_PATH ? "…" : ""}`;
}

/** Ce que lit la personne, dans chaque langue de l'interface. */
const FOR_PERSON: Readonly<Record<OutcomeLanguage, string>> = {
  en: "The tool call was malformed; the Bot fixes it and tries again.",
  fr: "L'appel à l'outil était mal formé ; le collègue IA corrige et réessaie.",
};

/**
 * Ce que lit la personne d'un appel refusé par la validation : une phrase dans sa langue, et le
 * texte exact du runtime à part, pour un détail replié. Undefined pour tout autre texte, et, quand
 * l'outil de l'étape est connu (`toolName`), pour le refus d'un autre outil, qu'il aurait relayé.
 */
export function invalidToolCallForPerson(
  text: string,
  language: OutcomeLanguage = "en",
  toolName?: string,
): { sentence: string; detail: string } | undefined {
  const call = invalidToolCall(text);
  if (!call || (toolName !== undefined && call.toolName !== toolName))
    return undefined;
  return { sentence: FOR_PERSON[language], detail: call.detail };
}
