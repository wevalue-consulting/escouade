// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  type Message,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import { MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import {
  lastValueFrom,
  type Observable,
  of,
  Subject,
  takeUntil,
  tap,
  toArray,
} from "rxjs";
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
import { turnMessages } from "../src/run-turn";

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
function entrelaces(
  avecVoisin = true,
  parent: "commun" | "absent" | "distinct" = "commun",
  ecritureApres = false,
  fragment?: string,
) {
  const vus: BaseEvent[] = [];
  const scope = nativeRunScope();
  const flux = new Subject<BaseEvent>();
  const desabonnement = new Subject<void>();
  const fin = lastValueFrom(
    nativeApprovalRun(input, () => flux, scope).pipe(
      takeUntil(desabonnement),
      tap((event) => vus.push(event)),
      toArray(),
    ),
  );
  const emit = (type: string, champs: Record<string, unknown>) =>
    flux.next({ type, ...champs } as BaseEvent);
  const debut = (toolCallId: string, delta: string) => {
    emit("TOOL_CALL_START", {
      toolCallId,
      toolCallName: toolCallId === "ecriture" ? "mcp__mail__send" : toolCallId,
      ...(parent === "absent"
        ? {}
        : {
            parentMessageId:
              parent === "commun" || toolCallId === "pret" ? "pas" : "avant",
          }),
    });
    emit("TOOL_CALL_ARGS", { toolCallId, delta });
  };
  const ids = { threadId: input.threadId, runId: input.runId };
  emit("RUN_STARTED", ids);
  if (avecVoisin) debut("lent", '{"x":');
  if (parent !== "commun") {
    if (!ecritureApres) debut("ecriture", "{}");
    if (parent === "distinct") {
      emit("TEXT_MESSAGE_START", { messageId: "pas", role: "assistant" });
      emit("TEXT_MESSAGE_CONTENT", { messageId: "pas", delta: "Je vérifie." });
      emit("TEXT_MESSAGE_END", { messageId: "pas" });
    }
  }
  debut("pret", "{}");
  if (fragment !== undefined) {
    emit("TEXT_MESSAGE_START", { messageId: "texte", role: "assistant" });
    if (fragment)
      emit("TEXT_MESSAGE_CONTENT", { messageId: "texte", delta: fragment });
  }
  emit("TOOL_CALL_END", { toolCallId: "pret" });
  return {
    fin,
    vus,
    arreter: () => scope.run?.abort(),
    desabonner: () => desabonnement.next(),
    fermer: () => flux.complete(),
    echouer() {
      emit("RUN_ERROR", { message: "Flux rompu." });
      flux.error(new Error("Flux rompu."));
    },
    capture: (id = "pret") => scope.run?.waitForCall(id),
    debut,
    emit,
    executer: withinNativeRun(
      scope,
      (action: () => Promise<void>, id = "pret") =>
        executeNativeApprovalTool(id, {}, id, undefined, action),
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

test("la reprise garde l’écriture devenue complète pendant la validation, sans réponse tardive ni voisin partiel (#535)", async () => {
  const { executer, fin, debut, emit, capture } = entrelaces();
  const entree = Promise.withResolvers<void>();
  const valider = Promise.withResolvers<void>();
  let reprise: Message[] | undefined;
  const action = executer(async () => {
    entree.resolve();
    await valider.promise;
    reprise = currentApprovalContext()?.messages;
    throw new HeadlessToolSuspension("Valider ?", {
      kind: "approval",
      requestId: "carte",
    });
  });
  await entree.promise;
  debut("partiel", '{"y":');
  emit("TEXT_MESSAGE_START", { messageId: "ici", role: "assistant" });
  emit("TEXT_MESSAGE_CONTENT", { messageId: "ici", delta: "Je " });
  emit("TEXT_MESSAGE_CONTENT", { messageId: "ici", delta: "lis." });
  emit("TEXT_MESSAGE_END", { messageId: "ici" });
  emit("TOOL_CALL_ARGS", { toolCallId: "lent", delta: "1}" });
  emit("TOOL_CALL_END", { toolCallId: "lent" });
  emit("TOOL_CALL_RESULT", {
    toolCallId: "lent",
    role: "tool",
    messageId: "resultat",
    content: "fait",
  });
  emit("TEXT_MESSAGE_START", { messageId: "plus-tard", role: "assistant" });
  emit("TEXT_MESSAGE_CONTENT", {
    messageId: "plus-tard",
    delta: "Pas suivant.",
  });
  emit("TEXT_MESSAGE_END", { messageId: "plus-tard" });
  // Un autre pas sert de repère après le résultat et ne rejoint pas la reprise.
  emit("TOOL_CALL_START", {
    toolCallId: "autre",
    toolCallName: "autre",
    parentMessageId: "autre-pas",
  });
  emit("TOOL_CALL_ARGS", { toolCallId: "autre", delta: "{}" });
  emit("TOOL_CALL_END", { toolCallId: "autre" });
  await capture("autre");
  valider.resolve();
  await expect(action).rejects.toBeInstanceOf(HeadlessToolSuspension);
  await fin;
  expect(reprise?.map((message) => message.id)).toEqual(["q", "ici", "pas"]);
  expect(reprise?.[1]?.content).toBe("Je lis.");
  expect(reprise?.[2]).toMatchObject({
    toolCalls: [
      { id: "lent", function: { arguments: '{"x":1}' } },
      { id: "pret", function: { arguments: "{}" } },
    ],
  });
});

for (const parent of ["absent", "distinct"] as const)
  for (const apres of [false, true])
    test(`une écriture parallèle avec parent ${parent} commencée ${apres ? "après" : "avant"} la validation reste signalée à la reprise (#535)`, async () => {
      const { executer, emit, fin, debut } = entrelaces(true, parent, apres);
      const entree = Promise.withResolvers<void>();
      const valider = Promise.withResolvers<void>();
      let reprise: Message[] = [];
      const validation = executer(async () => {
        entree.resolve();
        await valider.promise;
        const snapshot = currentApprovalContext();
        if (!snapshot) throw new Error("Validation hors contexte");
        expect(
          snapshot.messages.flatMap((m) =>
            m.role === "assistant" ? (m.toolCalls?.map((c) => c.id) ?? []) : [],
          ),
        ).not.toContain("lent");
        reprise = turnMessages({
          seeded: [],
          historicIds: new Set(),
          turn: input.messages[0],
          continuation: {
            snapshot,
            messageId: "r",
            result: { content: "accord" },
          },
        }).messages;
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
        });
      });
      await entree.promise;
      if (apres) debut("ecriture", "{}");
      emit("TOOL_CALL_END", { toolCallId: "ecriture" });
      let executions = 0;
      await executer(async () => {
        executions++;
      }, "ecriture");
      valider.resolve();
      await expect(validation).rejects.toBeInstanceOf(HeadlessToolSuspension);
      await fin;
      expect(executions).toBe(1);
      const reponses = reprise.flatMap((m) =>
        m.role === "tool" ? [[m.toolCallId, m.content]] : [],
      );
      expect(reponses).toHaveLength(2);
      expect(reponses).toContainEqual(["ecriture", MAYBE_RUN]);
      expect(reponses).toContainEqual(["pret", "accord"]);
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

for (const issue of ["appel complet", "appel incomplet", "annulation"] as const)
  test(`sans navigateur, seul un appel complet est délégué après la fin du pas (${issue})`, async () => {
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
    class Pas extends AbstractAgent {
      run(input: RunAgentInput) {
        const ids = { runId: input.runId, threadId: input.threadId };
        // Une réponse du client permet au modèle de finir au pas suivant.
        if (input.messages.some((message) => message.role === "tool"))
          return of(
            { type: "RUN_STARTED", ...ids },
            { type: "RUN_FINISHED", ...ids },
          ) as Observable<BaseEvent>;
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
              ...(issue === "appel complet"
                ? [{ type: "TOOL_CALL_END", toolCallId: "lent" }]
                : []),
              {
                type: "RUN_FINISHED",
                ...ids,
                ...(issue === "annulation"
                  ? { outcome: { type: "cancelled" } }
                  : {}),
              },
            ) as Observable<BaseEvent>,
        );
      }
    }
    const events = await lastValueFrom(
      outils.run(input, new Pas()).pipe(toArray()),
    );
    if (issue === "appel complet") {
      expect(executions).toBe(1);
      expect(
        events.filter(
          (e) => e.type === "TOOL_CALL_RESULT" && e.toolCallId === "lent",
        ),
      ).toHaveLength(1);
      expect(events.at(-1)?.type).toBe("RUN_FINISHED");
      return;
    }
    expect(executions).toBe(0);
    expect(events.some((e) => e.toolCallId === "lent")).toBe(false);
    if (issue === "annulation")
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

for (const raison of [
  "annulation",
  "Stop",
  "fin normale",
  "erreur",
  "fermeture",
  "désabonnement",
] as const)
  test(`un appel capturé mais invoqué après ${raison} ne part plus`, async () => {
    const {
      executer,
      terminer,
      arreter,
      fin,
      capture,
      desabonner,
      fermer,
      echouer,
    } = entrelaces();
    await capture();
    if (raison === "Stop") arreter();
    else if (raison === "désabonnement") desabonner();
    else if (raison === "fermeture") fermer();
    else if (raison === "erreur") echouer();
    else terminer(raison === "annulation" ? "annulation" : "suite");
    if (raison === "erreur") await expect(fin).rejects.toThrow("Flux rompu.");
    else await fin;
    let executions = 0;
    await expect(
      executer(async () => {
        executions++;
      }),
    ).rejects.toThrow("stopped");
    expect(executions).toBe(0);
  });

for (const voisin of [false, true])
  test(`dès l’annulation à la source, aucun départ pendant le traitement de la file AG-UI (voisin : ${voisin})`, async () => {
    const { executer, terminer, fin, capture } = entrelaces(voisin);
    await capture();
    terminer("annulation");
    let executions = 0;
    // Invoquer l'outil immédiatement, sans attendre la consommation du RUN_FINISHED.
    const action = executer(async () => {
      executions++;
    });
    await expect(action).rejects.toThrow("stopped");
    const events = await fin;
    expect(events.at(-1)).toMatchObject({
      type: "RUN_FINISHED",
      outcome: { type: "cancelled" },
    });
    expect(executions).toBe(0);
  });

test("une validation déjà partie ne remplace pas l’annulation en file", async () => {
  const { executer, terminer, fin } = entrelaces();
  const entree = Promise.withResolvers<void>();
  const retour = Promise.withResolvers<void>();
  const action = executer(async () => {
    entree.resolve();
    await retour.promise;
    throw new HeadlessToolSuspension("Valider ?", {
      kind: "approval",
      requestId: "carte",
    });
  });
  await entree.promise;
  terminer("annulation");
  retour.resolve();
  await expect(action).rejects.toBeInstanceOf(HeadlessToolSuspension);
  const events = await fin;
  expect(
    events.some((event) => event.name === "openbot.headless.waiting"),
  ).toBe(false);
  expect(events.at(-1)).toMatchObject({
    type: "RUN_FINISHED",
    outcome: { type: "cancelled" },
  });
});

test("Stop entre la capture et la microtâche de l’outil empêche son départ", async () => {
  const { executer, arreter, fin, capture } = entrelaces();
  await capture();
  let executions = 0;
  const lancement = executer(async () => {
    executions++;
  });
  queueMicrotask(arreter);
  await expect(lancement).rejects.toThrow("stopped");
  await fin;
  expect(executions).toBe(0);
});

for (const parent of ["pas", undefined])
  test(`le texte entrelacé passe immédiatement et garde sa place dans la reprise (parent : ${parent ?? "absent"})`, async () => {
    const scope = nativeRunScope();
    const flux = new Subject<BaseEvent>();
    const pret = Promise.withResolvers<void>();
    const texte = Promise.withResolvers<void>();
    class Agent extends AbstractAgent {
      run(input: RunAgentInput) {
        return nativeApprovalRun(
          input,
          () => {
            pret.resolve();
            return flux;
          },
          scope,
        );
      }
    }
    const agent = new Agent({ initialMessages: input.messages });
    agent.threadId = input.threadId;
    const fin = agent.runAgent(
      { runId: input.runId },
      {
        onEvent: ({ event }) => {
          if (event.type === "TEXT_MESSAGE_CONTENT") texte.resolve();
        },
      },
    );
    await pret.promise;
    const ids = { runId: input.runId, threadId: input.threadId };
    const emit = (event: Record<string, unknown>) =>
      flux.next(event as BaseEvent);
    emit({ type: "RUN_STARTED", ...ids });
    emit({
      type: "TOOL_CALL_START",
      toolCallId: "appel",
      toolCallName: "lire",
      ...(parent ? { parentMessageId: parent } : {}),
    });
    emit({ type: "TOOL_CALL_ARGS", toolCallId: "appel", delta: "{}" });
    emit({ type: "TEXT_MESSAGE_START", messageId: "texte", role: "assistant" });
    emit({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "texte",
      delta: "Je lis.",
    });
    emit({ type: "TEXT_MESSAGE_END", messageId: "texte" });
    await texte.promise;
    emit({ type: "TOOL_CALL_END", toolCallId: "appel" });
    emit({ type: "TEXT_MESSAGE_START", messageId: "suite", role: "assistant" });
    emit({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "suite",
      delta: "Je poursuis.",
    });
    emit({ type: "TEXT_MESSAGE_END", messageId: "suite" });
    emit({
      type: "TOOL_CALL_START",
      toolCallId: "suivant",
      toolCallName: "lire",
      parentMessageId: "autre",
    });
    emit({ type: "TOOL_CALL_ARGS", toolCallId: "suivant", delta: "{}" });
    emit({ type: "TOOL_CALL_END", toolCallId: "suivant" });
    const reprise = await withinNativeRun(scope, () =>
      executeNativeApprovalTool(
        "lire",
        {},
        "suivant",
        undefined,
        async () => currentApprovalContext()?.messages,
      ),
    )();
    emit({ type: "RUN_FINISHED", ...ids });
    flux.complete();
    await fin;
    expect(agent.messages.map((m) => m.id)).toEqual([
      "q",
      "texte",
      parent ?? "appel",
      "suite",
      "autre",
    ]);
    expect(reprise?.map((m) => m.id)).toEqual(agent.messages.map((m) => m.id));
  });

// #1154. La validation coupe le texte entre son START et son END, pendant
// qu’un autre appel, encore incomplet, retient l’appel prêt à publier.
for (const fragment of ["Je lis.", ""])
  test(`une seule validation clôt le texte et permet la reprise (fragment : « ${fragment} »)`, async () => {
    const { executer, fin, vus } = entrelaces(true, "commun", false, fragment);
    let reprise: Message[] = [];
    let executions = 0;
    await expect(
      executer(async () => {
        executions++;
        reprise = structuredClone(currentApprovalContext()?.messages ?? []);
        expect(vus.at(-1)?.type).toBe(
          fragment ? "TEXT_MESSAGE_CONTENT" : "TEXT_MESSAGE_START",
        );
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
          continuation: currentApprovalContext(),
        });
      }),
    ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    const events = await fin;
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      ...(fragment ? ["TEXT_MESSAGE_CONTENT"] : []),
      "TOOL_CALL_START",
      "TOOL_CALL_ARGS",
      "TOOL_CALL_END",
      "TEXT_MESSAGE_END",
      "CUSTOM",
      "RUN_FINISHED",
    ]);
    expect(events.at(-2)).toMatchObject({
      name: "openbot.headless.waiting",
      value: { requestId: "carte" },
    });
    expect(events.at(-1)?.outcome).toMatchObject({
      type: "interrupt",
      interrupts: [{ id: "pret" }],
    });
    class Lecture extends AbstractAgent {
      run(tour: RunAgentInput) {
        if (!tour.resume?.length) return of(...events);
        const ids = { runId: tour.runId, threadId: tour.threadId };
        return nativeApprovalRun(
          tour,
          () =>
            of(
              { type: "RUN_STARTED", ...ids },
              {
                type: "TOOL_CALL_RESULT",
                messageId: "resultat",
                toolCallId: tour.resume?.[0]?.interruptId,
                content: "Fait.",
              },
              {
                type: "TEXT_MESSAGE_START",
                messageId: "suite",
                role: "assistant",
              },
              {
                type: "TEXT_MESSAGE_CONTENT",
                messageId: "suite",
                delta: "Terminé.",
              },
              { type: "TEXT_MESSAGE_END", messageId: "suite" },
              { type: "RUN_FINISHED", ...ids },
            ) as Observable<BaseEvent>,
        );
      }
    }
    const agent = new Lecture({
      initialMessages: input.messages,
      threadId: input.threadId,
    });
    await agent.runAgent({ runId: input.runId });
    expect(agent.messages).toEqual(reprise);
    expect(reprise.map((m) => m.id)).toEqual(["q", "texte", "pas"]);
    expect(reprise[1]?.content).toBe(fragment);
    await agent.runAgent({
      runId: "reprise",
      resume: [{ interruptId: "pret", status: "resolved", payload: "Fait." }],
    });
    expect(agent.messages.map((m) => m.id)).toEqual([
      "q",
      "texte",
      "pas",
      "resultat",
      "suite",
    ]);
    expect(agent.messages[1]?.content).toBe(fragment);
    await expect(
      executer(async () => {
        executions++;
      }),
    ).rejects.toThrow("stopped");
    expect(executions).toBe(1);
  });

