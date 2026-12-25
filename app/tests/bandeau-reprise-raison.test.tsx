// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import {
  HANDOFF_REASONS,
  pendingHandoff,
  rememberHandoff,
} from "@/lib/computers/handoff";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#247, suite de #188, spec 11 §5) : quand « Reprendre la tâche » échoue, le bandeau de
 * reprise dit pourquoi dans la langue de l'interface, comme la carte d'aide, et plus la raison
 * anglaise que lit le modèle.
 *
 * Le bandeau est rendu tel que la conversation le monte : une demande d'aide en pause, gardée dans
 * le navigateur, et l'ordinateur simulé par `fetch`. La personne clique sur le bouton, la reprise
 * échoue, et le test lit le bandeau.
 */

const originalFetch = globalThis.fetch;

/*
 * Chaque test a son collègue IA et sa demande. `handoff.ts` garde, le temps du processus, les
 * demandes dont un appel a pris la réponse (`wasHandoffAnswered`), et d'autres fichiers de la suite
 * en terminent sous `bot-1` et `request-1` : le bandeau ne se montre pas pour une demande répondue.
 */
let numero = 0;
let botId = "";
let requestId = "";
beforeEach(() => {
  numero += 1;
  botId = `bot-bandeau-${numero}`;
  requestId = `demande-bandeau-${numero}`;
});

/** L'ordinateur simulé : `repondre` donne la réponse de chaque appel, ou lève pour un appel qui échoue. */
function servir(repondre: (path: string) => Response) {
  globalThis.fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0]) => repondre(String(url)),
    { preconnect: originalFetch.preconnect },
  );
}

/** La personne a rendu la main : la demande est terminée, la reprise demande un instantané. */
function mainRendue(path: string): Response | undefined {
  if (path.includes("/control"))
    return Response.json({
      holder: "bot",
      requested: false,
      request: { id: requestId, status: "completed" },
    });
  return undefined;
}

/** Une conversation dont la demande d'aide attend encore son résultat. */
function conversationEnPause() {
  const relances: string[] = [];
  const agent = {
    messages: [
      {
        id: "assistant-1",
        role: "assistant",
        toolCalls: [
          {
            id: "tool-1",
            type: "function",
            function: {
              name: "computer_request_help",
              arguments: '{"reason":"Please sign in"}',
            },
          },
        ],
      },
    ] as Message[],
    isRunning: false,
    setMessages: (next: Message[]) => {
      agent.messages = next;
    },
  };
  rememberHandoff(botId, requestId, "tool-1");
  return {
    agent,
    relances,
    run: async () => {
      relances.push("run");
    },
  };
}

/** Rend le bandeau, clique sur le bouton de reprise, et rend le texte du bandeau une fois l'échec dit. */
async function reprendreEtLire(
  bouton: string,
  attendu: string,
  delai = 3000,
): Promise<{ texte: string; relances: string[] }> {
  const { agent, relances, run } = conversationEnPause();
  const view = render(
    <HandoffResumeNotice agent={agent} botId={botId} ready run={run} />,
  );
  const reprendre = await view.findByRole("button", { name: bouton });
  fireEvent.click(reprendre);
  const bandeau = await view.findByRole("status");
  await waitFor(() => expect(bandeau.textContent).toContain(attendu), {
    timeout: delai,
  });
  return { texte: bandeau.textContent ?? "", relances };
}

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  // Le cache est celui de toute l'application : les fichiers suivants y liraient ces réponses.
  queryClient.clear();
  GlobalRegistrator.unregister();
});

