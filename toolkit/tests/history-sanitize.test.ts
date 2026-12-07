import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  COMPUTER_MAYBE_IN_FLIGHT,
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
} from "@openbot/shared/approval-outcomes";
import {
  maybeRunAnswerId,
  sanitizeSeededHistory,
} from "../src/history-sanitize";

/**
 * The filter itself, asserted as a function rather than through either turn path.
 *
 * Both callers reach it through machinery of their own: a routine seeds history off the platform
 * (`routine-run-turn.test.ts`) and a chat turn is handed it by the browser (`copilot.test.ts`). Those
 * files assert that the guard IS applied where it has to be. The rules it applies are asserted once,
 * here, because they are the same rules on both paths and neither path is a good place to enumerate
 * them.
 */

/** History rows are written in the platform's shape and cast once, as the callers do. */
function history(rows: unknown[]): Message[] {
  return rows as Message[];
}

function call(id: string, name = "search", args = "{}") {
  return { id, type: "function", function: { name, arguments: args } };
}

describe("sanitizeSeededHistory", () => {
  test("drops an unanswered call and keeps the answered one, with all text intact", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "user", content: "Look two things up." },
        {
          id: "m2",
          role: "assistant",
          content: "Looking them up.",
          toolCalls: [call("call_answered"), call("call_dangling")],
        },
        {
          id: "m3",
          role: "tool",
          content: "found x",
          toolCallId: "call_answered",
        },
        { id: "m4", role: "assistant", content: "Here is x." },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(sanitized[1]).toMatchObject({
      content: "Looking them up.",
      toolCalls: [call("call_answered")],
    });
  });

  test("drops an assistant message whose only content was a dangling call", () => {
    // An assistant row with neither text nor tool calls is itself invalid for some providers, so
    // stripping the call is not enough: the husk has to go too.
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "user", content: "Look it up." },
        { id: "m2", role: "assistant", toolCalls: [call("call_dangling")] },
        { id: "m3", role: "user", content: "Anything?" },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual(["m1", "m3"]);
  });

  test("keeps text a message did say, minus the call it cannot complete", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        {
          id: "m1",
          role: "assistant",
          content: "Let me check.",
          toolCalls: [call("call_dangling")],
        },
      ]),
    );

    expect(sanitized).toHaveLength(1);
    expect(sanitized[0]).toEqual({
      id: "m1",
      role: "assistant",
      content: "Let me check.",
    } as unknown as Message);
  });

  test("drops an orphaned tool result", () => {
    // The mirror-image dangle: a result whose call is not in the history at all.
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "user", content: "Hello." },
        { id: "m2", role: "tool", content: "left over", toolCallId: "gone" },
        { id: "m3", role: "assistant", content: "Hello back." },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual(["m1", "m3"]);
  });

  test("a result that lands after a later user message answers nothing", () => {
    const history = [
      { id: "u1", role: "user", content: "do it" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "late",
            type: "function",
            function: { name: "x", arguments: "{}" },
          },
        ],
      },
      { id: "u2", role: "user", content: "also this" },
      {
        id: "t1",
        role: "tool",
        toolCallId: "late",
        content: "arrived too late",
      },
    ] as unknown as Message[];
    const out = sanitizeSeededHistory(history);
    expect(out.map((m) => m.id)).toEqual(["u1", "u2"]);
  });

  test("a result ahead of its own call answers nothing", () => {
    // Position, not mere presence: no provider accepts a result that arrives before the call it
    // belongs to, so a history in that order is still a history to be repaired.
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "tool", content: "early", toolCallId: "call_1" },
        { id: "m2", role: "assistant", toolCalls: [call("call_1")] },
      ]),
    );

    expect(sanitized).toEqual([]);
  });

  test("a result that lands after a system row still answers its call", () => {
    /*
     * The model API stops at a user OR a system row, but it checks the CONVERTED messages, and a
     * built-in Bot drops every system row on the way there because neither forwarding flag is set.
     * A skill's instructions arrive as exactly such a row, inserted ahead of the person's message,
     * so a boundary here would drop a call the request carries fine.
     */
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "u1", role: "user", content: "do it" },
        { id: "a1", role: "assistant", toolCalls: [call("call_1")] },
        { id: "s1", role: "system", content: "Use the audit skill." },
        { id: "t1", role: "tool", content: "done", toolCallId: "call_1" },
        { id: "u2", role: "user", content: "and then?" },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      "s1",
      "t1",
      "u2",
    ]);
  });

  test("a result ahead of its call is dropped even when a real answer follows", () => {
    // The trailing result answers the call, so the call and that result survive. The leading one
    // answers nothing where it sits, and a `tool` row ahead of any call is a shape a provider
    // refuses on its own — the browser's `repair-history.ts` relocates it; here it is dropped.
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "tool", content: "early", toolCallId: "call_1" },
        { id: "m2", role: "assistant", toolCalls: [call("call_1")] },
        { id: "m3", role: "tool", content: "on time", toolCallId: "call_1" },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual(["m2", "m3"]);
  });

  test("a second answer to a call already answered is dropped", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "m1", role: "assistant", toolCalls: [call("call_1")] },
        { id: "m2", role: "tool", content: "first", toolCallId: "call_1" },
        { id: "m3", role: "tool", content: "again", toolCallId: "call_1" },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual(["m1", "m2"]);
  });

  test("a clean history passes through unchanged, object for object", () => {
    const clean = history([
      { id: "m1", role: "user", content: "Look it up." },
      {
        id: "m2",
        role: "assistant",
        content: "Looking it up.",
        toolCalls: [call("call_1")],
      },
      { id: "m3", role: "tool", content: "found", toolCallId: "call_1" },
      { id: "m4", role: "assistant", content: "Here it is." },
    ]);
    const snapshot = structuredClone(clean);

    const sanitized = sanitizeSeededHistory(clean);

    // Nothing reordered, nothing rewritten, and not even reallocated, so there is no room for a
    // silent normalization to creep in on the overwhelmingly common healthy-thread path.
    expect(sanitized).toEqual(snapshot);
    for (const [index, message] of sanitized.entries()) {
      expect(message).toBe(clean[index] as Message);
    }
    // And the caller's array was not mutated underneath it.
    expect(clean).toEqual(snapshot);
  });
});

