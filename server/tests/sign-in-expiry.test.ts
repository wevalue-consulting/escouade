// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { AbstractAgent } from "@ag-ui/client";
import { readSubagentResult } from "@openbot/shared/subagent";
import { OPENBOT_WAITING_METADATA } from "@openbot/toolkit/headless-tools";
import { EMPTY } from "rxjs";
import {
  createSubagents,
  SUBAGENT_HANDED_BACK,
  type SubagentParent,
} from "../src/agents/subagent";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import type { AuditEventInput } from "../src/audit";
import { personSeat } from "../src/computer/computer-key";
import {
  createSignInService,
  signInToolResult,
} from "../src/passwords/service";
import { createMemoryPasswordStore } from "../src/passwords/store";
import type { SignInRequestRecord } from "../src/passwords/types";

/*
 * Escouade (#224) : une demande de connexion échue est fermée sans que personne la relise, et le
 * tour qui l'attendait reprend avec le résultat « expired » ; deux balayages concurrents, ou deux
 * réplicas, ne le reprennent qu'une fois. Un sous-agent qui rend la main ferme sa demande ouverte,
 * sans reprendre son tour. Le même balayage contre PostgreSQL est dans
 * `passwords-store.integration.test.ts`.
 */

const KEY = Buffer.alloc(32, 7).toString("base64");
const actor = {
  id: "owner",
  userId: "owner",
  initiator: { kind: "person" as const },
};

const gateway = {
  seatFor: async (botId: string, personId: string) =>
    personSeat(personId, botId),
  signIn: async () => {
    throw new Error("Rien n'est tapé ici.");
  },
  signInCode: async () => {
    throw new Error("Rien n'est tapé ici.");
  },
  requestHelp: async () => {
    throw new Error("Rien n'est tapé ici.");
  },
};

function banc(store = createMemoryPasswordStore()) {
  const resolved: SignInRequestRecord[] = [];
  const audit: AuditEventInput[] = [];
  const service = createSignInService({
    store,
    gateway,
    encryptionKey: KEY,
    auditStore: { insert: async (event) => void audit.push(event) },
    onResolved: async (request) => void resolved.push(request),
  });
  return { store, service, resolved, audit };
}

async function demande(
  context: ReturnType<typeof banc>,
  options: { echue?: boolean } = {},
) {
  const request = await context.service.request({
    ownerUserId: "owner",
    botId: "bot",
    site: "example.com",
    actor,
    threadId: "thread",
    toolCallId: "call",
    continuation: { threadId: "thread", toolCallId: "call" },
  });
  if (options.echue) {
    const row = context.store.requests.get(request.id);
    if (!row) throw new Error("La demande n'est pas en mémoire.");
    row.expiresAt = new Date(Date.now() - 1_000);
  }
  return request;
}

