// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import {
  INVALID_CALL_NOTE,
  invalidToolCall,
  invalidToolCallForPerson,
} from "@openbot/shared/invalid-tool-call";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import { parametersFor } from "../src/granted-tool";

/**
 * Escouade (#251) : un appel d'outil d'une application distante, refusé par la validation des
 * entrées avant toute exécution.
 *
 * Relevé avec `notion-create-pages` : le modèle a placé `parent` dans chaque page au lieu du niveau
 * de l'appel. La validation l'a refusé, et c'est sain. Mais le modèle a lu l'erreur brute et en a
 * conclu que l'outil n'acceptait pas de page parente. Ces tests font tourner le vrai agent, avec un
 * modèle scripté, et vérifient les trois choses : rien ne s'exécute ; le modèle reçoit le détail
 * exact, le champ en cause et où le schéma le déclare ; la personne reçoit une phrase dans sa langue.
 */

const TOOL = "mcp__notion__notion-create-pages";

/** Le schéma de l'outil, réduit à ce qui compte : `parent` au niveau de l'appel, pas dans une page. */
const SCHEMA = {
  type: "object",
  properties: {
    parent: {
      type: "object",
      properties: { page_id: { type: "string" } },
      additionalProperties: false,
    },
    pages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          properties: { type: "object" },
          content: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
  required: ["pages"],
  additionalProperties: false,
};

const MISPLACED = JSON.stringify({
  pages: [
    {
      parent: { page_id: "page-parente" },
      properties: { title: "Compte rendu" },
    },
  ],
});

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Part = Record<string, unknown>;
const words = (text: string): Part[] => [
  { type: "text-start", id: "0" },
  { type: "text-delta", id: "0", delta: text },
  { type: "text-end", id: "0" },
];

/** A model that answers its steps with these parts, in order, and keeps every prompt it was sent. */
function scripted(steps: Part[][], prompts: unknown[][], sent: unknown[][]) {
  let step = 0;
  return {
    specificationVersion: "v3" as const,
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Only streamed here.");
    },
    doStream: async (options: { prompt: unknown[]; tools?: unknown[] }) => {
      prompts.push(options.prompt);
      sent.push(options.tools ?? []);
      const parts = [
        { type: "stream-start", warnings: [] },
        ...(steps[step] ?? words("Done.")),
        {
          type: "finish",
          finishReason: (steps[step] ?? []).some(
            (part) => part.type === "tool-call",
          )
            ? { unified: "tool-calls", raw: "tool_use" }
            : { unified: "stop", raw: "end_turn" },
          usage,
        },
      ];
      step += 1;
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

async function run(
  steps: Part[][],
  history: Message[],
  tool: { name: string; schema: unknown } = { name: TOOL, schema: SCHEMA },
) {
  const prompts: unknown[][] = [];
  const sent: unknown[][] = [];
  const executed: unknown[] = [];
  const agent = new BuiltInAgentWithSaneHistory(
    {
      model: scripted(steps, prompts, sent) as never,
      prompt: "Write pages in Notion.",
      maxSteps: 5,
      tools: [
        {
          name: tool.name,
          description: "Create pages in Notion.",
          parameters: parametersFor(tool.schema as never),
          execute: async (args: unknown) => {
            executed.push(args);
            return "Created.";
          },
        },
      ],
    } as BuiltInAgentConfiguration,
    { observe: (stream) => stream },
  );
  agent.threadId = "thread";
  agent.setMessages(history);
  await agent.runAgent({});
  return { messages: agent.messages, prompts, sent, executed };
}

type ToolResult = {
  type: string;
  toolName?: string;
  output?: { type: string; value: unknown };
};

/** What the model was sent back as tool results, in this prompt. */
function toolResults(prompt: unknown[]): ToolResult[] {
  return (prompt as { role: string; content: ToolResult[] | string }[])
    .filter((message) => message.role === "tool")
    .flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.filter((part) => part.type === "tool-result")
        : [],
    );
}

const ASK: Message = {
  id: "ask",
  role: "user",
  content: "Crée la page « Compte rendu » sous la page parente.",
};

test("a misplaced argument is refused before it runs, and the model is told which field and where it belongs", async () => {
  const { messages, prompts, executed } = await run(
    [
      [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: TOOL,
          input: MISPLACED,
        },
      ],
      words("Je corrige l'appel."),
    ],
    [ASK],
  );

  // Nothing ran: the validation itself is unchanged.
  expect(executed).toEqual([]);

  // The next step's prompt: the runtime's exact text, then what to fix.
  const [result] = toolResults(prompts[1] ?? []);
  expect(result?.toolName).toBe(TOOL);
  expect(result?.output?.type).toBe("error-text");
  const told = String(result?.output?.value);
  expect(told).toStartWith(
    `Invalid input for tool ${TOOL}: Type validation failed: Value: `,
  );
  expect(told).toContain('"message": "Unrecognized key: \\"parent\\""');
  expect(told).toContain(INVALID_CALL_NOTE);
  expect(told).toContain(
    '- `pages[0]`: "parent" is not accepted at this position. The tool\'s input schema declares "parent" at the top level of the arguments.',
  );
  expect(told).toContain(
    "Correct the arguments against the tool's input schema and call the tool again.",
  );

  // What the conversation keeps, and the person's screen reads: the runtime's text, untouched.
  const kept = messages.find((message) => message.role === "tool");
  const content = String(kept?.content);
  expect(content).toStartWith(`Error: Invalid input for tool ${TOOL}: `);
  expect(content).not.toContain(INVALID_CALL_NOTE);
  expect(invalidToolCall(content)?.toolName).toBe(TOOL);
  // Said to the person in their language, the technical detail set apart to stay folded.
  expect(invalidToolCallForPerson(content, "fr")).toEqual({
    sentence:
      "L'appel à l'outil était mal formé ; le collègue IA corrige et réessaie.",
    detail: content.slice("Error: ".length),
  });
});

test("the same refusal, read back from a saved conversation, is explained once on the next run", async () => {
  const first = await run(
    [
      [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: TOOL,
          input: MISPLACED,
        },
      ],
      words("Je corrige l'appel."),
    ],
    [ASK],
  );
  const { prompts } = await run(
    [words("C'est noté.")],
    [
      ...first.messages,
      { id: "again", role: "user", content: "Réessaie, s'il te plaît." },
    ],
  );
  const [result] = toolResults(prompts[0] ?? []);
  expect(result?.output?.type).toBe("text");
  const told = String(result?.output?.value);
  expect(told).toStartWith(`Error: Invalid input for tool ${TOOL}: `);
  expect(told.split(INVALID_CALL_NOTE)).toHaveLength(2);
  expect(told).toContain(
    'The tool\'s input schema declares "parent" at the top level of the arguments.',
  );
});

