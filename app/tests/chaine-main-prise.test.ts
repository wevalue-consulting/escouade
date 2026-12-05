// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CONVERSATION_HEADER, RUN_HEADER } from "@openbot/shared/chaine";
import {
  awaitHandoff,
  rememberHandoff,
  runBrowserRead,
  runHelpRequest,
  runNavigation,
} from "@/lib/computers/handoff";
import { observeApprovalAgent } from "@/lib/copilot/approval-context";
import { resumeHandoffTask } from "@/lib/copilot/handoff-resume";

/**
 * Escouade (#155, #208) : le run du collègue IA passé à `awaitHandoff`. Quand la personne rend la
 * main, ou qu'un défi est passé, l'app prend un instantané de la page : elle le nomme sous le run
 * qui a demandé la main, et le serveur y relit la chaîne de la demande. Sans ce run, l'entrée au
 * registre s'écrit hors chaîne, sans que rien côté serveur ne rougisse.
 *
 * **Reprendre la tâche** (`resumeHandoffTask`) nomme le dernier run que la page a envoyé pour
 * l'agent. Après un rechargement de la page pendant une main prise, c'est celui de sa reconnexion
 * (`connectAgent`), pour lequel la porte du serveur ne garde pas de chaîne
 * (`server/tests/chaine.test.ts`, « une reconnexion ne garde pas de chaîne ») : l'instantané
 * s'écrit hors chaîne, et le guide le dit (`docs/guide/administrateurs.md`, « Suivre une demande
 * dans le registre »).
 */

const RUN = { threadId: "fil é/1", runId: "run é/1" };
const NOMME = {
  run: encodeURIComponent(RUN.runId),
  conversation: encodeURIComponent(RUN.threadId),
};
const DEFI = { kind: "cloudflare", reason: "Vérifiez que vous êtes humain." };

const realFetch = globalThis.fetch;
const requetes: {
  path: string;
  run: string | null;
  conversation: string | null;
}[] = [];
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  globalThis.fetch = realFetch;
  sessionStorage.clear();
  requetes.length = 0;
});
afterAll(() => GlobalRegistrator.unregister());

/**
 * Le poste : la demande d'aide `request-1`, rendue ; le défi `request-2` que montre le premier
 * instantané quand `defiApresLaMain` ; et ce que rendent la navigation et la lecture.
 */
function servir({
  defiApresLaMain = false,
  defiALaPage = false,
}: {
  defiApresLaMain?: boolean;
  defiALaPage?: boolean;
} = {}) {
  let instantanes = 0;
  const reponse = (path: string): unknown => {
    const url = new URL(path, "http://app.test");
    if (url.pathname.endsWith("/control")) {
      const id = url.searchParams.get("requestId") ?? "request-1";
      return {
        holder: "bot",
        requested: false,
        request: { id, status: "completed", reason: "Connectez-vous." },
      };
    }
    if (url.pathname.endsWith("/control/request"))
      return {
        request: {
          id: "request-1",
          status: "waiting",
          reason: "Connectez-vous.",
        },
      };
    if (url.pathname.endsWith("/snapshot")) {
      instantanes++;
      return defiApresLaMain && instantanes === 1
        ? { snapshotId: 1, challenge: { ...DEFI, requestId: "request-2" } }
        : { snapshotId: instantanes, url: "https://exemple.test/accueil" };
    }
    if (url.pathname.endsWith("/navigate") || url.pathname.endsWith("/read"))
      return defiALaPage
        ? {
            url: "https://exemple.test",
            challenge: { ...DEFI, requestId: "request-1" },
          }
        : { url: "https://exemple.test", text: "La page." };
    throw new Error(`Chemin inattendu : ${path}`);
  };
  globalThis.fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requetes.push({
        path: String(url),
        run: headers.get(RUN_HEADER),
        conversation: headers.get(CONVERSATION_HEADER),
      });
      return Response.json(reponse(String(url)));
    },
    { preconnect: () => undefined },
  );
}

/** Les appels faits au nom du collègue IA (tout sauf l'état de la main), avec le run qu'ils nomment. */
const appelsDuCollegue = () =>
  requetes
    .filter(
      (requete) =>
        !new URL(requete.path, "http://app.test").pathname.endsWith("/control"),
    )
    .map(({ path, run, conversation }) => ({
      chemin: new URL(path, "http://app.test").pathname.replace(
        "/api/computers/bot-1",
        "",
      ),
      run,
      conversation,
    }));

const nomme = (chemin: string) => ({ chemin, ...NOMME });

test("l'instantané pris après la main rendue nomme le run du collègue IA", async () => {
  servir();
  expect(
    await awaitHandoff("bot-1", "request-1", undefined, 0, RUN),
  ).toMatchObject({ ok: true, handoffStatus: "completed" });
  expect(appelsDuCollegue()).toEqual([nomme("/snapshot")]);
});

test("un nouveau défi après la main rendue : son instantané nomme aussi le run", async () => {
  servir({ defiApresLaMain: true });
  expect(
    await awaitHandoff("bot-1", "request-1", undefined, 0, RUN),
  ).toMatchObject({ ok: true, challenge: { requestId: "request-2" } });
  expect(appelsDuCollegue()).toEqual([nomme("/snapshot"), nomme("/snapshot")]);
});