for (const raison of ["annulation", "Stop", "coupure", "erreur"] as const)
  test(`le texte se ferme une seule fois sans perdre la cause de l’arrêt (${raison})`, async () => {
    const { capture, arreter, terminer, fermer, echouer, fin, vus } =
      entrelaces(true, "commun", false, "Début");
    await capture();
    if (raison === "erreur") {
      echouer();
      await expect(fin).rejects.toThrow("Flux rompu.");
      expect(vus.at(-1)).toMatchObject({
        type: "RUN_ERROR",
        message: "Flux rompu.",
      });
    } else {
      if (raison === "annulation") terminer("annulation");
      else if (raison === "Stop") arreter();
      else fermer();
      await fin;
      if (raison === "annulation")
        expect(vus.at(-1)).toMatchObject({
          type: "RUN_FINISHED",
          outcome: { type: "cancelled" },
        });
    }
    expect(
      vus
        .filter((e) => e.type.startsWith("TEXT_MESSAGE"))
        .map((e) => [e.type, e.messageId, e.delta]),
    ).toEqual([
      ["TEXT_MESSAGE_START", "texte", undefined],
      ["TEXT_MESSAGE_CONTENT", "texte", "Début"],
      ["TEXT_MESSAGE_END", "texte", undefined],
    ]);
    expect(vus.some((e) => e.toolCallId === "lent")).toBe(false);
  });

