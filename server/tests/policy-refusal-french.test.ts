// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  POLICY_NO_RULE_PERMITS,
  policyRefusalForPerson,
  readPolicyRefusal,
} from "@openbot/shared/policy-refusal";
import {
  evaluateActionPolicy,
  type PolicyContext,
} from "../src/computer/policy";

/**
 * Escouade (#37) : chaque refus que la politique du déploiement écrit se relit en français.
 *
 * Le serveur écrit la phrase anglaise pour le collègue IA ; la personne la voyait telle quelle dans
 * la carte « A lancé une commande » et le registre. Ce test passe par la vraie évaluation de la
 * politique, variante par variante : si une phrase change dans `policy.ts` sans passer par
 * `shared/policy-refusal.ts`, l'interface ne la reconnaît plus et ce test échoue.
 */

const ENGLISH = [
  "This deployment's policy",
  "does not allow that",
  "is blocked by the rule",
  "the command",
  "the file",
  " action on ",
  "No rule in",
];

function context(overrides: Partial<PolicyContext>): PolicyContext {
  return {
    tool: { name: "computer_click" },
    bot: { id: "bot" },
    actor: { id: "person" },
    page: { url: "https://example.com/", host: "example.com" },
    element: { ref: "", role: "", name: "", type: "" },
    key: "",
    file: { path: "", name: "", extension: "" },
    mcp: { server: "", tool: "", effect: "read" },
    ...overrides,
  };
}

function refused(rule: string, at: PolicyContext) {
  const decision = evaluateActionPolicy(
    { mode: "enforce", deny: [rule], allow: ["true"] },
    at,
  );
  expect(decision.allowed).toBe(false);
  return decision.reason;
}

const variants: [string, string, PolicyContext, string][] = [
  [
    "une commande",
    'intent == "run_command"',
    context({ tool: { name: "computer_run_command" }, command: "ls -la" }),
    'la commande `ls -la` est bloquée par la règle `intent == "run_command"`.',
  ],
  [
    "un outil d'un serveur MCP",
    'mcp.server == "notes"',
    context({
      tool: { name: "mcp__notes__search_notes" },
      page: { url: "", host: "" },
      mcp: { server: "notes", tool: "search_notes", effect: "read" },
    }),
    'l\'outil search_notes de notes est bloqué par la règle `mcp.server == "notes"`.',
  ],
  [
    "un fichier",
    'contains(file.path, "secrets")',
    context({
      tool: { name: "computer_write_file" },
      file: {
        path: "/workspace/secrets.env",
        name: "secrets.env",
        extension: "env",
      },
    }),
    "le fichier /workspace/secrets.env est bloqué par la règle",
  ],
  [
    "un élément d'une page",
    'element.name == "Submit order"',
    context({
      element: { ref: "e1", role: "button", name: "Submit order", type: "" },
    }),
    "l'élément « Submit order » sur example.com est bloqué par la règle",
  ],
  [
    "une action sur une page",
    'tool.name == "computer_click"',
    context({}),
    "l'action « cliquer » sur example.com est bloquée par la règle",
  ],
];

describe("un refus de la politique, relu en français", () => {
  for (const [what, rule, at, french] of variants) {
    test(`pour ${what}`, () => {
      const reason = refused(rule, at);
      expect(readPolicyRefusal(reason)).toBeDefined();
      const forPerson = policyRefusalForPerson(reason);
      expect(forPerson).toStartWith(
        "La politique de ce déploiement ne le permet pas : ",
      );
      expect(forPerson).toContain(french);
      for (const fragment of ENGLISH) expect(forPerson).not.toContain(fragment);
    });
  }

  test("quand aucune règle n'autorise l'action", () => {
    const decision = evaluateActionPolicy(
      { mode: "enforce", deny: [], allow: ['tool.name == "other"'] },
      context({}),
    );
    expect(decision.reason).toBe(POLICY_NO_RULE_PERMITS);
    const forPerson = policyRefusalForPerson(decision.reason);
    expect(forPerson).toContain("Aucune règle");
    for (const fragment of ENGLISH) expect(forPerson).not.toContain(fragment);
  });

  test("une phrase qui n'est pas un refus de la politique n'est pas touchée", () => {
    expect(policyRefusalForPerson("Sign-in pages are off limits.")).toBe(
      undefined,
    );
  });
});
