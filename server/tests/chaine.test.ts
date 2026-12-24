// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { ESSAI_PROP, PASSAGE_PROP } from "@openbot/toolkit/etape-reprise";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY, Observable } from "rxjs";
import { enterpriseControls } from "../src/admin/controls";
import { createEnterpriseGate } from "../src/admin/gate";
import {
  mintRunAssertion,
  readRunAssertion,
} from "../src/agents/callback-token";
import {
  avecChaine,
  CHAINE_PROP,
  type ChainesDesRuns,
  chaineCourante,
  installerChainesDesRuns,
  installerLecteurDeReprise,
  type LecteurDeReprise,
  ouvrirChaine,
  REPRISE_PROP,
  type RunDuNavigateur,
  SOUS_FIL_PROP,
  sansChaine,
} from "../src/agents/chaine";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import type { HandoffWork } from "../src/agents/handoff-runner";
import { handoffDeliveryRunAssertion } from "../src/agents/handoff-signing";
import { createSubagents } from "../src/agents/subagent";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { approvalAction } from "../src/approvals/types";
import {
  type AuditEventInput,
  type AuditStore,
  recordAuditEvent,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";

/**
 * Escouade (#83) : l'identifiant de chaîne, sans base de données. Qu'il naît à chaque porte
 * d'admission, qu'il se garde à travers une consultation, un relais et une reprise, qu'une chaîne
 * écrite par le navigateur n'est jamais lue, et que le registre l'écrit dans chaque entrée.
 * La base (validations, relance après une carte, filtre du registre, suivi) est dans
 * `chaine.integration.test.ts`.
 */

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const UNE = "11111111-1111-4111-8111-111111111111";
const AUTRE = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  installerLecteurDeReprise(undefined);
  installerChainesDesRuns(undefined);
});

function registre() {
  const rows: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (event) => {
      rows.push(event);
    },
  };
  return { rows, store };
}

const continuation = (forwardedProps: unknown) => ({
  runId: "run-1",
  threadId: "thread-1",
  toolCallId: "call-1",
  toolName: "outil",
  args: {},
  messages: [],
  state: {},
  context: [],
  forwardedProps,
});

describe("la fonction commune aux deux portes", () => {
  test("garde la chaîne que le tour porte, en ouvre une sinon", () => {
    expect(ouvrirChaine(UNE)).toBe(UNE);
    const neuve = ouvrirChaine();
    expect(neuve).toMatch(/^[0-9a-f-]{36}$/);
    expect(ouvrirChaine()).not.toBe(neuve);
    // Une valeur mal formée n'est pas une chaîne.
    expect(ouvrirChaine("pas-une-chaine")).not.toBe("pas-une-chaine");
  });

  test("une chaîne et une reprise venues du navigateur sont retirées", () => {
    expect(
      sansChaine({ [CHAINE_PROP]: UNE, [REPRISE_PROP]: "x", fuseau: "Europe" }),
    ).toEqual({ fuseau: "Europe" });
  });

  test("un lien de sous-agent venu du navigateur est retiré (#202)", () => {
    expect(
      sansChaine({
        [SOUS_FIL_PROP]: { parent: "p", appel: "a" },
        fuseau: "Europe",
      }),
    ).toEqual({ fuseau: "Europe" });
  });

  test("un passage de reprise venu du navigateur est retiré (#1848)", () => {
    expect(sansChaine({ [ESSAI_PROP]: ["message"], fuseau: "Europe" })).toEqual(
      { fuseau: "Europe" },
    );
    expect(sansChaine({ [PASSAGE_PROP]: "message", fuseau: "Europe" })).toEqual(
      { fuseau: "Europe" },
    );
  });

  test("elle est signée dans l'assertion du tour, à côté de la profondeur", () => {
    const signee = mintRunAssertion(
      { botId: "b", actorId: "p", runId: "r", depth: 1, chaine: UNE },
      KEY,
    );
    expect(readRunAssertion(signee, KEY)).toMatchObject({
      depth: 1,
      chaine: UNE,
    });
    const malFormee = mintRunAssertion(
      { botId: "b", actorId: "p", runId: "r", chaine: "n'importe quoi" },
      KEY,
    );
    const lue = readRunAssertion(malFormee, KEY);
    expect(lue).toMatchObject({ botId: "b", actorId: "p", runId: "r" });
    expect(lue).not.toHaveProperty("chaine");
  });
});