/*
 * The second parameter is the interrupt resume, and it exists because the runtime answers those
 * calls AFTER this pass has run. Dropping one would leave the appended tool result pointing at a
 * call that is no longer in the conversation: the same error, reached from the other side.
 */
describe("a call answered elsewhere survives", () => {
  test("an id named by the caller is kept, and the message is the very same object", () => {
    const rows = history([
      { id: "m1", role: "user", content: "Book it." },
      {
        id: "m2",
        role: "assistant",
        content: "Asking first.",
        toolCalls: [call("interrupt_1", "confirm")],
      },
    ]);

    const sanitized = sanitizeSeededHistory(rows, new Set(["interrupt_1"]));

    expect(sanitized).toHaveLength(2);
    expect(sanitized[1]).toBe(rows[1] as Message);
  });

  test("it also saves a message that would otherwise have been dropped as a husk", () => {
    const rows = history([
      { id: "m1", role: "assistant", toolCalls: [call("interrupt_1")] },
    ]);

    expect(sanitizeSeededHistory(rows, new Set(["interrupt_1"]))).toHaveLength(
      1,
    );
    // And without the resume it is the husk case again, which is what makes the parameter load-bearing.
    expect(sanitizeSeededHistory(rows)).toEqual([]);
  });

  test("only the named ids are spared, alongside the ones the history answers", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        {
          id: "m1",
          role: "assistant",
          content: "Two things.",
          toolCalls: [
            call("interrupt_1"),
            call("call_answered"),
            call("call_dangling"),
          ],
        },
        { id: "m2", role: "tool", content: "ok", toolCallId: "call_answered" },
      ]),
      new Set(["interrupt_1"]),
    );

    expect(sanitized[0]).toMatchObject({
      toolCalls: [call("interrupt_1"), call("call_answered")],
    });
  });

  test("an empty set is the default, and changes nothing", () => {
    const rows = history([
      { id: "m1", role: "assistant", toolCalls: [call("call_dangling")] },
    ]);

    expect(sanitizeSeededHistory(rows, new Set())).toEqual(
      sanitizeSeededHistory(rows),
    );
  });
});

/**
 * Escouade (#454) : un tour sans navigateur (routine, tâche, consultation) relit le fil enregistré.
 * Un appel resté sans réponse parce que le tour d'avant a été arrêté (Stop, délai) en était retiré :
 * une écriture partie, qui a pu avoir lieu, ne laissait aucune trace au collègue IA, qui pouvait la
 * refaire. Elle est gardée et répondue « peut-être exécuté » ; un appel qui n'a rien pu écrire est
 * retiré comme avant.
 */
