// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, describe, expect, test } from "bun:test";
import { COMPUTER_MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import { callComputer } from "../src/lib/copilot/computer-tools";

/**
 * Escouade (#454) : une action d'ordinateur en route au moment du Stop.
 *
 * Annuler la requête n'arrête pas un clic, une saisie ou une commande que l'ordinateur a déjà reçus.
 * Le collègue IA lisait « Stopped. », comme si rien n'avait eu lieu, et pouvait refaire l'action. La
 * règle du pilote : un outil qui peut écrire n'est jamais dit « non exécuté » sans preuve qu'il n'est
 * pas parti. Partie, l'action est « peut-être faite » ; pas partie (le tour était déjà arrêté), ou
 * simple regard, elle reste « Stopped. ».
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Un ordinateur qui reçoit la demande, puis le Stop tombe avant sa réponse. */
function stoppedOnItsWay(controller: AbortController): string[] {
  const sent: string[] = [];
  globalThis.fetch = ((path: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      sent.push(String(path));
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError")),
      );
      controller.abort();
    })) as unknown as typeof fetch;
  return sent;
}

describe("une action d'ordinateur arrêtée par le Stop", () => {
  test("partie vers l'ordinateur, elle est peut-être faite, à vérifier avant de la refaire", async () => {
    for (const path of ["/click", "/type", "/exec", "/files/write"]) {
      const controller = new AbortController();
      const sent = stoppedOnItsWay(controller);
      const outcome = await callComputer(
        "bot-1",
        path,
        { method: "POST" },
        controller.signal,
      );
      expect(sent).toEqual([`/api/computers/bot-1${path}`]);
      expect([path, outcome]).toEqual([
        path,
        {
          ok: false,
          reason: COMPUTER_MAYBE_RUN,
          stopped: true,
          maybeRun: true,
        },
      ]);
    }
  });

  test("un regard arrêté en route n'a rien changé, et reste « Stopped. »", async () => {
    for (const path of ["/snapshot", "/read", "/files/list", "/files/read"]) {
      const controller = new AbortController();
      stoppedOnItsWay(controller);
      const outcome = await callComputer(
        "bot-1",
        path,
        { method: "POST" },
        controller.signal,
      );
      expect([path, outcome]).toEqual([
        path,
        { ok: false, reason: "Stopped.", stopped: true },
      ]);
    }
  });

  test("demandée après le Stop, elle ne part pas, et n'a pas eu lieu", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (path: string) => {
      sent.push(String(path));
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const controller = new AbortController();
    controller.abort();
    const outcome = await callComputer(
      "bot-1",
      "/click",
      { method: "POST" },
      controller.signal,
    );
    expect(sent).toEqual([]);
    expect(outcome).toEqual({ ok: false, reason: "Stopped.", stopped: true });
  });
});
