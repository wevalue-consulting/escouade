// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type {
  ComputerControlState,
  HandoffStatus,
} from "@openbot/shared/computer-control";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as outcomes from "@openbot/shared/approval-outcomes";
import { cleanup, render } from "@testing-library/react";
import { HelpRequestCard } from "@/components/computer/help-request-card";
import {
  awaitHandoff,
  HANDOFF_REASONS,
  type HandoffReasonId,
  runHelpRequest,
} from "@/lib/computers/handoff";
import { setLocale } from "@/lib/i18n";
import { handoffReasonForPerson } from "@/lib/i18n/handoff-words";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#188, spec 11 §5) : la carte d'aide de l'ordinateur ne montre plus, dans l'interface en
 * français, la raison anglaise que lit le modèle.
 *
 * L'issue d'une attente porte un identifiant de raison (`reasonId`) à côté de `reason`. Le modèle lit
 * `reason`, mot pour mot celle d'avant : les phrases sont recopiées ici telles qu'elles étaient écrites
 * dans `handoff.ts`, pas relues dans la table, qui ne prouverait rien. La carte lit l'identifiant.
 */
const AVANT: Record<HandoffReasonId, string> = {
  unreachable:
    "The handoff could not be reached. Reopen this conversation and use Resume task to check this request again.",
  other_request:
    "The computer did not return the requested handoff. Nothing has been marked complete.",
  challenge_still_active:
    "The completed request still reports an active challenge. Check the browser before continuing.",
  view_disconnected: "The waiting view disconnected.",
  stopped_waiting:
    "Stopped waiting. A person who has control keeps it until they hand back.",
  request_unidentified: "The computer did not identify the handoff request.",
};

const originalFetch = globalThis.fetch;

function etat(status: HandoffStatus, id = "request-1"): ComputerControlState {
  return {
    holder: status === "taken" ? "human" : "bot",
    since: "2026-12-05T00:00:00Z",
    requested: status === "waiting",
    transitioning: false,
    resumeSnapshotRequired: status === "completed",
    recoveryRequired: false,
    request: {
      id,
      status,
      reason: "Please sign in",
      source: "model",
      createdAt: "2026-12-05T00:00:00Z",
      updatedAt: "2026-12-05T00:00:00Z",
    },
  };
}

/** L'ordinateur simulé : `repondre` donne le corps de chaque appel, ou lève pour un appel qui échoue. */
function servir(repondre: (path: string) => unknown) {
  globalThis.fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0]) =>
      Response.json(repondre(String(url))),
    { preconnect: originalFetch.preconnect },
  );
}

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

describe("le modèle lit la même raison qu'avant, avec son identifiant à côté", () => {
  test("la table garde les phrases d'avant, mot pour mot", () => {
    const table: Record<HandoffReasonId, string> = { ...HANDOFF_REASONS };
    expect(table).toEqual(AVANT);
  });

  test("l'attente ne joint plus l'ordinateur", async () => {
    globalThis.fetch = Object.assign(
      async () => {
        throw new TypeError("Failed to fetch");
      },
      { preconnect: originalFetch.preconnect },
    );
    expect(
      await awaitHandoff("bot-1", "request-1", undefined, 0),
    ).toMatchObject({
      ok: false,
      reconnecting: true,
      reason: AVANT.unreachable,
      reasonId: "unreachable",
    });
  });

  test("l'ordinateur renvoie une autre demande", async () => {
    servir(() => etat("completed", "autre-demande"));
    expect(await awaitHandoff("bot-1", "request-1")).toMatchObject({
      ok: false,
      reason: AVANT.other_request,
      reasonId: "other_request",
    });
  });

  test("la demande terminée montre encore une vérification", async () => {
    servir((path) =>
      path.endsWith("/snapshot")
        ? {
            snapshotId: 3,
            challenge: {
              kind: "cloudflare",
              reason: "Verify you are human",
              requestId: "request-1",
            },
          }
        : etat("completed"),
    );
    expect(await awaitHandoff("bot-1", "request-1")).toMatchObject({
      ok: false,
      reason: AVANT.challenge_still_active,
      reasonId: "challenge_still_active",
    });
  });

  test("la vue d'attente se détache", async () => {
    const controller = new AbortController();
    servir(() => {
      controller.abort("detached");
      return etat("taken");
    });
    expect(
      await awaitHandoff("bot-1", "request-1", controller.signal, 0),
    ).toMatchObject({
      ok: false,
      stopped: true,
      reason: AVANT.view_disconnected,
      reasonId: "view_disconnected",
    });
  });

  test("l'attente est arrêtée", async () => {
    const controller = new AbortController();
    servir(() => {
      controller.abort();
      return etat("taken");
    });
    expect(
      await awaitHandoff("bot-1", "request-1", controller.signal, 0),
    ).toMatchObject({
      ok: false,
      stopped: true,
      reason: AVANT.stopped_waiting,
      reasonId: "stopped_waiting",
    });
  });

  test("l'ordinateur n'identifie pas la demande", async () => {
    servir(() => ({}));
    expect(await runHelpRequest("bot-1", "Please sign in")).toMatchObject({
      ok: false,
      reason: AVANT.request_unidentified,
      reasonId: "request_unidentified",
    });
  });
});