describe("le bandeau de reprise, interface en français", () => {
  test("une main injoignable est dite par le texte de son identifiant, comme sur la carte d'aide", async () => {
    setLocale("fr");
    // L'ordinateur ne répond plus : après cinq lectures manquées (une par seconde), l'attente
    // s'arrête sur la raison `unreachable`.
    servir(() => {
      throw new TypeError("Failed to fetch");
    });
    const { texte, relances } = await reprendreEtLire(
      "Reprendre la tâche",
      "Impossible de suivre cette demande. Rouvrez cette conversation et utilisez le bouton Reprendre la tâche pour la vérifier à nouveau.",
      10_000,
    );
    expect(texte).not.toContain(HANDOFF_REASONS.unreachable);
    expect(texte).not.toContain("could not be reached");
    expect(relances).toEqual([]);
  }, 15_000);

  test("une raison que l'interface ne sait pas traduire laisse place au repli français", async () => {
    setLocale("fr");
    // La main est rendue, mais l'instantané qui suit n'atteint pas l'ordinateur : `callComputer`
    // répond par une phrase anglaise qu'aucune table ne traduit.
    servir((path) => {
      const etat = mainRendue(path);
      if (etat) return etat;
      throw new TypeError("Failed to fetch");
    });
    const { texte, relances } = await reprendreEtLire(
      "Reprendre la tâche",
      "L'ordinateur du collègue IA est injoignable. Réessayez pour reprendre.",
    );
    expect(texte).not.toContain(
      "The assistant's computer could not be reached.",
    );
    expect(relances).toEqual([]);
  });

  test("une phrase connue du serveur est dite traduite", async () => {
    setLocale("fr");
    servir(
      (path) =>
        mainRendue(path) ??
        Response.json({ error: "That request failed." }, { status: 500 }),
    );
    const { texte } = await reprendreEtLire(
      "Reprendre la tâche",
      "La requête a échoué.",
    );
    expect(texte).not.toContain("That request failed.");
  });
});

describe("le bandeau de reprise, interface en anglais", () => {
  test("montre la raison comme avant", async () => {
    servir((path) => {
      const etat = mainRendue(path);
      if (etat) return etat;
      throw new TypeError("Failed to fetch");
    });
    const { texte } = await reprendreEtLire(
      "Resume task",
      "The assistant's computer could not be reached.",
    );
    expect(texte).not.toContain("injoignable");
  });
});

describe("le tour que le serveur relance lui-même (#1868)", () => {
  /** Une demande finie, faite par `appel` ; le serveur relance `repris`. */
  const etat = (appel: string, repris?: string) => () =>
    Response.json({
      holder: "bot",
      requested: false,
      request: { id: requestId, toolCallId: appel, status: "completed" },
      ...(repris ? { resumedByServer: repris } : {}),
    });

  test("rien n'est proposé, même pour une demande déjà retenue par la page", async () => {
    servir(etat("tool-1", "tool-1"));
    const { agent, run } = conversationEnPause();
    const view = render(
      <HandoffResumeNotice agent={agent} botId={botId} ready run={run} />,
    );
    await waitFor(() => expect(view.queryByRole("status")).toBeNull());
    // Relu chaque seconde : la demande n'est pas retenue de nouveau.
    await Bun.sleep(1_200);
    expect(view.queryByRole("status")).toBeNull();
    expect(pendingHandoff(botId)).toBeNull();
  });

  test("sans ce signe, le bouton reste", async () => {
    servir(etat("tool-1"));
    const { agent, run } = conversationEnPause();
    sessionStorage.clear();
    const view = render(
      <HandoffResumeNotice agent={agent} botId={botId} ready run={run} />,
    );
    await view.findByRole("button", { name: "Resume task" });
  });

  test("la demande est celle d'une tâche, que le serveur relance : la conversation garde son bouton", async () => {
    servir(etat("appel-de-la-tache", "appel-de-la-tache"));
    const { agent, run } = conversationEnPause();
    const view = render(
      <HandoffResumeNotice agent={agent} botId={botId} ready run={run} />,
    );
    // Relu chaque seconde : le bouton est encore là, et l'appel encore retenu.
    await Bun.sleep(1_200);
    view.getByRole("button", { name: "Resume task" });
    expect(pendingHandoff(botId)?.toolCallId).toBe("tool-1");
  });
});