describe("le registre écrit la chaîne dans chaque entrée", () => {
  test("celle de l'appel d'outil en cours, celle d'une portée, ou celle que l'entrée nomme", async () => {
    const { rows, store } = registre();
    const entree = (payload: Record<string, unknown> = {}) =>
      recordAuditEvent(store, {
        eventType: "mcp.call_succeeded",
        targetType: "mcp_tool",
        payload,
      });
    await withApprovalContext(
      continuation({ [CHAINE_PROP]: UNE }) as never,
      () => entree(),
    );
    await avecChaine(AUTRE, () => entree());
    await avecChaine(AUTRE, () => entree({ chaine: UNE }));
    await entree();
    expect(rows.map((row) => row.payload.chaine)).toEqual([
      UNE,
      AUTRE,
      UNE,
      undefined,
    ]);
  });
});

/** Un coureur de tours sans navigateur, la porte du serveur, et ce que le tour a reçu. */
function coureur() {
  const inputs: RunAgentInput[] = [];
  const runTurn = createTurnRunner({
    admission: serverTurnAdmission,
    intelligence: {
      getOrCreateThread: async () => undefined,
      getThreadMessages: async () => ({ messages: [] }),
      ɵacquireThreadLock: async () => undefined,
      ɵrenewThreadLock: async () => undefined,
      ɵcleanupThreadLock: async () => undefined,
    } as never,
    runner: {
      run: (request: { agent: AbstractAgent; input: RunAgentInput }) => {
        inputs.push(request.input);
        return new Observable<BaseEvent>((subscriber) => {
          request.agent.messages = [
            ...request.agent.messages,
            { id: randomUUID(), role: "assistant", content: "Fait." },
          ] as Message[];
          subscriber.complete();
        });
      },
      stop: async () => true,
    } as never,
    buildAgentFor: async () => new Silencieux(),
  });
  return { inputs, runTurn };
}

/** La chaîne posée sur un tour, telle que son coureur l'a reçue. */
function chaineDuTour(input: { forwardedProps?: unknown } | undefined) {
  return (input?.forwardedProps as Record<string, string> | undefined)?.[
    CHAINE_PROP
  ];
}

class Silencieux extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

const tour = {
  ownerUserId: "personne-1",
  routineId: "routine-1",
  agentId: "collegue-1",
  threadId: "thread-1",
  instruction: "Fais-le.",
};

describe("un tour sans navigateur", () => {
  test("ouvre une chaîne à son admission, une par tour", async () => {
    const { inputs, runTurn } = coureur();
    await runTurn(tour);
    await runTurn(tour);
    const [a, b] = inputs.map((input) => chaineDuTour(input));
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });

  test("garde celle qu'il porte, et celle de la validation qu'il reprend", async () => {
    const { inputs, runTurn } = coureur();
    await runTurn({ ...tour, chain: UNE });
    await runTurn({
      ...tour,
      continuation: {
        snapshot: continuation({ [CHAINE_PROP]: AUTRE }) as never,
        result: { content: "fait" },
        messageId: "approval:1",
      },
    });
    expect(inputs.map((input) => chaineDuTour(input))).toEqual([UNE, AUTRE]);
  });
});

