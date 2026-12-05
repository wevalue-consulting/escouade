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
import { withInvalidCallsExplained } from "../src/copilotkit/invalid-calls";
import { parametersFor } from "../src/granted-tool";

/**
 * Escouade (#251) : un appel d'outil d'une application distante, refusé par la validation des
 * entrées avant toute exécution.
 *
 * Relevé avec `notion-create-pages` : le modèle a placé `parent` dans chaque page au lieu du niveau
 * de l'appel. La validation l'a refusé, et c'est sain. Mais le modèle a lu l'erreur brute et en a
 * conclu que l'outil n'acceptait pas de page parente. Ces tests font tourner le vrai agent, avec un
 * modèle scripté, et vérifient les trois choses : rien ne s'exécute ; le modèle reçoit le détail
 * exact, le champ en cause et sa position ; la personne reçoit une phrase dans sa langue. Et l'inverse :
 * un outil qui a tourné ne reçoit jamais la note qui dit que rien n'a été fait.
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
  tool: {
    name: string;
    schema: unknown;
    /** What the tool does once it runs: by default, answers "Created.". */
    does?: () => Promise<string>;
  } = { name: TOOL, schema: SCHEMA },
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
            return tool.does ? tool.does() : "Created.";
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

/** What the model is told about a key refused where it is. */
const MAY_BELONG =
  "is not accepted at this position. It may belong at another level of the arguments: check where the tool's input schema declares it.";

test("a misplaced argument is refused before it runs, and the model is told which field and that it may belong elsewhere", async () => {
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
  expect(told).toContain(`\n- \`pages[0]\`: "parent" ${MAY_BELONG}\n`);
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

/**
 * Read back, the refusal no longer says where it came from: a tool that threw the same text is saved
 * the same way. Told "nothing was done" about it, the model could do again what was done.
 */
test("the same refusal, read back from a saved conversation, goes to the model as it was", async () => {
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
  expect(told).not.toContain(INVALID_CALL_NOTE);
  // The run it was refused in had told the model, at the step after the refusal.
  const [then] = toolResults(first.prompts[1] ?? []);
  expect(String(then?.output?.value)).toContain(INVALID_CALL_NOTE);
});

/**
 * Revue de la PR 261 : la note tient à l'origine de l'erreur, pas à son texte. Un outil qui a tourné,
 * puis qui renvoie ou lève un texte de la forme du refus (un outil qui relaie un autre, par exemple),
 * ne la reçoit pas : il a fait quelque chose, et le modèle le referait.
 */
test("a tool that ran and answered or threw the refusal's text is never told nothing was done", async () => {
  const sameText = `Invalid input for tool ${TOOL}: Type validation failed: Value: {"pages":[]}.\nError message: ${JSON.stringify(
    [
      {
        code: "unrecognized_keys",
        keys: ["parent"],
        path: ["pages", 0],
        message: 'Unrecognized key: "parent"',
      },
    ],
    null,
    2,
  )}`;
  for (const does of [
    async () => sameText,
    async () => `Error: ${sameText}`,
    async (): Promise<string> => {
      throw new Error(sameText);
    },
  ]) {
    const { prompts, executed } = await run(
      [
        [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: TOOL,
            input: JSON.stringify({ pages: [] }),
          },
        ],
        words("Fait."),
      ],
      [ASK],
      { name: TOOL, schema: SCHEMA, does },
    );
    // It ran.
    expect(executed).toHaveLength(1);
    const [result] = toolResults(prompts[1] ?? []);
    expect(String(result?.output?.value)).toContain("Invalid input for tool");
    expect(String(result?.output?.value)).not.toContain(INVALID_CALL_NOTE);
  }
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
 * fournisseur avec ses renvois. Une première version cherchait la clé dans le schéma, ne suivait pas
 * les renvois, et disait au modèle que `text` n'était déclaré nulle part, alors qu'il l'est dans
 * chaque bloc. Le schéma n'est plus lu : la note ne dit rien de lui qui puisse être faux.
 */
test("with a recursive schema, the note says the field and its position, and never that the key is nowhere", async () => {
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
    `\n- the top level of the arguments: "text" ${MAY_BELONG}\n`,
  );
  expect(told).not.toContain("anywhere");
});

/**
 * Revue de la PR 261 : six définitions qui se renvoient les unes aux autres, 80 propriétés chacune.
 * La recherche dans le schéma y prenait 47 s de calcul synchrone, dans le serveur, à chaque appel du
 * modèle. La note ne lit plus le schéma : son coût ne dépend que du texte du runtime.
 */
test("a large schema of cross-referencing definitions costs the note nothing", () => {
  const $defs = Object.fromEntries(
    Array.from({ length: 6 }, (_, d) => [
      `D${d}`,
      {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: 80 }, (_, p) => [
            `p${p}`,
            p % 2
              ? { $ref: `#/$defs/D${(d + p) % 6}` }
              : { type: "array", items: { $ref: `#/$defs/D${(d + 1) % 6}` } },
          ]),
        ),
        additionalProperties: false,
      },
    ]),
  );
  const inputSchema = {
    type: "object",
    properties: { root: { $ref: "#/$defs/D0" } },
    additionalProperties: false,
    $defs,
  };
  const value = `Invalid input for tool mcp__x__create: Type validation failed: Value: {"typo":1}.\nError message: ${JSON.stringify(
    [
      {
        code: "unrecognized_keys",
        keys: ["typo"],
        path: [],
        message: 'Unrecognized key: "typo"',
      },
    ],
    null,
    2,
  )}`;
  const options = {
    prompt: [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "mcp__x__create",
            output: { type: "error-text", value },
          },
        ],
      },
    ],
    tools: [
      {
        type: "function",
        name: "mcp__x__create",
        description: "Create.",
        inputSchema,
      },
    ],
  } as unknown as Parameters<typeof withInvalidCallsExplained>[0];
  const started = performance.now();
  const explained = withInvalidCallsExplained(options, new Set());
  expect(performance.now() - started).toBeLessThan(50);
  const [result] = toolResults(explained.prompt as unknown[]);
  expect(String(result?.output?.value)).toContain(
    `\n- the top level of the arguments: "typo" ${MAY_BELONG}\n`,
  );
});
