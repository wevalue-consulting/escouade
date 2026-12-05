// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { CONVERSATION_HEADER, RUN_HEADER } from "@openbot/shared/chaine";
import { callComputer } from "@/lib/computers/call";
import {
  observeApprovalAgent,
  runEnCours,
} from "@/lib/copilot/approval-context";

/**
 * Escouade (#155) : l'app nomme au serveur le run d'un collègue IA quand elle envoie une action
 * d'ordinateur tout droit au poste. Le serveur relit la chaîne de ce run ; sans ces en-têtes, l'entrée
 * au registre s'écrit hors de la chaîne de la demande, sans que rien côté serveur ne rougisse.
 */

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type Abonne = {
  onRunInitialized?: (params: {
    input: Record<string, unknown>;
    messages: unknown[];
  }) => unknown;
  onRunStartedEvent?: (params: {
    input: Record<string, unknown>;
    event: Record<string, unknown>;
  }) => unknown;
};

/** Un agent du SDK, réduit à ce que l'observation lit : sa conversation et ses abonnés. */
function agentDe(threadId: string) {
  const abonnes: Abonne[] = [];
  const agent = {
    threadId,
    subscribe(abonne: Abonne) {
      abonnes.push(abonne);
      return { unsubscribe: () => undefined };
    },
  };
  return { agent, abonnes };
}

describe("le run en cours d'un collègue IA", () => {
  test("est celui que le navigateur a envoyé, même quand RUN_STARTED en annonce un autre", () => {
    const { agent, abonnes } = agentDe("fil-1");
    const lacher = observeApprovalAgent(agent as never);
    try {
      expect(runEnCours(agent as never)).toBeUndefined();
      const input = { threadId: "fil-1", runId: "envoye-1", messages: [] };
      for (const abonne of abonnes)
        abonne.onRunInitialized?.({ input, messages: [] });
      for (const abonne of abonnes)
        abonne.onRunStartedEvent?.({
          input,
          event: { threadId: "fil-1", runId: "annonce-par-le-distant" },
        });
      expect(runEnCours(agent as never)).toEqual({
        threadId: "fil-1",
        runId: "envoye-1",
      });
      // L'agent passé à une autre conversation ne nomme plus ce run.
      agent.threadId = "fil-2";
      expect(runEnCours(agent as never)).toBeUndefined();
    } finally {
      lacher();
    }
  });

  test("callComputer le nomme par ses en-têtes, encodés, et seulement quand il est connu", async () => {
    const recus: Headers[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      recus.push(new Headers(init?.headers));
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    await callComputer(
      "bot-1",
      "/files/list",
      { method: "POST", body: {} },
      undefined,
      {
        threadId: "fil é/1",
        runId: "run 1",
      },
    );
    await callComputer("bot-1", "/files/list", { method: "POST", body: {} });
    expect(recus).toHaveLength(2);
    expect(recus[0]?.get(CONVERSATION_HEADER)).toBe(
      encodeURIComponent("fil é/1"),
    );
    expect(recus[0]?.get(RUN_HEADER)).toBe(encodeURIComponent("run 1"));
    expect(recus[0]?.get("content-type")).toBe("application/json");
    expect(recus[1]?.has(RUN_HEADER)).toBe(false);
    expect(recus[1]?.has(CONVERSATION_HEADER)).toBe(false);
  });
});
