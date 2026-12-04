// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { parse } from "cel-js";
import type { ActionPolicy, PolicyContext } from "./policy";

/**
 * Escouade (#23) : les outils de l'ordinateur que la politique d'action refuse sans condition, pour
 * ne plus les proposer au modèle.
 *
 * Avec `deny: ["intent == \"run_command\""]`, l'exécution d'une commande est bien refusée, mais
 * `computer_run_command` restait dans la liste envoyée au modèle : un tour perdu sur une action
 * vouée au refus, une carte « Non exécuté » qui inquiète la personne, une page piégée qui peut y
 * pousser le modèle, et les jetons du schéma payés à chaque appel.
 *
 * Ce module ne décide rien : le refus à l'exécution (`evaluateActionPolicy`) reste la garantie. Il
 * retire seulement ce qui serait refusé quoi qu'il arrive. Pour cela il ne reconnaît qu'une forme,
 * sûre par construction : une règle `deny`, en mode `enforce`, faite uniquement de comparaisons
 * `intent == "<intention>"` reliées par `||` (dans un sens ou dans l'autre, avec ou sans
 * parenthèses). Toute autre règle peut dépendre de la page, du collègue IA, de qui a lancé le tour :
 * elle laisse l'outil proposé. En mode `dry-run`, rien n'est refusé, donc rien n'est retiré.
 *
 * Un outil n'est retiré que s'il ne produit jamais qu'une intention (`intentOf` dans gateway.ts) :
 * `computer_type` et `computer_key` donnent `type` ou `activate` selon la touche, et restent.
 */
export const TOOLS_BY_INTENT: Partial<
  Record<NonNullable<PolicyContext["intent"]>, readonly string[]>
> = {
  activate: ["computer_click"],
  navigate: ["computer_navigate"],
  read: [
    "computer_read",
    "computer_snapshot",
    "computer_screenshot",
    "computer_scroll",
  ],
  read_file: ["computer_read_file"],
  download_file: ["computer_download_file"],
  write_file: ["computer_write_file"],
  list_files: ["computer_list_files"],
  run_command: ["computer_run_command"],
};

type Token = { image: string; startOffset: number };

/** Les jetons d'une règle analysée, dans l'ordre du texte. */
function tokensOf(node: unknown, into: Token[] = []): Token[] {
  if (!node || typeof node !== "object") return into;
  const record = node as Record<string, unknown>;
  if (
    typeof record.image === "string" &&
    typeof record.startOffset === "number"
  ) {
    into.push({ image: record.image, startOffset: record.startOffset });
    return into;
  }
  const children = record.children as Record<string, unknown[]> | undefined;
  for (const list of Object.values(children ?? {}))
    for (const child of list) tokensOf(child, into);
  return into;
}

/** Le texte d'une chaîne littérale simple, ou undefined si ce n'en est pas une. */
function literal(image: string): string | undefined {
  const match = /^(["'])([a-z_]+)\1$/.exec(image);
  return match?.[2];
}

/**
 * Les intentions qu'une règle refuse sans condition, ou une liste vide si elle dépend d'autre chose.
 */
export function intentsRefusedBy(rule: string): string[] {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(rule);
  } catch {
    return [];
  }
  if (!parsed.isSuccess) return [];
  const tokens = tokensOf(parsed.cst)
    .sort((a, b) => a.startOffset - b.startOffset)
    .map((token) => token.image)
    .filter((image) => image !== "(" && image !== ")");
  // Des groupes `intent == "x"` (ou `"x" == intent`), séparés par `||`, et rien d'autre.
  const intents: string[] = [];
  for (let index = 0; index < tokens.length; index += 4) {
    const [left, operator, right] = tokens.slice(index, index + 3);
    if (operator !== "==") return [];
    const value =
      left === "intent"
        ? literal(right ?? "")
        : right === "intent"
          ? literal(left ?? "")
          : undefined;
    if (!value) return [];
    intents.push(value);
    const next = tokens[index + 3];
    if (next !== undefined && next !== "||") return [];
    if (next === "||" && index + 4 >= tokens.length) return [];
  }
  return intents;
}

/** Les outils de l'ordinateur que cette politique refuse quoi qu'il arrive. */
export function toolsRefusedOutright(
  policy: ActionPolicy | null | undefined,
): Set<string> {
  const refused = new Set<string>();
  if (policy?.mode !== "enforce") return refused;
  for (const rule of policy.deny) {
    for (const intent of intentsRefusedBy(rule)) {
      for (const tool of TOOLS_BY_INTENT[
        intent as keyof typeof TOOLS_BY_INTENT
      ] ?? [])
        refused.add(tool);
    }
  }
  return refused;
}

/**
 * La politique en vigueur, telle que le serveur l'applique (`policyStore.get()` dans index.ts).
 * Absente dans un test ou un script : rien n'est retiré.
 */
let currentPolicy: (() => ActionPolicy | undefined) | null = null;

export function setActionPolicySource(
  source: (() => ActionPolicy | undefined) | null,
): void {
  currentPolicy = source;
}

/** Les outils à ne pas proposer au modèle, d'après la politique en vigueur maintenant. */
export function computerToolsRefusedOutright(): Set<string> {
  try {
    return toolsRefusedOutright(currentPolicy?.());
  } catch {
    // Ne rien retirer est sûr : le refus à l'exécution tient toujours.
    return new Set();
  }
}
