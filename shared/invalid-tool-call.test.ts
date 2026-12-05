// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  INVALID_CALL_NOTE,
  invalidToolCall,
  invalidToolCallForModel,
  invalidToolCallForPerson,
} from "./invalid-tool-call";

/**
 * Escouade (#251) : la formulation du runtime pour un appel refusé par la validation des entrées, et
 * ce que chacun de ses deux lecteurs en reçoit. Le parcours complet, avec le vrai runtime, est dans
 * `toolkit/tests/invalid-calls.test.ts` et `app/tests/invalid-tool-call-step.test.tsx`.
 */

const issues = (list: unknown[]) => JSON.stringify(list, null, 2);
const refused = (tool: string, value: unknown, list: unknown[]) =>
  `Invalid input for tool ${tool}: Type validation failed: Value: ${JSON.stringify(value)}.\nError message: ${issues(list)}`;

const TYPE = refused("mcp__grist__add_records", { table: 3 }, [
  {
    expected: "string",
    code: "invalid_type",
    path: ["table"],
    message: "Invalid input: expected string, received number",
  },
]);

describe("invalidToolCall", () => {
  test("reads the tool and each field, with or without the runtime's `Error: `", () => {
    for (const text of [TYPE, `Error: ${TYPE}`, `  Error: ${TYPE}\n`])
      expect(invalidToolCall(text)).toEqual({
        toolName: "mcp__grist__add_records",
        detail: TYPE,
        fields: [
          {
            path: ["table"],
            message: "Invalid input: expected string, received number",
          },
        ],
      });
  });

  test("arguments that are not JSON, or a validator that gives no fields, are still a refused call", () => {
    const parse =
      "Invalid input for tool web_search: JSON parsing failed: Text: {.\nError message: JSON Parse error: Unexpected EOF";
    const browser =
      'Invalid input for tool showBarChart: Type validation failed: Value: {"x":1}.\nError message: Invalid arguments for tool showBarChart';
    expect(invalidToolCall(parse)).toEqual({
      toolName: "web_search",
      detail: parse,
      fields: [],
    });
    expect(invalidToolCall(browser)?.fields).toEqual([]);
  });

  test("anything else is not", () => {
    for (const text of [
      "Error: the page did not load.",
      "Error: Model tried to call unavailable tool 'web_search'. Available tools: a, b.",
      "The vendor reported an error: Invalid input for tool x: nope",
      "",
    ])
      expect(invalidToolCall(text)).toBeUndefined();
  });
});

describe("invalidToolCallForModel", () => {
  test("keeps the runtime's text whole, then says what to fix", () => {
    const told = invalidToolCallForModel(`Error: ${TYPE}`);
    expect(told).toBe(
      [
        `Error: ${TYPE}`,
        "",
        INVALID_CALL_NOTE,
        "What to fix:",
        "- `table`: Invalid input: expected string, received number",
        "Correct the arguments against the tool's input schema and call the tool again.",
      ].join("\n"),
    );
    // Read back on the next run, it is not explained twice.
    expect(invalidToolCallForModel(told ?? "")).toBeUndefined();
    expect(invalidToolCallForModel("Created.")).toBeUndefined();
  });

  test("a key refused where it is says where the schema has it, variants included", () => {
    const text = refused(
      "mcp__notion__notion-create-pages",
      { pages: [{ parent: {} }], icon: "x" },
      [
        {
          code: "unrecognized_keys",
          keys: ["parent"],
          path: ["pages", 0],
          message: 'Unrecognized key: "parent"',
        },
        {
          code: "unrecognized_keys",
          keys: ["icon"],
          path: [],
          message: 'Unrecognized key: "icon"',
        },
      ],
    );
    const schema = {
      type: "object",
      properties: {
        parent: { anyOf: [{ type: "object" }, { type: "string" }] },
        pages: {
          type: "array",
          items: {
            anyOf: [
              { type: "object", properties: { content: { type: "string" } } },
              {
                type: "object",
                properties: { template: { type: "string" } },
              },
            ],
          },
        },
      },
    };
    const told = invalidToolCallForModel(text, schema) ?? "";
    expect(told).toContain(
      '- `pages[0]`: "parent" is not accepted at this position. The tool\'s input schema declares "parent" at the top level of the arguments.',
    );
    expect(told).toContain(
      '- the top level of the arguments: "icon" is not accepted at this position. The tool\'s input schema does not declare "icon" anywhere.',
    );
    // Without the schema, the field is still named.
    expect(invalidToolCallForModel(text)).toContain(
      '- `pages[0]`: "parent" is not accepted at this position.\n',
    );
  });
});