test("une fin normale ne répare pas le texte incomplet après RUN_FINISHED", async () => {
  const { fin, terminer } = entrelaces(false, "commun", false, "Début");
  terminer("incomplet");
  const events = await fin;
  expect(events.at(-1)?.type).toBe("RUN_FINISHED");
  await expect(
    lastValueFrom(of(...events).pipe(verifyEvents())),
  ).rejects.toThrow("texte");
});

for (const texteInitial of [false, true])
  test(`un voisin terminé après le changement de pas ne rapporte pas le texte tardif de son parent (texte initial : ${texteInitial})`, async () => {
    const { executer, emit, capture, fin, debut } = entrelaces(false);
    const entree = Promise.withResolvers<void>();
    const valider = Promise.withResolvers<void>();
    let reprise: Message[] = [];
    const action = executer(async () => {
      entree.resolve();
      await valider.promise;
      reprise = structuredClone(currentApprovalContext()?.messages ?? []);
      throw new HeadlessToolSuspension("Valider ?", {
        kind: "approval",
        requestId: "carte",
      });
    });
    await entree.promise;
    debut("lecture", "{}");
    emit("TOOL_CALL_END", { toolCallId: "lecture" });
    emit("TOOL_CALL_START", {
      toolCallId: "voisin",
      toolCallName: "mcp__mail__send",
      parentMessageId: "parent",
    });
    emit("TOOL_CALL_ARGS", { toolCallId: "voisin", delta: "{}" });
    const texte = (delta: string) => {
      emit("TEXT_MESSAGE_START", { messageId: "parent", role: "assistant" });
      emit("TEXT_MESSAGE_CONTENT", { messageId: "parent", delta });
      emit("TEXT_MESSAGE_END", { messageId: "parent" });
    };
    if (texteInitial) texte("Au bon pas.");
    emit("TOOL_CALL_RESULT", {
      toolCallId: "lecture",
      role: "tool",
      messageId: "resultat",
      content: "Fait.",
    });
    texte("Pas suivant.");
    emit("TOOL_CALL_END", { toolCallId: "voisin" });
    await capture("voisin");
    valider.resolve();
    await expect(action).rejects.toBeInstanceOf(HeadlessToolSuspension);
    await fin;
    expect(reprise.map((m) => m.id)).toEqual(["q", "pas", "parent"]);
    expect(reprise[2]).toMatchObject({
      role: "assistant",
      toolCalls: [{ id: "voisin" }],
    });
    expect(reprise[2]?.content).toBe(texteInitial ? "Au bon pas." : undefined);
  });

