// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  type BaseEvent,
  type Message,
  type RunAgentInput,
  verifyEvents,
} from "@ag-ui/client";
import { isMaybeRun } from "@openbot/shared/approval-outcomes";
import { lastValueFrom, Observable, of, Subject, tap, toArray } from "rxjs";
import {
  type ApprovalContinuation,
  currentApprovalContext,
} from "../src/continuation";
import { HeadlessToolSuspension } from "../src/headless-tools";
import {
  executeNativeApprovalTool,
  nativeApprovalRun,
  nativeRunScope,
  withinNativeRun,
} from "../src/native-approval";
import { turnMessages } from "../src/run-turn";

/**
 * Escouade (#1463) : deux écritures demandées dans le même pas par un collègue IA intégré, une
 * création dans Docs et un dépôt dans Fichiers. Le dépôt atteint sa carte le premier et suspend le
 * tour (`suspend`), qui arrête le fournisseur : son démontage fait tomber le signal de tous les
 * appels du pas (l'`abortController` de l'agent intégré de CopilotKit), et la lecture d'avant la
 * carte de Docs, coupée, refuse la création, sans carte. Ce refus revenait, mais n'était plus
 * transmis : le fil, puis la reprise (`notRunBeside`), disaient la création « peut-être faite ».
 *
 * Ce qui est tenu : la réponse d'un voisin terminé est transmise avant l'interruption, et la reprise
 * la garde ; jamais celle de l'appel qui attend, d'un voisin qui a échoué ou qui attend lui aussi,
 * ni d'un appel dont la fin n'a pas été publiée.
 */

const input: RunAgentInput = {
  threadId: "conversation",
  runId: "tour",
  state: {},
  messages: [
    {
      id: "q",
      role: "user",
      content: "Crée la synthèse dans Docs et dépose sa copie dans Fichiers.",
    },
  ],
  tools: [],
  context: [],
  forwardedProps: {},
};

const DEPOT = "mcp__lasuite-drive__upload_file";
const CREATION = "mcp__lasuite-docs__create_document";
/** Ce que rend un appel d'application refusé avant sa carte : une phrase, pas une exception. */
const REFUS =
  "Refused. L'appel a été arrêté avant d'aboutir, avec le tour du collègue IA (bouton Stop, pause ou délai du tour) : Docs n'a rien rendu, et rien n'y a été écrit.";

function tour() {
  const scope = nativeRunScope();
  const flux = new Subject<BaseEvent>();
  // Ce que le démontage de l'agent intégré fait tomber : le signal de chaque outil du pas.
  const arret = new AbortController();
  const source = () =>
    new Observable<BaseEvent>((abonne) => {
      const abonnement = flux.subscribe(abonne);
      return () => {
        arret.abort();
        abonnement.unsubscribe();
      };
    });
  const vus: BaseEvent[] = [];
  const fin = lastValueFrom(
    nativeApprovalRun(input, source, scope).pipe(
      tap((event) => vus.push(event)),
      toArray(),
    ),
  );
  const emit = (type: string, champs: Record<string, unknown>) =>
    flux.next({ type, ...champs } as BaseEvent);
  emit("RUN_STARTED", { threadId: input.threadId, runId: input.runId });
  const appel = (toolCallId: string, toolCallName: string, fini = true) => {
    emit("TOOL_CALL_START", {
      toolCallId,
      toolCallName,
      parentMessageId: "pas",
    });
    emit("TOOL_CALL_ARGS", { toolCallId, delta: "{}" });
    if (fini) emit("TOOL_CALL_END", { toolCallId });
  };
  const executer = withinNativeRun(
    scope,
    (toolCallId: string, action: () => Promise<string>) =>
      executeNativeApprovalTool(toolCallId, {}, toolCallId, undefined, action),
  );
  /** Une lecture d'avant la carte, qui ne finit que quand le tour est arrêté. */
  const lectureCoupee = (entree: PromiseWithResolvers<void>, reponse: string) =>
    executer("docs", async () => {
      entree.resolve();
      await new Promise<void>((fini) => {
        if (arret.signal.aborted) fini();
        else
          arret.signal.addEventListener("abort", () => fini(), { once: true });
      });
      return reponse;
    });
  /** Le dépôt, qui atteint sa carte et suspend le tour ; rend l'instantané de la reprise. */
  const carte = () => {
    let instantane: ApprovalContinuation | undefined;
    const ouverte = Promise.withResolvers<void>();
    const attente = executer("fichiers", async () => {
      instantane = currentApprovalContext();
      ouverte.resolve();
      throw new HeadlessToolSuspension("Valider le dépôt ?", {
        kind: "approval",
        requestId: "carte-fichiers",
      });
    });
    return { attente, ouverte: ouverte.promise, instantane: () => instantane };
  };
  return { fin, vus, arret, appel, executer, lectureCoupee, carte, emit };
}

const resultats = (vus: BaseEvent[]) =>
  vus.flatMap((event) =>
    event.type === "TOOL_CALL_RESULT"
      ? [[event.toolCallId, event.content] as const]
      : [],
  );