/** La carte d'une attente terminée, avec le résultat que le modèle a lu. */
function carte(resultat: Record<string, unknown> | string) {
  // L'utilisateur connecté, que la carte demande ; rien d'autre n'est servi.
  servir(() => ({ error: "not served" }));
  return render(
    <HelpRequestCard
      botId="bot-1"
      reason="Please sign in to the expenses site."
      result={
        typeof resultat === "string" ? resultat : JSON.stringify(resultat)
      }
      toolCallId="tool-1"
    />,
  );
}

describe("la carte d'aide, interface en français", () => {
  for (const id of Object.keys(AVANT) as HandoffReasonId[]) {
    test(`montre le texte de « ${id} », jamais la raison anglaise`, () => {
      setLocale("fr");
      const said =
        carte({ ok: false, reason: AVANT[id], reasonId: id }).container
          .textContent ?? "";
      expect(said).not.toContain(AVANT[id]);
      expect(
        handoffReasonForPerson({ reason: AVANT[id], reasonId: id }),
      ).not.toBe(AVANT[id]);
    });
  }

  test("la raison d'une attente impossible est dite en français", () => {
    setLocale("fr");
    const said =
      carte({
        ok: false,
        reason: AVANT.unreachable,
        reasonId: "unreachable",
      }).container.textContent ?? "";
    expect(said).toContain("Impossible de vous attendre");
    expect(said).toContain(
      "Impossible de suivre cette demande. Rouvrez cette conversation et utilisez le bouton Reprendre la tâche pour la vérifier à nouveau.",
    );
  });

  test("une raison sans identifiant n'est pas montrée, sauf si elle est traduite", () => {
    setLocale("fr");
    // Un échec de l'ordinateur, que le serveur écrit en anglais : le titre suffit.
    const said =
      carte({
        ok: false,
        reason: "The assistant's computer could not be reached.",
      }).container.textContent ?? "";
    expect(said).toContain("Impossible de vous attendre");
    expect(said).not.toContain("could not be reached");
    // Une erreur levée, que l'exécution écrit « Error: … ».
    cleanup();
    expect(
      carte("Error: Something broke").container.textContent ?? "",
    ).not.toContain("Something broke");
    // Une phrase connue du serveur est dite traduite.
    expect(handoffReasonForPerson({ reason: "That request failed." })).toBe(
      "La requête a échoué.",
    );
    // Une issue d'étape que l'interface ne sait traduire qu'à moitié n'est pas montrée : ni
    // « Non fait : The calendar refused the invitation. », ni la phrase anglaise.
    expect(
      handoffReasonForPerson({
        reason: outcomes.notDoneOnRecheck(
          "The calendar refused the invitation.",
        ),
      }),
    ).toBeUndefined();
  });
});

describe("la carte d'aide, interface en anglais", () => {
  test("montre la raison comme avant", () => {
    const said =
      carte({
        ok: false,
        reason: AVANT.other_request,
        reasonId: "other_request",
      }).container.textContent ?? "";
    expect(said).toContain("Couldn't wait for you");
    expect(said).toContain(AVANT.other_request);
    cleanup();
    expect(
      carte({
        ok: false,
        reason: "The assistant's computer could not be reached.",
      }).container.textContent ?? "",
    ).toContain("The assistant's computer could not be reached.");
  });
});