describe("le balayage des demandes échues", () => {
  test("ferme une demande échue que personne n'a relue, et reprend son tour avec « expired »", async () => {
    const context = banc();
    const echue = await demande(context, { echue: true });
    const ouverte = await demande(context);

    expect(await context.service.sweepExpired()).toBe(1);

    expect(context.store.requests.get(echue.id)?.status).toBe("expired");
    expect(context.store.requests.get(ouverte.id)?.status).toBe("pending");
    expect(context.resolved.map((row) => row.id)).toEqual([echue.id]);
    const result = signInToolResult(context.resolved[0] as SignInRequestRecord);
    expect(result).toMatchObject({ ok: false, status: "expired" });
    expect(result.result).toContain("before the request expired");

    // Passée, la demande n'est plus due : un second passage ne reprend rien.
    expect(await context.service.sweepExpired()).toBe(0);
    expect(context.resolved).toHaveLength(1);
  });

  test("une demande qui attendait son code est fermée avec le texte du code", async () => {
    const context = banc();
    const request = await demande(context, { echue: true });
    await context.store.transition("owner", request.id, ["pending"], {
      status: "code_required",
      method: "typed",
    });
    await context.service.sweepExpired();
    expect(context.resolved[0]?.outcome).toContain(
      "Nobody entered the verification code",
    );
  });

  test("une saisie abandonnée sur une demande échue est fermée aussi", async () => {
    const context = banc();
    const request = await demande(context, { echue: true });
    // Ce que laisse un serveur arrêté pendant la saisie.
    await context.store.transition("owner", request.id, ["pending"], {
      status: "filling",
      fillingUntil: new Date(Date.now() - 1_000),
    });
    expect(await context.service.sweepExpired()).toBe(1);
    expect(context.resolved.map((row) => row.status)).toEqual(["expired"]);
  });

  test("une saisie en cours n'est pas fermée sous la personne", async () => {
    const context = banc();
    const request = await demande(context, { echue: true });
    await context.store.transition("owner", request.id, ["pending"], {
      status: "filling",
      fillingUntil: new Date(Date.now() + 60_000),
    });
    expect(await context.service.sweepExpired()).toBe(0);
    expect(context.store.requests.get(request.id)?.status).toBe("filling");
    expect(context.resolved).toHaveLength(0);
  });

  test("deux balayages concurrents, sur un service ou sur deux réplicas, reprennent le tour une fois", async () => {
    const store = createMemoryPasswordStore();
    const premier = banc(store);
    const second = banc(store);
    const demandes = await Promise.all(
      Array.from({ length: 5 }, () => demande(premier, { echue: true })),
    );

    const fermees = await Promise.all([
      premier.service.sweepExpired(),
      premier.service.sweepExpired(),
      second.service.sweepExpired(),
    ]);

    expect(fermees.reduce((a, b) => a + b, 0)).toBe(5);
    const repris = [...premier.resolved, ...second.resolved].map(
      (row) => row.id,
    );
    expect(repris.sort()).toEqual(demandes.map((row) => row.id).sort());
  });

  test("une demande qui échoue n'arrête pas les suivantes", async () => {
    const store = createMemoryPasswordStore();
    const context = banc(store);
    const premiere = await demande(context, { echue: true });
    const seconde = await demande(context, { echue: true });
    const transition = store.transition;
    store.transition = async (owner, id, from, to) => {
      if (id === premiere.id) throw new Error("base indisponible");
      return transition(owner, id, from, to);
    };
    expect(await context.service.sweepExpired()).toBe(1);
    expect(context.resolved.map((row) => row.id)).toEqual([seconde.id]);
  });
});

describe("le retrait d'une demande", () => {
  test("ferme une demande ouverte sans reprendre le tour, et le registre le dit", async () => {
    const context = banc();
    const request = await demande(context);
    expect(
      await context.service.withdraw(
        "owner",
        request.id,
        actor,
        SUBAGENT_HANDED_BACK,
      ),
    ).toBe(true);
    const row = context.store.requests.get(request.id);
    expect(row?.status).toBe("cancelled");
    expect(row?.outcome).toBe(SUBAGENT_HANDED_BACK);
    expect(context.resolved).toHaveLength(0);
    expect(context.audit.at(-1)).toMatchObject({
      eventType: "computer.sign_in_cancelled",
      payload: { request: request.id, withdrawn: true },
    });
    // Fermée, elle ne se retire plus, et le balayage ne la voit pas.
    expect(
      await context.service.withdraw("owner", request.id, actor, "encore"),
    ).toBe(false);
    expect(await context.service.sweepExpired()).toBe(0);
  });

  test("ne touche pas la demande d'une autre personne", async () => {
    const context = banc();
    const request = await demande(context);
    expect(
      await context.service.withdraw("stranger", request.id, actor, "non"),
    ).toBe(false);
    expect(context.store.requests.get(request.id)?.status).toBe("pending");
  });
});

/* ------------------------------------------------------------------------------------------------
 * Le sous-agent qui rend la main : le banc réduit de `consultation.test.ts`.
 * ---------------------------------------------------------------------------------------------- */

class FakeAgent extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

type Observer = { complete: () => void };

