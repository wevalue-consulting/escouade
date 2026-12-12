// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { lastValueFrom, type Observable, of, Subject, toArray } from "rxjs";
import { currentApprovalContext } from "../src/continuation";
import {
  HeadlessToolSuspension,
  HeadlessToolsMiddleware,
} from "../src/headless-tools";
import {
  executeNativeApprovalTool,
  nativeApprovalRun,
  nativeRunScope,
  withinNativeRun,
} from "../src/native-approval";

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [{ id: "q", role: "user", content: "Lis les deux." }],
  tools: [],
  context: [],
  forwardedProps: {},
};

// #1128. Le premier appel ne livre la suite de ses arguments qu’une fois le second
// exécuté. Une barrière commune empêcherait le second de partir jusqu’à son délai.
function entrelaces() {
  const scope = nativeRunScope();
  const flux = new Subject<BaseEvent>();
  const fin = lastValueFrom(
    nativeApprovalRun(input, () => flux, scope).pipe(toArray()),
  );
  const emit = (type: string, champs: Record<string, unknown>) =>
    flux.next({ type, ...champs } as BaseEvent);
  const debut = (toolCallId: string, delta: string) => {
    emit("TOOL_CALL_START", {
      toolCallId,
      toolCallName: toolCallId,
      parentMessageId: "pas",
    });
    emit("TOOL_CALL_ARGS", { toolCallId, delta });
  };
  const ids = { threadId: input.threadId, runId: input.runId };
  emit("RUN_STARTED", ids);
  debut("lent", '{"x":');
  debut("pret", "{}");
  emit("TOOL_CALL_END", { toolCallId: "pret" });
  return {
    fin,
    arreter: () => scope.run?.abort(),
    executer: withinNativeRun(scope, (action: () => Promise<void>) =>
      executeNativeApprovalTool("pret", {}, "pret", undefined, action),
    ),
    terminer(raison: "suite" | "annulation" | "incomplet") {
      if (raison === "suite") {
        emit("TOOL_CALL_ARGS", { toolCallId: "lent", delta: "1}" });
        emit("TOOL_CALL_END", { toolCallId: "lent" });
      }
      emit(
        "RUN_FINISHED",
        raison === "annulation"
          ? { ...ids, outcome: { type: "cancelled" } }
          : ids,
      );
      flux.complete();
    },
  };
}

for (const raison of ["suite", "annulation", "validation"] as const)
  test(`un voisin lent ne bloque ni l'outil prêt ni la fin du tour (${raison})`, async () => {
    const { executer, terminer, fin } = entrelaces();
    let reprise: Message[] | undefined;
    const action = executer(async () => {
      reprise = currentApprovalContext()?.messages;
      if (raison === "validation")
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
        });
    });
    if (raison === "validation")
      await expect(action).rejects.toBeInstanceOf(HeadlessToolSuspension);
    else {
      await action;
      terminer(raison);
    }
    const events = await fin;
    expect(
      reprise?.flatMap((m) =>
        m.role === "assistant" ? (m.toolCalls?.map((c) => c.id) ?? []) : [],
      ),
    ).toEqual(["pret"]);
    expect(
      events
        .filter((e) => e.type === "TOOL_CALL_START")
        .map((e) => e.toolCallId),
    ).toEqual(raison === "suite" ? ["lent", "pret"] : ["pret"]);
    expect(events.at(-1)?.type).toBe("RUN_FINISHED");
    if (raison !== "suite") {
      expect(events.some((e) => e.toolCallId === "lent")).toBe(false);
      expect(events.at(-1)?.outcome).toMatchObject({
        type: raison === "validation" ? "interrupt" : "cancelled",
      });
    }
  });

test("une fin normale avec un appel incomplet reste une erreur de protocole", async () => {
  const { fin, terminer } = entrelaces();
  terminer("incomplet");
  await expect(fin).rejects.toThrow("lent");
});

test("Stop conserve l’appel déjà parti pour signaler ses effets possibles", async () => {
  const { fin, executer, arreter } = entrelaces();
  await executer(async () => {});
  arreter();
  const events = await fin;
  expect(events.some((e) => e.toolCallId === "lent")).toBe(false);
  expect(events.at(-1)).toMatchObject({
    type: "TOOL_CALL_END",
    toolCallId: "pret",
  });
});

for (const annule of [false, true])
  test(`sans navigateur, même des arguments valides ne suffisent pas sans END (annulation : ${annule})`, async () => {
    let executions = 0;
    const outils = new HeadlessToolsMiddleware([
      {
        definition: { name: "clic", description: "Cliquer", parameters: {} },
        execute: async () => {
          executions++;
          return "fait";
        },
      },
    ]);
    class AppelPartiel extends AbstractAgent {
      run(input: RunAgentInput) {
        const ids = { runId: input.runId, threadId: input.threadId };
        return nativeApprovalRun(
          input,
          () =>
            of(
              { type: "RUN_STARTED", ...ids },
              {
                type: "TOOL_CALL_START",
                toolCallId: "lent",
                toolCallName: "clic",
                parentMessageId: "pas",
              },
              { type: "TOOL_CALL_ARGS", toolCallId: "lent", delta: "{}" },
              {
                type: "RUN_FINISHED",
                ...ids,
                ...(annule ? { outcome: { type: "cancelled" } } : {}),
              },
            ) as Observable<BaseEvent>,
        );
      }
    }
    const events = await lastValueFrom(
      outils.run(input, new AppelPartiel()).pipe(toArray()),
    );
    expect(executions).toBe(0);
    expect(events.some((e) => e.toolCallId === "lent")).toBe(false);
    if (annule)
      expect(events.at(-1)).toMatchObject({
        type: "RUN_FINISHED",
        outcome: { type: "cancelled" },
      });
    else
      expect(events.at(-1)).toMatchObject({
        type: "RUN_ERROR",
        message: expect.stringContaining("lent"),
      });
  });