// #2100. Le fournisseur lance les vingt outils d'un pas d'un coup ; leurs événements arrivent ensuite.
test("une carte sur vingt appels garde les vingt à la reprise, même annoncés après elle", async () => {
  const flux = new Subject<BaseEvent>();
  const scope = nativeRunScope();
  const fin = lastValueFrom(
    nativeApprovalRun(input, () => flux, scope).pipe(toArray()),
  );
  const emit = (type: string, champs: Record<string, unknown>) =>
    flux.next({ type, ...champs } as BaseEvent);
  emit("RUN_STARTED", { threadId: input.threadId, runId: input.runId });
  const ids = Array.from({ length: 20 }, (_, index) => `appel-${index + 1}`);
  let reprise: Message[] | undefined;
  const faits: string[] = [];
  const executer = withinNativeRun(scope, (id: string) =>
    executeNativeApprovalTool(id, {}, id, undefined, async () => {
      if (id === ids[0]) {
        // La carte s'enregistre ici, telle que le magasin la garde.
        reprise = structuredClone(currentApprovalContext()?.messages);
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
        });
      }
      faits.push(id);
      return "fait";
    }),
  );
  const appels = ids.map((id) => executer(id).catch((error) => error));
  for (const toolCallId of ids) {
    emit("TOOL_CALL_START", {
      toolCallId,
      toolCallName: toolCallId,
      parentMessageId: "pas",
    });
    emit("TOOL_CALL_ARGS", { toolCallId, delta: "{}" });
    emit("TOOL_CALL_END", { toolCallId });
    // Un événement par tour de boucle : la carte ne doit pas partir entre deux.
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await Promise.all(appels);
  const publies = await fin;
  const relus = reprise?.flatMap((message) =>
    message.role === "assistant"
      ? (message.toolCalls ?? []).map((appel) => appel.id)
      : [],
  );
  expect(relus).toEqual(ids);
  // Rien de fait hors de ce que la reprise relit, et la conversation les porte tous.
  expect(relus).toEqual(expect.arrayContaining(faits));
  expect(
    publies.filter((event) => event.type === "TOOL_CALL_END"),
  ).toHaveLength(20);
});

