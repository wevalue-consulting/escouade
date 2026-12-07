import { describe, expect, test } from "bun:test";
import { MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import { maybeRunAnswerId } from "@openbot/toolkit/history-sanitize";
import { savedToolCall } from "../src/approvals/wiring";

// What the browser asks to run: the Bot's click, as the live stream delivered it whole.
const snapshot = {
  toolCallId: "call_trzjXH0dFVyoivzeFqY2kn4D",
  toolName: "computer_click",
  args: { ref: "f2e94", snapshotId: 7 },
};

/** The conversation as Intelligence returns it, holding the click with these saved arguments. */
const conversation = (args: string | null, answered = false) =>
  ({
    messages: [
      ...(args === null
        ? []
        : [
            {
              id: "1941c748-b06c-4cf6-89f0-a8904e89b22c",
              role: "assistant",
              toolCalls: [
                { id: snapshot.toolCallId, name: "computer_click", args },
              ],
            },
          ]),
      ...(answered
        ? [{ id: "result", role: "tool", toolCallId: snapshot.toolCallId }]
        : []),
    ],
  }) as never;

/** Each read returns the next saved state, then keeps returning the last. */
const reads = (...states: never[]) => {
  let index = 0;
  return async () => states[Math.min(index++, states.length - 1)]!;
};
const noWait = { sleep: async () => {} };

describe("the saved copy of a call the browser is about to run", () => {
  test("a call read while its arguments are still being saved is waited for, not refused", async () => {
    // Intelligence saves a call's arguments delta by delta, behind the stream: a read can land
    // after the call starts and before its arguments end. The first reads here are what run 112
    // of the Kite demo held part-way through: half the JSON, then all of it but the last key.
    const saved = await savedToolCall(
      reads(
        conversation('{"ref":"f2e'),
        conversation('{"ref":"f2e94"}'),
        conversation('{"ref":"f2e94","snapshotId":7}'),
      ),
      snapshot,
      noWait,
    );
    expect(saved).toEqual({ matches: true, answered: false });
  });

  test("a call that never appears, or never matches, is still refused once the wait runs out", async () => {
    expect(
      await savedToolCall(reads(conversation(null)), snapshot, noWait),
    ).toMatchObject({ matches: false });
    expect(
      await savedToolCall(
        reads(conversation('{"ref":"e12","snapshotId":7}')),
        snapshot,
        noWait,
      ),
    ).toMatchObject({ matches: false });
    expect(
      await savedToolCall(reads(conversation('{"ref":"f2e')), snapshot, noWait),
    ).toMatchObject({ matches: false });
  });

  test("a call that already has a result is reported as answered", async () => {
    expect(
      await savedToolCall(
        reads(conversation('{"ref":"f2e94","snapshotId":7}', true)),
        snapshot,
        noWait,
      ),
    ).toEqual({ matches: true, answered: true });
  });

  /*
   * Escouade (#454) : une routine passée dans la conversation pendant que la carte attendait la
   * personne a relu le clic sans réponse et l'a gardé, répondu « peut-être exécuté », sous un
   * identifiant tiré de l'appel. Cette réponse provisoire n'empêche pas la décision de la personne
   * de l'exécuter ; un vrai résultat, lui, l'empêche toujours.
   */
  test("la réponse « peut-être exécuté » d'un tour sans navigateur ne compte pas comme une réponse (#454)", async () => {
    const saved = (rows: unknown[]) =>
      savedToolCall(
        reads({
          messages: [
            {
              id: "1941c748-b06c-4cf6-89f0-a8904e89b22c",
              role: "assistant",
              toolCalls: [
                {
                  id: snapshot.toolCallId,
                  name: "computer_click",
                  args: '{"ref":"f2e94","snapshotId":7}',
                },
              ],
            },
            ...rows,
          ],
        } as never),
        snapshot,
        noWait,
      );
    const provisional = {
      id: maybeRunAnswerId(snapshot.toolCallId),
      role: "tool",
      toolCallId: snapshot.toolCallId,
      content: MAYBE_RUN,
    };
    expect(await saved([provisional])).toEqual({
      matches: true,
      answered: false,
    });
    expect(
      await saved([
        provisional,
        { id: "result", role: "tool", toolCallId: snapshot.toolCallId },
      ]),
    ).toEqual({ matches: true, answered: true });
  });
});