test("#1463 : la création arrêtée avant sa carte par la carte du dépôt est dite non faite, au fil comme à la reprise", async () => {
  const { fin, vus, arret, appel, lectureCoupee, carte } = tour();
  appel("fichiers", DEPOT);
  appel("docs", CREATION);
  const entree = Promise.withResolvers<void>();
  const creation = lectureCoupee(entree, REFUS);
  await entree.promise;
  const depot = carte();
  await expect(depot.attente).rejects.toBeInstanceOf(HeadlessToolSuspension);
  expect(await creation).toBe(REFUS);
  const events = await fin;
  // Le tour arrêté par la carte a bien coupé la lecture de son voisin.
  expect(arret.signal.aborted).toBe(true);

  // La réponse de la création entre dans la conversation, une fois, avant l'attente et la fin.
  expect(resultats(vus)).toEqual([["docs", JSON.stringify(REFUS)]]);
  const types = events.map((event) => event.type);
  const reponse = events.findIndex(
    (event) => event.type === "TOOL_CALL_RESULT",
  );
  expect(reponse).toBeGreaterThan(
    events.findIndex(
      (event) => event.type === "TOOL_CALL_END" && event.toolCallId === "docs",
    ),
  );
  expect(reponse).toBeLessThan(types.indexOf("CUSTOM"));
  expect(types.at(-1)).toBe("RUN_FINISHED");
  expect(events.at(-1)).toMatchObject({ outcome: { type: "interrupt" } });
  await lastValueFrom(of(...events).pipe(verifyEvents(), toArray()));

  // La reprise, après l'accord du dépôt, garde cette réponse : jamais « peut-être exécuté ».
  const snapshot = depot.instantane();
  if (!snapshot) throw new Error("Pas d'instantané de reprise");
  const conversation: Message[] = [
    ...input.messages,
    {
      id: "pas",
      role: "assistant",
      toolCalls: [
        {
          id: "fichiers",
          type: "function",
          function: { name: DEPOT, arguments: "{}" },
        },
        {
          id: "docs",
          type: "function",
          function: { name: CREATION, arguments: "{}" },
        },
      ],
    },
    {
      id: "reponse-docs",
      role: "tool",
      toolCallId: "docs",
      content: JSON.stringify(REFUS),
    },
  ];
  const reprise = turnMessages({
    seeded: [],
    historicIds: new Set(),
    turn: input.messages[0] as Message,
    continuation: {
      snapshot,
      messageId: "r",
      result: { content: "Fichier déposé." },
    },
    stored: conversation,
  }).messages;
  const docs = reprise.filter(
    (message) => message.role === "tool" && message.toolCallId === "docs",
  );
  expect(docs).toHaveLength(1);
  expect(docs[0]?.content).toBe(JSON.stringify(REFUS));
  expect(isMaybeRun(String(docs[0]?.content))).toBe(false);
});

test("#1463 : rien n'est transmis pour l'appel qui attend, un voisin en échec, un voisin qui attend aussi, ni un appel inachevé", async () => {
  const { fin, vus, appel, executer, carte } = tour();
  appel("fichiers", DEPOT);
  appel("panne", CREATION);
  appel("seconde-carte", CREATION);
  appel("inacheve", CREATION, false);
  const panneEntree = Promise.withResolvers<void>();
  const panneSuite = Promise.withResolvers<void>();
  // Chaque issue est observée dès le départ : un rejet laissé seul ferait échouer le test.
  const panne = executer("panne", async () => {
    panneEntree.resolve();
    await panneSuite.promise;
    throw new Error("Le réseau est tombé.");
  }).then(
    () => null,
    (error: unknown) => error,
  );
  const secondeEntree = Promise.withResolvers<void>();
  const secondeSuite = Promise.withResolvers<void>();
  const seconde = executer("seconde-carte", async () => {
    secondeEntree.resolve();
    await secondeSuite.promise;
    throw new HeadlessToolSuspension("Valider la création ?", {
      kind: "approval",
      requestId: "carte-docs",
    });
  }).then(
    () => null,
    (error: unknown) => error,
  );
  await Promise.all([panneEntree.promise, secondeEntree.promise]);
  const depot = carte();
  const attente = depot.attente.then(
    () => null,
    (error: unknown) => error,
  );
  // La carte du dépôt s'ouvre la première, ses voisins encore en route : elle attend d'abord que les
  // appels lancés soient tous annoncés (#2100).
  await depot.ouverte;
  panneSuite.resolve();
  secondeSuite.resolve();
  expect(await attente).toBeInstanceOf(HeadlessToolSuspension);
  expect(String(await panne)).toContain("Le réseau est tombé.");
  expect(await seconde).toBeInstanceOf(HeadlessToolSuspension);
  const events = await fin;
  expect(resultats(vus)).toEqual([]);
  expect(
    events.some(
      (event) =>
        event.type === "TOOL_CALL_END" && event.toolCallId === "inacheve",
    ),
  ).toBe(false);
});