describe("une consultation porte la chaîne de la demande qui la lance", () => {
  test("le tour du sous-agent reçoit la chaîne du tour parent", async () => {
    const { inputs } = coureur();
    const subagents = createSubagents({
      turn: {
        admission: serverTurnAdmission,
        intelligence: {
          getOrCreateThread: async () => undefined,
          getThreadMessages: async () => ({ messages: [] }),
          ɵacquireThreadLock: async () => undefined,
          ɵrenewThreadLock: async () => undefined,
          ɵcleanupThreadLock: async () => undefined,
        } as never,
        runner: {
          run: (request: { agent: AbstractAgent; input: RunAgentInput }) => {
            inputs.push(request.input);
            return new Observable<BaseEvent>((subscriber) => {
              request.agent.messages = [
                ...request.agent.messages,
                { id: randomUUID(), role: "assistant", content: "Trouvé." },
              ] as Message[];
              subscriber.complete();
            });
          },
          stop: async () => true,
        } as never,
      },
      buildAgentFor: async () => new Silencieux(),
      withdrawApprovals: async () => undefined,
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
    });
    const outil = subagents.toolForRun({
      actorId: "personne-1",
      botId: "collegue-1",
      threadId: "thread-1",
      initiator: { kind: "person" },
    });
    const sortie = await withApprovalContext(
      continuation({ [CHAINE_PROP]: UNE }) as never,
      () =>
        outil.execute?.(
          { task: "Lire le dossier.", answer: "Un résumé." },
          { toolCallId: "call-1", signal: new AbortController().signal },
        ) as Promise<string>,
    );
    expect(JSON.parse(sortie).answer).toBe("Trouvé.");
    expect(chaineDuTour(inputs[0])).toBe(UNE);
  });
});

describe("un relais garde la chaîne de la demande", () => {
  const WORK: HandoffWork = {
    fromBotId: "collegue-1",
    toBotId: "collegue-2",
    actorId: "personne-1",
    threadId: "thread-1",
    runId: "run-1",
    depth: 1,
    task: "Trouver la date.",
    chaine: UNE,
  };

  test("signée dans l'assertion du collègue IA interrogé", () => {
    expect(handoffDeliveryRunAssertion(WORK, "run-2").chaine).toBe(UNE);
  });

  test("posée sur le tour qu'il lance, par la porte d'admission", async () => {
    const inputs: Record<string, unknown>[] = [];
    const delivery = createHandoffDelivery({
      ecart: async () => null,
      admission: serverTurnAdmission,
      agentFor: async () => {
        const agent = {
          threadId: "",
          messages: [] as unknown[],
          setMessages(messages: unknown[]) {
            agent.messages = messages;
          },
        };
        return agent as unknown as AbstractAgent;
      },
      history: async () => [],
      newRunId: () => "run-2",
      mintThreadId: () => "scratch",
      lock: {
        acquire: async () => ({ runId: "run-2" }),
        renew: async () => undefined,
        release: async () => undefined,
      },
      runner: {
        run: (request: { input: unknown }) => {
          inputs.push(request.input as Record<string, unknown>);
          return new Observable<BaseEvent>((subscriber) => {
            subscriber.next({ type: "RUN_FINISHED" } as unknown as BaseEvent);
            subscriber.complete();
          });
        },
      },
    } as never);
    await delivery.deliver({
      work: WORK,
      message: "Collègue 1 vous demande la date.",
      assertion: "signee",
    });
    expect(inputs[0]?.forwardedProps).toMatchObject({
      openbotRun: "signee",
      [CHAINE_PROP]: UNE,
    });
  });
});

describe("une validation garde la chaîne de sa demande", () => {
  test("approvalAction la lit sur l'appel d'outil en cours", async () => {
    const action = await withApprovalContext(
      continuation({ [CHAINE_PROP]: UNE }) as never,
      async () =>
        approvalAction({
          actorId: "personne-1",
          botId: "collegue-1",
          toolRef: "mcp/gmail/send",
          effect: "write",
          scope: "*",
          args: {},
        }),
    );
    expect(action.chaine).toBe(UNE);
  });
});