const intelligence = {
  getOrCreateThread: async (params: { threadId: string }) => ({
    thread: { id: params.threadId },
    created: true,
  }),
  getThreadMessages: async () => ({ messages: [] }),
  ɵacquireThreadLock: async (params: { threadId: string; runId: string }) => ({
    threadId: params.threadId,
    runId: params.runId,
    joinToken: "t",
  }),
  ɵrenewThreadLock: async (params: { ttlSeconds: number }) => ({
    ttlSeconds: params.ttlSeconds,
  }),
  ɵcleanupThreadLock: async () => undefined,
};

/** Un sous-agent qui s'arrête sur ce que `waiting` dit, comme un outil qui suspend le tour. */
function sousAgentArreteSur(
  waiting: Record<string, unknown>,
  withdrawSignIn: (
    owner: string,
    requestId: string,
    reason: string,
  ) => Promise<unknown>,
) {
  const retraits: string[] = [];
  const runner = {
    run: (request: { agent: unknown }) => ({
      subscribe(observer: Observer) {
        const agent = request.agent as FakeAgent;
        agent.pendingInterrupts = [
          {
            id: "interrupt-1",
            metadata: {
              [OPENBOT_WAITING_METADATA]: {
                ...waiting,
                message: "Waiting for the person.",
                continuation: {
                  toolName: waiting.toolName,
                  args: { site: "example.com" },
                },
              },
            },
            // biome-ignore lint/suspicious/noExplicitAny: seule la métadonnée compte ici.
          } as any,
        ];
        observer.complete();
        return { unsubscribe: () => undefined };
      },
    }),
    stop: async () => true,
  };
  const subagents = createSubagents({
    turn: {
      admission: serverTurnAdmission,
      // biome-ignore lint/suspicious/noExplicitAny: faux structurels étroits, exprès.
      intelligence: intelligence as any,
      // biome-ignore lint/suspicious/noExplicitAny: faux structurels étroits, exprès.
      runner: runner as any,
    },
    buildAgentFor: async (input) => new FakeAgent({ agentId: input.agentId }),
    withdrawApprovals: async (_owner, runId) => void retraits.push(runId),
    withdrawSignIn,
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
  });
  return { subagents, retraits };
}

const PARENT: SubagentParent = {
  actorId: "owner",
  botId: "bot",
  threadId: "55569917-dab5-8e00-871d-f32189296876",
  runId: "run-parent",
  initiator: { kind: "routine", id: "routine-du-matin" },
};

describe("un sous-agent qui rend la main", () => {
  test("ferme sa demande de connexion ouverte, comme ses validations, sans reprendre son tour", async () => {
    const context = banc();
    const request = await demande(context);
    const { subagents, retraits } = sousAgentArreteSur(
      {
        kind: "computer_sign_in",
        botId: "bot",
        requestId: request.id,
        signInRequestId: request.id,
        site: request.origin,
        toolName: "computer_request_sign_in",
      },
      (owner, requestId, reason) =>
        context.service.withdraw(owner, requestId, actor, reason),
    );

    const result = readSubagentResult(
      String(
        await subagents
          .toolForRun(PARENT)
          .execute(
            { task: "Connecte-toi au portail.", answer: "Fait ou pas." },
            { toolCallId: "subtask" },
          ),
      ),
    );

    expect(result && "handedBack" in result && result.handedBack.tool).toBe(
      "computer_request_sign_in",
    );
    expect(retraits).toHaveLength(1);
    const row = context.store.requests.get(request.id);
    expect(row?.status).toBe("cancelled");
    expect(row?.outcome).toBe(SUBAGENT_HANDED_BACK);
    // Le tour du sous-agent n'est pas repris : rien n'arrive à `onResolved`.
    expect(context.resolved).toHaveLength(0);
  });

  test("arrêté sur une validation, il ne touche à aucune demande de connexion", async () => {
    const fermees: string[] = [];
    const { subagents, retraits } = sousAgentArreteSur(
      {
        kind: "approval",
        requestId: "demande-1",
        toolName: "post_note",
      },
      async (_owner, requestId) => void fermees.push(requestId),
    );
    await subagents
      .toolForRun(PARENT)
      .execute(
        { task: "Poste la note.", answer: "Fait ou pas." },
        { toolCallId: "subtask" },
      );
    expect(retraits).toHaveLength(1);
    expect(fermees).toEqual([]);
  });
});