/**
 * Les renvois du schéma (revue de la PR 261). Un schéma récursif arrive au fournisseur avec ses
 * `$ref` : ne pas les suivre faisait dire au modèle qu'une clé n'était déclarée nulle part alors
 * qu'elle l'était, la fausse conclusion même de #251.
 */
describe("a key looked up through the schema's references", () => {
  const TEXT_AT_TOP = refused("mcp__x__create", { blocks: [], text: "x" }, [
    {
      code: "unrecognized_keys",
      keys: ["text"],
      path: [],
      message: 'Unrecognized key: "text"',
    },
  ]);
  const BLOCK = {
    type: "object",
    properties: {
      text: { type: "string" },
      children: { type: "array", items: { $ref: "#/$defs/Block" } },
    },
    additionalProperties: false,
  };
  const ROOT =
    '- the top level of the arguments: "text" is not accepted at this position.';

  test("a local reference is followed, under $defs as under definitions", () => {
    for (const [defs, ref] of [
      ["$defs", "#/$defs/Block"],
      ["definitions", "#/definitions/Block"],
    ] as const) {
      const schema = {
        type: "object",
        properties: { blocks: { type: "array", items: { $ref: ref } } },
        additionalProperties: false,
        [defs]: {
          Block: {
            type: "object",
            properties: { text: { type: "string" } },
            additionalProperties: false,
          },
        },
      };
      expect(invalidToolCallForModel(TEXT_AT_TOP, schema)).toContain(
        `${ROOT} The tool's input schema declares "text" in \`blocks[]\`.`,
      );
    }
  });

  test("a recursive reference is followed once, and the walk ends", () => {
    const schema = {
      type: "object",
      properties: {
        blocks: { type: "array", items: { $ref: "#/$defs/Block" } },
      },
      additionalProperties: false,
      $defs: { Block: BLOCK },
    };
    const told = invalidToolCallForModel(TEXT_AT_TOP, schema) ?? "";
    expect(told).toContain(
      `${ROOT} The tool's input schema declares "text" in \`blocks[]\`.`,
    );
    expect(told).not.toContain("anywhere");
    // The whole document as its own root: `#` itself.
    const self = {
      type: "object",
      properties: {
        label: { type: "string" },
        children: { type: "array", items: { $ref: "#" } },
      },
      additionalProperties: false,
    };
    expect(invalidToolCallForModel(TEXT_AT_TOP, self)).toContain(
      `${ROOT} The tool's input schema does not declare "text" anywhere.\n`,
    );
  });

  test("a reference that cannot be followed never lets it say the key is nowhere", () => {
    for (const ref of [
      "https://example.org/block.json",
      "#Block",
      "#/$defs/Missing",
    ]) {
      const schema = {
        type: "object",
        properties: { blocks: { type: "array", items: { $ref: ref } } },
        additionalProperties: false,
      };
      const told = invalidToolCallForModel(TEXT_AT_TOP, schema) ?? "";
      expect(told).toContain(`${ROOT}\n`);
      expect(told).not.toContain("anywhere");
    }
    // Nor does a part of the schema it does not read, nor an open object.
    for (const unread of [
      { patternProperties: { "^x": { type: "string" } } },
      { additionalProperties: { type: "string" } },
    ]) {
      const told =
        invalidToolCallForModel(TEXT_AT_TOP, {
          type: "object",
          properties: {
            blocks: { type: "array", items: { type: "object", ...unread } },
          },
        }) ?? "";
      expect(told).not.toContain("anywhere");
    }
  });
});

describe("invalidToolCallForPerson", () => {
  test("a sentence in each language, and the runtime's text to fold beneath it", () => {
    expect(invalidToolCallForPerson(`Error: ${TYPE}`, "fr")).toEqual({
      sentence:
        "L'appel à l'outil était mal formé ; le collègue IA corrige et réessaie.",
      detail: TYPE,
    });
    expect(invalidToolCallForPerson(TYPE)?.sentence).toBe(
      "The tool call was malformed; the Bot fixes it and tries again.",
    );
    expect(invalidToolCallForPerson("Created.", "fr")).toBeUndefined();
  });
});