test("any other tool result reaches the model as it was", async () => {
  const { prompts, executed } = await run(
    [
      [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: TOOL,
          input: JSON.stringify({ parent: { page_id: "p" }, pages: [] }),
        },
      ],
      words("Fait."),
    ],
    [ASK],
  );
  expect(executed).toHaveLength(1);
  const [result] = toolResults(prompts[1] ?? []);
  expect(result?.output).toEqual({ type: "text", value: "Created." });
});

/**
 * Revue de la PR 261 : un schéma récursif (des blocs qui ont des blocs pour enfants) arrive au
 * fournisseur avec ses renvois. Sans les suivre, la note disait au modèle que `text` n'était déclaré
 * nulle part, alors qu'il l'est dans chaque bloc : la fausse conclusion de #251, dite par Escouade.
 */
test("with a recursive schema, the key is found through its references, never said to be nowhere", async () => {
  const tool = {
    name: "mcp__x__create",
    schema: {
      type: "object",
      properties: {
        blocks: { type: "array", items: { $ref: "#/$defs/Block" } },
      },
      required: ["blocks"],
      additionalProperties: false,
      $defs: {
        Block: {
          type: "object",
          properties: {
            text: { type: "string" },
            children: { type: "array", items: { $ref: "#/$defs/Block" } },
          },
          additionalProperties: false,
        },
      },
    },
  };
  const { prompts, sent, executed } = await run(
    [
      [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: tool.name,
          input: JSON.stringify({ blocks: [], text: "x" }),
        },
      ],
      words("Je corrige l'appel."),
    ],
    [ASK],
    tool,
  );
  expect(executed).toEqual([]);
  // What the provider is sent still carries its references: the case this test is about.
  const offered = (sent[1] ?? []) as { name?: string; inputSchema?: unknown }[];
  expect(
    JSON.stringify(
      offered.find((each) => each.name === tool.name)?.inputSchema,
    ),
  ).toContain('"$ref"');
  const [result] = toolResults(prompts[1] ?? []);
  const told = String(result?.output?.value);
  expect(told).toContain(
    '- the top level of the arguments: "text" is not accepted at this position. The tool\'s input schema declares "text" in `blocks[]`.',
  );
  expect(told).not.toContain("anywhere");
});