describe("Escouade (#454) : un appel sans réponse qui a pu écrire", () => {
  test("une écriture d'application est gardée, et répondue « peut-être exécuté » juste après son appel", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "u1", role: "user", content: "Invite Ana." },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            call("c_write", "mcp__agenda__create_event"),
            call("c_look", "search"),
          ],
        },
        { id: "u2", role: "user", content: "Alors ?" },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      maybeRunAnswerId("c_write"),
      "u2",
    ]);
    // L'appel qui n'a rien pu écrire est retiré, comme avant.
    expect(sanitized[1]).toMatchObject({
      toolCalls: [call("c_write", "mcp__agenda__create_event")],
    });
    expect(sanitized[2]).toEqual({
      id: maybeRunAnswerId("c_write"),
      role: "tool",
      toolCallId: "c_write",
      content: MAYBE_RUN,
    } as unknown as Message);
  });

  test("les outils hors application qui écrivent aussi ; une lecture est retirée", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        {
          id: "a1",
          role: "assistant",
          content: "Je m'en occupe.",
          toolCalls: [
            call("c1", "host_write_file"),
            call("c2", "Bash"),
            call("c3", "message_bot"),
            call("c4", "host_read_file"),
          ],
        },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "a1",
      maybeRunAnswerId("c1"),
      maybeRunAnswerId("c2"),
      maybeRunAnswerId("c3"),
    ]);
    expect(
      (sanitized[0] as { toolCalls?: { id: string }[] }).toolCalls?.map(
        (kept) => kept.id,
      ),
    ).toEqual(["c1", "c2", "c3"]);
  });

  test("relu une seconde fois, le fil qui garde la réponse n'en reçoit pas d'autre", () => {
    const once = sanitizeSeededHistory(
      history([
        { id: "u1", role: "user", content: "Invite Ana." },
        {
          id: "a1",
          role: "assistant",
          toolCalls: [call("c_write", "mcp__agenda__create_event")],
        },
      ]),
    );
    expect(sanitizeSeededHistory(once)).toEqual(once);
  });

  test("un même appel porté deux fois n'est répondu qu'une fois, à sa première place", () => {
    const sanitized = sanitizeSeededHistory(
      history([
        {
          id: "a1",
          role: "assistant",
          content: "Je l'invite.",
          toolCalls: [call("c_write", "mcp__agenda__create_event")],
        },
        {
          id: "a2",
          role: "assistant",
          content: "Encore.",
          toolCalls: [call("c_write", "mcp__agenda__create_event")],
        },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "a1",
      maybeRunAnswerId("c_write"),
      "a2",
    ]);
    expect(sanitized[2]).toEqual({
      id: "a2",
      role: "assistant",
      content: "Encore.",
    } as unknown as Message);
  });

  test("un appel déjà répondu garde sa vraie réponse", () => {
    const rows = history([
      {
        id: "a1",
        role: "assistant",
        toolCalls: [call("c_write", "mcp__agenda__create_event")],
      },
      { id: "t1", role: "tool", content: "Créée.", toolCallId: "c_write" },
    ]);
    expect(sanitizeSeededHistory(rows)).toEqual(rows);
  });

  test("un appel que le tour en cours va répondre garde son appel, sans réponse « peut-être exécuté »", () => {
    const rows = history([
      { id: "u1", role: "user", content: "Invite Ana." },
      {
        id: "a1",
        role: "assistant",
        toolCalls: [call("c_write", "mcp__agenda__create_event")],
      },
    ]);
    const sanitized = sanitizeSeededHistory(rows, new Set(["c_write"]));

    expect(sanitized).toEqual(rows);
    expect(sanitized.map((message) => message.id)).not.toContain(
      maybeRunAnswerId("c_write"),
    );
  });

  test("une écriture relue sous la forme `{ id, name, args }` est gardée elle aussi", () => {
    const flat = {
      id: "c_write",
      name: "mcp__agenda__create_event",
      args: "{}",
    } as unknown as ReturnType<typeof call>;
    const sanitized = sanitizeSeededHistory(
      history([
        { id: "u1", role: "user", content: "Invite Ana." },
        { id: "a1", role: "assistant", toolCalls: [flat] },
      ]),
    );

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      maybeRunAnswerId("c_write"),
    ]);
    expect(sanitized[1]).toMatchObject({ toolCalls: [flat] });
  });
});