/** La porte du navigateur, sans contrôles d'entreprise installés, et ce que le runtime a reçu. */
function porte(
  personneId = "personne-1",
  reponse: () => Response = () => Response.json({ ran: true }),
) {
  const recu: Record<string, unknown>[] = [];
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: personneId,
      email: `${personneId}@acme.test`,
      role: "user",
    } as never);
    await next();
  };
  app.use("/api/*", createEnterpriseGate(requireUser));
  app.route(
    "/",
    new Hono().basePath("/api/copilotkit").all("*", async (context) => {
      recu.push(await context.req.raw.json());
      return reponse();
    }),
  );
  const run = (corps: Record<string, unknown>, action = "run") =>
    app.request(`/api/copilotkit/agent/collegue-1/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: "thread-1",
        runId: randomUUID(),
        messages: [{ id: "m", role: "user", content: "Bonjour" }],
        ...corps,
      }),
    });
  return { recu, run };
}

const chaineRecue = (corps: Record<string, unknown> | undefined) =>
  (corps?.forwardedProps as Record<string, unknown> | undefined)?.[CHAINE_PROP];

/**
 * Les chaînes des runs, en mémoire, installées comme au démarrage : ce que la porte garde, et ce
 * qu'elle demande pour une relance. `derniere` rend la dernière gardée pour la même personne, la
 * même conversation et le même collègue IA, comme la version en base.
 */
function chainesEnMemoire() {
  const gardes: (RunDuNavigateur & { chaine: string })[] = [];
  const demandees: Omit<RunDuNavigateur, "runId">[] = [];
  const chaines: ChainesDesRuns = {
    garder: async (run) => {
      gardes.push(run);
    },
    lire: async () => undefined,
    derniere: async (run) => {
      demandees.push(run);
      return gardes.findLast(
        (garde) =>
          garde.personneId === run.personneId &&
          garde.threadId === run.threadId &&
          garde.agentId === run.agentId,
      )?.chaine;
    },
  };
  installerChainesDesRuns(chaines);
  return { gardes, demandees };
}

describe("un tour lancé depuis le navigateur, sans contrôles installés", () => {
  test("ouvre une chaîne, et garde ce que le navigateur envoie d'autre", async () => {
    const { recu, run } = porte();
    expect(
      (await run({ forwardedProps: { fuseau: "Europe/Paris" } })).status,
    ).toBe(200);
    await run({});
    expect(chaineRecue(recu[0])).toMatch(/^[0-9a-f-]{36}$/);
    expect(recu[0]?.forwardedProps).toMatchObject({ fuseau: "Europe/Paris" });
    expect(chaineRecue(recu[1])).toMatch(/^[0-9a-f-]{36}$/);
    expect(chaineRecue(recu[1])).not.toBe(chaineRecue(recu[0]));
  });

  test("une chaîne envoyée par le navigateur n'est jamais lue", async () => {
    const { recu, run } = porte();
    await run({ forwardedProps: { [CHAINE_PROP]: UNE } });
    expect(chaineRecue(recu[0])).not.toBe(UNE);
    expect(recu[0]?.forwardedProps).not.toHaveProperty(REPRISE_PROP);
  });

  test("une relance reprend la chaîne de sa demande, si le lecteur la rend", async () => {
    const lus: Parameters<LecteurDeReprise>[0][] = [];
    installerLecteurDeReprise(async (demande) => {
      lus.push(demande);
      return demande.reprise === "demande-1" ? UNE : undefined;
    });
    const { recu, run } = porte();
    await run({ forwardedProps: { [REPRISE_PROP]: "demande-1" } });
    await run({ forwardedProps: { [REPRISE_PROP]: "demande-inconnue" } });
    expect(chaineRecue(recu[0])).toBe(UNE);
    expect(recu[0]?.forwardedProps).not.toHaveProperty(REPRISE_PROP);
    expect(chaineRecue(recu[1])).not.toBe(UNE);
    expect(lus[0]).toEqual({
      personneId: "personne-1",
      threadId: "thread-1",
      reprise: "demande-1",
    });
  });

  test("la réponse à une carte, en dernier message, nomme la carte reprise", async () => {
    const lus: string[] = [];
    installerLecteurDeReprise(async ({ reprise }) => {
      lus.push(reprise);
      return UNE;
    });
    const { recu, run } = porte();
    await run({
      messages: [
        { id: "m", role: "user", content: "Envoie-le." },
        {
          id: "a",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "carte-1",
              type: "function",
              function: { name: "askApproval", arguments: "{}" },
            },
          ],
        },
        { id: "t", role: "tool", toolCallId: "carte-1", content: "approved" },
      ],
    });
    expect(lus).toEqual(["carte-1"]);
    expect(chaineRecue(recu[0])).toBe(UNE);
  });

  test("une suggestion n'en reçoit pas, et celle du navigateur en est retirée", async () => {
    const { recu, run } = porte();
    await run(
      { forwardedProps: { [CHAINE_PROP]: UNE, [REPRISE_PROP]: "x", garde: 1 } },
      "suggest",
    );
    expect(recu[0]?.forwardedProps).toEqual({ garde: 1 });
  });

  /*
   * Escouade (#208) : la reprise d'une relance et `garderLeRun`, dans la branche de la porte sans
   * contrôles. La production installe toujours les contrôles ; les tests d'intégration couvrent
   * l'autre branche (`chaine-ordinateur.integration.test.ts`).
   */
  test("garde la chaîne d'un run admis, et la relance qui suit un outil la reprend", async () => {
    expect(enterpriseControls()).toBeUndefined();
    const { gardes, demandees } = chainesEnMemoire();
    const { recu, run } = porte();
    const r1 = randomUUID();
    await run({ runId: r1 });
    const c1 = chaineRecue(recu[0]) as string;
    expect(c1).toMatch(/^[0-9a-f-]{36}$/);
    // Gardée pour la personne de la session, la conversation, le run et le collègue IA du chemin.
    expect(gardes).toEqual([
      {
        personneId: "personne-1",
        threadId: "thread-1",
        runId: r1,
        agentId: "collegue-1",
        chaine: c1,
      },
    ]);

    // Le navigateur relance avec la réponse d'un outil : le run continue la demande.
    const r2 = randomUUID();
    await run({
      runId: r2,
      messages: [
        { id: "m", role: "user", content: "Lis la page." },
        { id: "t", role: "tool", toolCallId: "lire-1", content: "{}" },
      ],
    });
    expect(chaineRecue(recu[1])).toBe(c1);
    expect(demandees).toEqual([
      { personneId: "personne-1", threadId: "thread-1", agentId: "collegue-1" },
    ]);
    expect(gardes.map((garde) => [garde.runId, garde.chaine])).toEqual([
      [r1, c1],
      [r2, c1],
    ]);

    // Un message de la personne ouvre une chaîne neuve.
    await run({});
    expect(chaineRecue(recu[2])).toMatch(/^[0-9a-f-]{36}$/);
    expect(chaineRecue(recu[2])).not.toBe(c1);
  });

  /*
   * Après un rechargement, la page se reconnecte (`connectAgent`) sous un run neuf, que l'app
   * nomme ensuite pour « Reprendre la tâche ». Aucune chaîne n'est gardée pour lui : l'instantané
   * s'écrit hors chaîne (guide, « Suivre une demande dans le registre »).
   */
  test("une reconnexion ne garde pas de chaîne", async () => {
    expect(enterpriseControls()).toBeUndefined();
    const { gardes, demandees } = chainesEnMemoire();
    const { recu, run } = porte();
    const reponse = await run(
      {
        messages: [
          { id: "m", role: "user", content: "Lis la page." },
          { id: "t", role: "tool", toolCallId: "lire-1", content: "{}" },
        ],
      },
      "connect",
    );
    expect(reponse.status).toBe(200);
    expect(recu).toHaveLength(1);
    expect(chaineRecue(recu[0])).toBeUndefined();
    expect(gardes).toEqual([]);
    expect(demandees).toEqual([]);
  });

  test("un run que le runtime refuse ne garde pas de chaîne", async () => {
    expect(enterpriseControls()).toBeUndefined();
    const { gardes } = chainesEnMemoire();
    const { recu, run } = porte("personne-1", () =>
      Response.json({ error: "There is no such Bot." }, { status: 404 }),
    );
    expect((await run({})).status).toBe(404);
    expect(chaineRecue(recu[0])).toMatch(/^[0-9a-f-]{36}$/);
    expect(gardes).toEqual([]);
  });

  test("hors d'un tour, la chaîne courante est absente", () => {
    expect(chaineCourante()).toBeUndefined();
  });
});