test("un appel lancé que le fil n'annonce jamais échoue seul, et ne retient pas la carte sans fin", async () => {
  const { executer, terminer, fin } = entrelaces(false);
  const perdu = executer(async () => {}, "jamais-annonce").catch(
    (error: Error) => error.message,
  );
  let parti = false;
  await executer(async () => {
    parti = true;
  });
  expect(parti).toBe(true);
  expect(await perdu).toContain("not emitted");
  terminer("incomplet");
  await fin;
});

test("un appel lancé que le fil n'annonce jamais ne retarde que le pas où il est lancé", async () => {
  const flux = new Subject<BaseEvent>();
  const scope = nativeRunScope();
  const fin = lastValueFrom(
    nativeApprovalRun(input, () => flux, scope).pipe(toArray()),
  );
  const emit = (type: string, champs: Record<string, unknown> = {}) =>
    flux.next({ type, ...champs } as BaseEvent);
  const bornes = { threadId: input.threadId, runId: input.runId };
  emit("RUN_STARTED", bornes);
  const executer = withinNativeRun(scope, (id: string) =>
    executeNativeApprovalTool(id, {}, id, undefined, async () => "fait"),
  );
  const etape = async (toolCallId: string) => {
    emit("TOOL_CALL_START", { toolCallId, toolCallName: "lire" });
    emit("TOOL_CALL_END", { toolCallId });
    const debut = performance.now();
    expect(await executer(toolCallId)).toBe("fait");
    return performance.now() - debut;
  };
  const perdu = executer("jamais-annonce").catch((error: Error) => error);
  await etape("premier");
  expect(await perdu).toBeInstanceOf(Error);
  // Le délai d'un appel perdu est de deux secondes : aucun pas suivant ne le repaie.
  expect(await etape("deuxieme")).toBeLessThan(1_000);
  emit("RUN_FINISHED", bornes);
  flux.complete();
  await fin;
});
