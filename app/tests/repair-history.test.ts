import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import {
  readsOf,
  repairUnansweredToolCalls,
  UNANSWERED,
} from "../src/lib/copilot/repair-history";

/**
 * A stored thread must remain provider-valid even when a tool call lost its result.
 */

const call = (id: string, name = "showBarChart") => ({
  id,
  type: "function" as const,
  function: { name, arguments: "{}" },
});

let counter = 0;
const ids = () => `fixed_${++counter}`;

describe("repairing a history before it is sent", () => {
  test("a tool call with no result is answered", () => {
    const messages = [
      { id: "u1", role: "user", content: "chart it" },
      { id: "a1", role: "assistant", content: "", toolCalls: [call("c1")] },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);

    expect(repaired).toHaveLength(3);
    const result = repaired[2] as {
      role: string;
      toolCallId: string;
      content: string;
    };
    expect(result.role).toBe("tool");
    expect(result.toolCallId).toBe("c1");
    // Insert an explanatory result, not an empty one.
    expect(result.content.length).toBeGreaterThan(0);
    expect(result.content).toContain("no result");
  });

  test("a result is placed immediately after the call that asked for it", () => {
    const messages = [
      { id: "a1", role: "assistant", content: "", toolCalls: [call("c1")] },
      { id: "u1", role: "user", content: "and again" },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);

    // Providers require the result immediately after the call it answers.
    expect(repaired.map((message) => message.role)).toEqual([
      "assistant",
      "tool",
      "user",
    ]);
  });

  test("a history that is already complete is returned untouched", () => {
    const messages = [
      { id: "a1", role: "assistant", content: "", toolCalls: [call("c1")] },
      { id: "t1", role: "tool", toolCallId: "c1", content: "done" },
    ] as Message[];

    // Healthy histories keep identity to avoid churn on every send.
    expect(repairUnansweredToolCalls(messages, ids)).toBe(messages);
  });

  test("only the unanswered call in a batch is repaired", () => {
    const messages = [
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [call("c1"), call("c2"), call("c3")],
      },
      { id: "t2", role: "tool", toolCallId: "c2", content: "real result" },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);
    const results = repaired.filter((message) => message.role === "tool") as {
      toolCallId: string;
      content: string;
    }[];

    expect(results.map((result) => result.toolCallId).sort()).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
    // The real one is left exactly as it was.
    expect(results.find((r) => r.toolCallId === "c2")?.content).toBe(
      "real result",
    );
  });

  test("an empty-string result already counts as answered", () => {
    const messages = [
      { id: "a1", role: "assistant", content: "", toolCalls: [call("c1")] },
      { id: "t1", role: "tool", toolCallId: "c1", content: "" },
    ] as Message[];

    // Empty string is a valid protocol result.
    expect(repairUnansweredToolCalls(messages, ids)).toBe(messages);
  });

  test("the same call id across two messages is answered once", () => {
    const messages = [
      { id: "a1", role: "assistant", content: "", toolCalls: [call("c1")] },
      { id: "a2", role: "assistant", content: "", toolCalls: [call("c1")] },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);
    const results = repaired.filter((message) => message.role === "tool");

    // Two results for one id is its own protocol error, so a duplicated call must not produce one.
    expect(results).toHaveLength(1);
  });

  /*
   * The shape a real thread came back in after one Bot handed work to another: the result three
   * messages AHEAD of the call that produced it. Collecting results without regard to position
   * called that call answered, returned the array untouched, and the provider then refused the whole
   * conversation because nothing followed the call.
   */
  test("a result stored before its own call is moved after it", () => {
    const messages = [
      { id: "u1", role: "user", content: "ask the other Bot" },
      {
        id: "t1",
        role: "tool",
        toolCallId: "c1",
        content: "Handed to Knowledge.",
      },
      { id: "a1", role: "assistant", content: "I asked it." },
      {
        id: "a2",
        role: "assistant",
        content: "",
        toolCalls: [call("c1", "message_bot")],
      },
      { id: "u2", role: "user", content: "what is 2 plus 2" },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);

    expect(repaired.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "tool",
      "user",
    ]);
    const result = repaired[3] as Message & { toolCallId: string };
    expect(result.toolCallId).toBe("c1");
    // The real result is moved, not thrown away and apologised for.
    expect(result.content).toBe("Handed to Knowledge.");
  });

  test("a result whose call never appears is dropped", () => {
    const messages = [
      { id: "u1", role: "user", content: "hello" },
      { id: "t1", role: "tool", toolCallId: "nobody", content: "orphan" },
      { id: "a1", role: "assistant", content: "hi" },
    ] as Message[];

    const repaired = repairUnansweredToolCalls(messages, ids);

    // A result answering no call is refused by a provider for the mirror-image reason.
    expect(repaired.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  test("a conversation with no tool calls at all is untouched", () => {
    const messages = [
      { id: "u1", role: "user", content: "hello" },
      { id: "a1", role: "assistant", content: "hello back" },
    ] as Message[];

    expect(repairUnansweredToolCalls(messages, ids)).toBe(messages);
  });
});

/**
 * The default id source, which every test above replaces with its own.
 *
 * That is the reason a self-recursive default survived review: the parameter exists so a test can
 * make ids predictable, so no test ever ran the default, and the default only runs on the repair
 * branch. This one calls it the way the only real caller does, with the argument omitted.
 */
describe("repairUnansweredToolCalls without an id source", () => {
  test("repairs using its own ids rather than recursing", () => {
    const messages: Message[] = [
      { id: "a", role: "user", content: "go" },
      {
        id: "b",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "act", arguments: "{}" },
          },
        ],
      },
    ];

    const repaired = repairUnansweredToolCalls(messages);

    expect(repaired).toHaveLength(3);
    const result = repaired[2] as Message & { toolCallId: string };
    expect(result.role).toBe("tool");
    expect(result.toolCallId).toBe("call-1");
    // A real id, not an empty string and not the call's own id.
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

/**
 * Escouade (#423) : un appel d'application resté sans réponse a pu écrire chez le fournisseur.
 *
 * Après un Stop, une écriture partie va à son terme (PR 417), mais sa réponse n'arrive jamais dans le
 * fil. « Not run: … Run it again » faisait refaire l'invitation ou le brouillon : un doublon. Le
 * navigateur ne sait pas pourquoi un appel est resté sans réponse ; il sait seulement, par la liste
 * des outils du collègue IA, lesquels ne font que lire.
 */
describe("Escouade (#423) : un appel d'application sans réponse qui a pu écrire", () => {
  const app = (id: string, tool: string) => call(id, `mcp__agenda__${tool}`);
  const answerTo = (repaired: ReadonlyArray<Message>, id: string) =>
    (
      repaired.find(
        (message) =>
          message.role === "tool" &&
          (message as { toolCallId?: string }).toolCallId === id,
      ) as { content?: string } | undefined
    )?.content;
  const calling = (...calls: ReturnType<typeof call>[]) =>
    [
      { id: "a1", role: "assistant", content: "", toolCalls: calls },
    ] as Message[];
  const reads = readsOf({
    tools: [
      { toolName: "mcp__agenda__list_events", read: true },
      { toolName: "mcp__agenda__create_event", read: false },
      // Sans `read`, le serveur ne dit pas que c'est une lecture : c'est une écriture.
      { toolName: "mcp__agenda__delete_event" },
    ],
  });

  test("une écriture est dite peut-être exécutée, à vérifier avant de la refaire", () => {
    const repaired = repairUnansweredToolCalls(
      calling(app("c1", "create_event")),
      ids,
      reads,
    );
    const answer = answerTo(repaired, "c1");
    expect(answer).toBe(MAYBE_RUN);
    expect(answer?.startsWith("Not run")).toBe(false);
    expect(answer).toContain(
      "Check whether it happened before running it again",
    );
  });

  test("une lecture que la liste marque comme telle garde « non exécuté »", () => {
    const repaired = repairUnansweredToolCalls(
      calling(app("c1", "list_events"), app("c2", "create_event")),
      ids,
      reads,
    );
    expect(answerTo(repaired, "c1")).toBe(UNANSWERED);
    expect(answerTo(repaired, "c2")).toBe(MAYBE_RUN);
  });

  test("un outil que la liste ne marque pas en lecture, ou qu'elle ne connaît pas, est une écriture", () => {
    const repaired = repairUnansweredToolCalls(
      calling(app("c1", "delete_event"), app("c2", "move_event")),
      ids,
      reads,
    );
    expect(answerTo(repaired, "c1")).toBe(MAYBE_RUN);
    expect(answerTo(repaired, "c2")).toBe(MAYBE_RUN);
  });

  test("sans la liste des outils, tout appel d'application sans réponse est dit peut-être exécuté", () => {
    const messages = calling(app("c1", "list_events"));
    // La liste n'a pas pu être lue.
    expect(
      answerTo(
        repairUnansweredToolCalls(messages, ids, readsOf(undefined)),
        "c1",
      ),
    ).toBe(MAYBE_RUN);
    // Un appelant qui ne la passe pas (la reprise après une main rendue, la relance d'un flux cassé).
    expect(answerTo(repairUnansweredToolCalls(messages, ids), "c1")).toBe(
      MAYBE_RUN,
    );
  });

  test("une étape du navigateur jamais faite garde « non exécuté », liste ou pas", () => {
    for (const known of [reads, readsOf(undefined)]) {
      const repaired = repairUnansweredToolCalls(
        calling(call("c1", "showBarChart"), call("c2", "computer_click")),
        ids,
        known,
      );
      expect(answerTo(repaired, "c1")).toBe(UNANSWERED);
      expect(answerTo(repaired, "c2")).toBe(UNANSWERED);
    }
  });

  test("seul `read: true` fait une lecture", () => {
    expect([
      ...readsOf({
        tools: [
          { toolName: "mcp__a__lire", read: true },
          { toolName: "mcp__a__ecrire", read: false },
          { toolName: "mcp__a__inconnu" },
        ],
      }),
    ]).toEqual(["mcp__a__lire"]);
  });

  /*
   * Escouade (#454) : les outils hors application qui écrivent suivent la même règle. Un `Bash` ou un
   * `Write` du harnais, un fichier écrit sur le poste, un relais à un autre collègue IA, coupés par un
   * Stop, ont pu avoir lieu : dits « non exécutés », ils étaient refaits. Une lecture hors
   * application garde « non exécuté ».
   */
  test("un outil hors application qui écrit est dit peut-être exécuté, liste ou pas (#454)", () => {
    const ecritures = [
      "Bash",
      "Write",
      "Edit",
      "host_write_file",
      "host_run_command",
      "message_bot",
      "run_subagent",
      "ask_person",
      "remember_personal_fact",
      "schedule_follow_up",
      "create_goal",
    ];
    for (const known of [reads, readsOf(undefined)]) {
      const repaired = repairUnansweredToolCalls(
        calling(...ecritures.map((name, index) => call(`w${index}`, name))),
        ids,
        known,
      );
      for (const [index, name] of ecritures.entries())
        expect([name, answerTo(repaired, `w${index}`)]).toEqual([
          name,
          MAYBE_RUN,
        ]);
    }
  });

  test("une lecture hors application garde « non exécuté » (#454)", () => {
    const lectures = [
      "Read",
      "Grep",
      "Glob",
      "host_list_folders",
      "host_list_files",
      "host_read_file",
      "recall_personal_memory",
      "list_follow_ups",
      "search_tools",
    ];
    const repaired = repairUnansweredToolCalls(
      calling(...lectures.map((name, index) => call(`r${index}`, name))),
      ids,
      reads,
    );
    for (const [index, name] of lectures.entries())
      expect([name, answerTo(repaired, `r${index}`)]).toEqual([
        name,
        UNANSWERED,
      ]);
  });
});
