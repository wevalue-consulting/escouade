// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  POLICY_CONTROLS_UNCHECKED,
  POLICY_NO_RULE_PERMITS,
  POLICY_PERMITTED,
  POLICY_REFUSAL_ON_FOCUS,
  policyRefusalForPerson,
  policyRefusalOnFocus,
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
    // Une personne, comme tout contexte que la passerelle construit (voir computer-policy.test.ts).
    initiator: { kind: "person", id: "" },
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
    "un outil dont l'application porte un nom propre",
    'mcp.server == "Anne"',
    context({
      tool: { name: "mcp__Anne__lire" },
      page: { url: "", host: "" },
      mcp: { server: "Anne", tool: "lire", effect: "read" },
    }),
    "l'outil lire d'Anne est bloqué par la règle",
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

  test("une commande qui contient elle-même les mots de la règle est relue jusqu'à la vraie règle", () => {
    const rule = 'tool.name == "computer_run_command"';
    const reason = refused(
      rule,
      context({
        tool: { name: "computer_run_command" },
        command: "echo ' is blocked by the rule `x`'",
      }),
    );
    expect(readPolicyRefusal(reason)?.rule).toBe(rule);
    expect(policyRefusalForPerson(reason)).toContain(
      `la commande \`echo ' is blocked by the rule \`x\`'\` est bloquée par la règle \`${rule}\`.`,
    );
  });

  test("une phrase qui n'est pas un refus de la politique n'est pas touchée", () => {
    expect(policyRefusalForPerson("Sign-in pages are off limits.")).toBe(
      undefined,
    );
    // Escouade (#828) : la précision du focus seule n'en fait pas un.
    expect(
      policyRefusalForPerson(
        `Sign-in pages are off limits.${POLICY_REFUSAL_ON_FOCUS}`,
      ),
    ).toBe(undefined);
  });

  /*
   * Escouade (#828, revue de la PR 831) : le refus d'une touche sans ref jugée sur l'élément qui
   * avait le focus au dernier instantané porte une précision pour le collègue IA. La personne la lit
   * en français, après le refus, et la règle se relit toujours.
   */
  test("un refus jugé sur l'élément qui avait le focus, avec sa précision", () => {
    for (const [, rule, at, french] of [
      ...variants,
      [
        "aucune règle",
        "",
        context({}),
        "Aucune règle de la politique de ce déploiement n'autorise cette action",
      ] as const,
    ]) {
      const reason = rule
        ? refused(rule, at)
        : evaluateActionPolicy(
            { mode: "enforce", deny: [], allow: ['tool.name == "other"'] },
            at,
          ).reason;
      const onFocus = policyRefusalOnFocus(reason);
      expect(onFocus).toBe(`${reason}${POLICY_REFUSAL_ON_FOCUS}`);
      if (rule) expect(readPolicyRefusal(onFocus)?.rule).toBe(rule);
      const forPerson = policyRefusalForPerson(onFocus);
      expect(forPerson).toContain(french);
      // Escouade (#835, revue de la PR 833) : deux phrases simples.
      expect(forPerson).toEndWith(
        " La touche ne visait aucun élément. Elle a été jugée sur celui qui avait le focus quand le collègue IA a lu la page pour la dernière fois.",
      );
      for (const fragment of [...ENGLISH, "snapshot", "focus has moved"])
        expect(forPerson).not.toContain(fragment);
    }
  });
});

/**
 * Le texte rendu au collègue IA ne change pas : mot pour mot celui d'avant #37
 * (`server/src/computer/policy.ts` en d818a90). Le module partagé écrit la phrase et la relit : un
 * mot changé des deux côtés à la fois passerait le test français ci-dessus sans qu'on le voie. Ici,
 * chaque phrase est écrite en entier, à la main.
 */
describe("le texte rendu au collègue IA, mot pour mot", () => {
  const PREFIX = "This deployment's policy does not allow that: ";

  test("une commande", () => {
    expect(
      refused(
        'tool.name == "computer_run_command"',
        context({ tool: { name: "computer_run_command" }, command: "ls -la" }),
      ),
    ).toBe(
      `${PREFIX}the command \`ls -la\` is blocked by the rule \`tool.name == "computer_run_command"\`.`,
    );
  });

  test("un outil d'un serveur MCP", () => {
    expect(
      refused(
        'mcp.server == "notes"',
        context({
          tool: { name: "mcp__notes__search_notes" },
          page: { url: "", host: "" },
          mcp: { server: "notes", tool: "search_notes", effect: "read" },
        }),
      ),
    ).toBe(
      `${PREFIX}search_notes on notes is blocked by the rule \`mcp.server == "notes"\`.`,
    );
  });

  test("un fichier", () => {
    expect(
      refused(
        'contains(file.path, "secrets")',
        context({
          tool: { name: "computer_write_file" },
          file: {
            path: "/workspace/secrets.env",
            name: "secrets.env",
            extension: "env",
          },
        }),
      ),
    ).toBe(
      `${PREFIX}the file /workspace/secrets.env is blocked by the rule \`contains(file.path, "secrets")\`.`,
    );
  });

  test("un élément d'une page", () => {
    expect(
      refused(
        'element.name == "Submit order"',
        context({
          element: {
            ref: "e1",
            role: "button",
            name: "Submit order",
            type: "",
          },
        }),
      ),
    ).toBe(
      `${PREFIX}“Submit order” on example.com is blocked by the rule \`element.name == "Submit order"\`.`,
    );
  });

  test("une action sur une page", () => {
    expect(refused('tool.name == "computer_click"', context({}))).toBe(
      `${PREFIX}a click action on example.com is blocked by the rule \`tool.name == "computer_click"\`.`,
    );
  });

  test("les trois raisons fixes", () => {
    expect(POLICY_NO_RULE_PERMITS).toBe(
      "No rule in this deployment's policy permits that action, so it was refused. An administrator can add one.",
    );
    expect(POLICY_CONTROLS_UNCHECKED).toBe(
      "This deployment's enterprise controls could not be checked, so the action was refused.",
    );
    expect(POLICY_PERMITTED).toBe("Permitted by policy.");
    const permitted = evaluateActionPolicy(
      { mode: "enforce", deny: [], allow: ["true"] },
      context({}),
    );
    expect(permitted.allowed).toBe(true);
    expect(permitted.reason).toBe("Permitted by policy.");
  });
});