/**
 * Escouade (#454) : dans un tour sans navigateur, c'est le serveur qui exécute l'ordinateur. Un tour
 * arrêté par son délai ou par un Stop se démonte sans rendre la réponse d'une action que l'ordinateur
 * a pu recevoir : le tour suivant la retirait, et le collègue IA pouvait refaire un clic ou une
 * commande qui avait eu lieu.
 */
describe("Escouade (#454) : une action d'ordinateur sans réponse", () => {
  const rows = () =>
    history([
      { id: "u1", role: "user", content: "Relance l'export." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          call("c_run", "computer_run_command"),
          call("c_look", "computer_snapshot"),
          call("c_write", "mcp__agenda__create_event"),
        ],
      },
      { id: "u2", role: "user", content: "Alors ?" },
    ]);

  test("quand le serveur l'exécute, elle est gardée, peut-être faite ou encore en cours, à ne pas refaire ; un regard est retiré", () => {
    const sanitized = sanitizeSeededHistory(rows(), new Set(), {
      serverRunsComputer: true,
    });

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      maybeRunAnswerId("c_run"),
      maybeRunAnswerId("c_write"),
      "u2",
    ]);
    expect(sanitized[1]).toMatchObject({
      toolCalls: [
        call("c_run", "computer_run_command"),
        call("c_write", "mcp__agenda__create_event"),
      ],
    });
    // L'action d'ordinateur porte la consigne de ne pas la refaire dans ce tour, et de dire qu'on ne sait pas.
    expect(sanitized[2]).toMatchObject({
      role: "tool",
      toolCallId: "c_run",
      content: COMPUTER_MAYBE_IN_FLIGHT,
    });
    // Une écriture d'application, elle, se vérifie avant d'être refaite, comme avant.
    expect(sanitized[3]).toMatchObject({
      role: "tool",
      toolCallId: "c_write",
      content: MAYBE_RUN,
    });
  });

  test("sur les chemins du navigateur, qui exécute et répare lui-même ses étapes, rien ne change", () => {
    const sanitized = sanitizeSeededHistory(rows());

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      maybeRunAnswerId("c_write"),
      "u2",
    ]);
    expect(sanitized[1]).toMatchObject({
      toolCalls: [call("c_write", "mcp__agenda__create_event")],
    });
  });
});

/*
 * Escouade (#516) : un relais ou un sous-agent resté sans réponse. Leur travail peut continuer après
 * l'arrêt du tour (`MAY_STILL_RUN`) : dans un tour sans navigateur, ils portent la consigne de ne pas
 * être refaits dans ce tour, comme une action d'ordinateur. Dans le navigateur, la personne est là :
 * ils gardent « vérifie avant de refaire ».
 */
describe("Escouade (#516) : un relais ou un sous-agent sans réponse", () => {
  const rows = () =>
    history([
      { id: "u1", role: "user", content: "Demande les chiffres." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          call("c_relais", "message_bot"),
          call("c_sous", "run_subagent"),
          call("c_write", "mcp__agenda__create_event"),
        ],
      },
      { id: "u2", role: "user", content: "Alors ?" },
    ]);

  test("dans un tour sans navigateur, ils portent la consigne de ne pas les refaire ; une écriture d'application se vérifie", () => {
    const sanitized = sanitizeSeededHistory(rows(), new Set(), {
      serverRunsComputer: true,
    });

    expect(sanitized.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      maybeRunAnswerId("c_relais"),
      maybeRunAnswerId("c_sous"),
      maybeRunAnswerId("c_write"),
      "u2",
    ]);
    expect(sanitized[2]).toMatchObject({
      toolCallId: "c_relais",
      content: MAYBE_STILL_RUNNING,
    });
    expect(sanitized[3]).toMatchObject({
      toolCallId: "c_sous",
      content: MAYBE_STILL_RUNNING,
    });
    expect(sanitized[4]).toMatchObject({
      toolCallId: "c_write",
      content: MAYBE_RUN,
    });
  });

  test("sur les chemins du navigateur, ils gardent « vérifie avant de refaire »", () => {
    const sanitized = sanitizeSeededHistory(rows());

    expect(
      sanitized
        .filter((message) => message.role === "tool")
        .map((message) => [
          (message as { toolCallId: string }).toolCallId,
          message.content,
        ]),
    ).toEqual([
      ["c_relais", MAYBE_RUN],
      ["c_sous", MAYBE_RUN],
      ["c_write", MAYBE_RUN],
    ]);
  });
});