test("une demande d'aide nomme le run, puis l'instantané pris quand la personne rend la main", async () => {
  servir();
  expect(
    await runHelpRequest("bot-1", "Connectez-vous.", "outil-1", undefined, RUN),
  ).toMatchObject({ ok: true, handoffStatus: "completed" });
  expect(appelsDuCollegue()).toEqual([
    nomme("/control/request"),
    nomme("/snapshot"),
  ]);
});

test("un défi à l'ouverture ou à la lecture d'une page : l'instantané d'après nomme le run", async () => {
  servir({ defiALaPage: true });
  expect(
    await runNavigation(
      "bot-1",
      "https://exemple.test",
      "outil-1",
      undefined,
      undefined,
      RUN,
    ),
  ).toMatchObject({ ok: true, challengeResolved: true });
  expect(appelsDuCollegue()).toEqual([nomme("/navigate"), nomme("/snapshot")]);

  sessionStorage.clear();
  requetes.length = 0;
  expect(
    await runBrowserRead("bot-1", "/read", "outil-2", undefined, RUN),
  ).toMatchObject({ ok: true, challengeResolved: true });
  expect(appelsDuCollegue()).toEqual([nomme("/read"), nomme("/snapshot")]);
});

test("un outil rejoué sur une main déjà demandée : l'instantané nomme le run", async () => {
  const rejouer = [
    () => runHelpRequest("bot-1", "Connectez-vous.", "outil-1", undefined, RUN),
    () =>
      runNavigation(
        "bot-1",
        "https://exemple.test",
        "outil-1",
        undefined,
        undefined,
        RUN,
      ),
    () => runBrowserRead("bot-1", "/read", "outil-1", undefined, RUN),
  ];
  for (const outil of rejouer) {
    sessionStorage.clear();
    requetes.length = 0;
    rememberHandoff("bot-1", "request-1", "outil-1");
    servir();
    expect(await outil()).toMatchObject({
      ok: true,
      handoffStatus: "completed",
    });
    // Rien n'est redemandé ni rouvert : l'outil attend la même main, puis prend l'instantané.
    expect(appelsDuCollegue()).toEqual([nomme("/snapshot")]);
  }
});

/** Une conversation où le collègue IA attend une main qu'il a demandée (`computer_request_help`). */
function conversationEnAttente() {
  const abonnes: {
    onRunInitialized?: (params: {
      input: Record<string, unknown>;
      messages: unknown[];
    }) => unknown;
  }[] = [];
  const agent = {
    threadId: RUN.threadId,
    isRunning: false,
    messages: [
      { id: "u1", role: "user", content: "Connecte-toi au portail." },
      {
        id: "a1",
        role: "assistant",
        toolCalls: [
          {
            id: "outil-1",
            type: "function",
            function: {
              name: "computer_request_help",
              arguments: '{"reason":"Connectez-vous."}',
            },
          },
        ],
      },
    ] as Message[],
    setMessages(suivants: Message[]) {
      agent.messages = suivants;
    },
    subscribe(abonne: (typeof abonnes)[number]) {
      abonnes.push(abonne);
      return { unsubscribe: () => undefined };
    },
  };
  return { agent, abonnes };
}

test("Reprendre la tâche nomme le run envoyé par la page ; après un rechargement, celui de la reconnexion", async () => {
  const attente = { requestId: "request-1", toolCallId: "outil-1" };
  const relances: string[] = [];
  const relancer = async () => {
    relances.push("run");
  };

  // Dans la page qui a envoyé le run, après un arrêt pendant la main prise : l'agent est observé.
  const page = conversationEnAttente();
  const lacher = observeApprovalAgent(page.agent as never);
  try {
    for (const abonne of page.abonnes)
      abonne.onRunInitialized?.({
        input: { threadId: RUN.threadId, runId: RUN.runId, messages: [] },
        messages: [],
      });
    servir();
    await resumeHandoffTask("bot-1", attente, page.agent, relancer);
    expect(appelsDuCollegue()).toEqual([nomme("/snapshot")]);
  } finally {
    lacher();
  }

  /*
   * Après un rechargement : la page se reconnecte à la conversation (`connectAgent`, dans
   * `channel-chat.tsx`), et le SDK déclenche `onRunInitialized` avec un run neuf. C'est ce run
   * que la reprise nomme. La porte du serveur ne garde pas de chaîne pour une reconnexion : le
   * serveur n'en trouve aucune sous ce run, et l'instantané s'écrit hors chaîne.
   */
  requetes.length = 0;
  const rechargee = conversationEnAttente();
  const lacherRechargee = observeApprovalAgent(rechargee.agent as never);
  const reconnexion = "reconnexion é/1";
  try {
    for (const abonne of rechargee.abonnes)
      abonne.onRunInitialized?.({
        input: { threadId: RUN.threadId, runId: reconnexion, messages: [] },
        messages: [],
      });
    servir();
    await resumeHandoffTask("bot-1", attente, rechargee.agent, relancer);
    expect(appelsDuCollegue()).toEqual([
      {
        chemin: "/snapshot",
        run: encodeURIComponent(reconnexion),
        conversation: NOMME.conversation,
      },
    ]);
  } finally {
    lacherRechargee();
  }
  // Les deux reprises relancent le collègue IA, dont la relance reprend la chaîne côté serveur.
  expect(relances).toEqual(["run", "run"]);
});
