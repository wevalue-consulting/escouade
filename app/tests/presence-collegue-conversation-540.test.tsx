// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationAvatar } from "@/components/channels/conversation-avatar";
import type { ConversationTurn } from "@/lib/agents/colleague-state";
import {
  type AgentChannel,
  type ChannelWork,
  channelKeys,
} from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#540) : la tête devant la réponse et celle de l'en-tête disent la même chose, par le
 * même calcul (`useConversationColleague`), dans la vraie conversation :
 *
 * - pendant un relais ou une routine (le `work` de la conversation), elles disent « au travail »,
 *   comme la ligne sous le fil, alors qu'aucun tour ne tourne dans ce navigateur ;
 * - un tour arrêté sans réponse, sur une panne ou par la personne (« Arrêter le collègue IA »), n'a
 *   rien fini : elles reviennent au repos, sans « a fini » ;
 * - Escouade (#787) : un tour qui finit sur une question n'a rien fini non plus : elles sont au repos
 *   pendant qu'il attend la réponse de la personne, comme la tête d'un groupe.
 *
 * La vraie conversation (`ChannelChat`) et la tête de l'en-tête nourrie par `onTurn`, comme la route
 * les monte ; seul `fetch` est simulé, comme le serveur y répond.
 */

const NativeResponse = globalThis.Response;
const relais: ChannelWork = {
  kind: "handoff",
  key: "relais-1",
  botId: "veille",
  botName: "Veille",
  since: "2026-12-08T09:00:00.000Z",
};
const channel: AgentChannel = {
  id: "conversation-540",
  name: "Délibérations",
  agentIds: ["redaction"],
  threadId: "fil-540",
  active: true,
  lastMessageAt: "2026-12-08T09:00:00.000Z",
};
const PANNE =
  "Le service des modèles a un problème en ce moment. Attendez quelques minutes, puis réessayez.";

/**
 * Le mode du déploiement. En Intelligence, rien ne répond sur le socket : la conversation est tirée
 * de son fil. En `sse`, un message de la personne lance un tour, que `/run` déroule.
 */
let mode: "intelligence" | "sse" = "intelligence";
/** Le fil tel que le serveur le garde. */
let stored: Message[] = [];
let originalFetch: typeof fetch;

/** Le serveur tient le tour ouvert après l'étape, jusqu'à ce que le test le laisse tomber en panne. */
let tomberEnPanne: () => void = () => {};
/** Le serveur arrête le tour, comme à un appel de `/stop`. */
let arreterLeTour: () => void = () => {};
/** Les fils dont la conversation a demandé l'arrêt. */
let arrets: string[] = [];
/**
 * Le serveur a ouvert le tour (`/run`). « Réfléchit » se dit dès l'envoi, avant : une panne ou un
 * arrêt donnés plus tôt ne trouveraient pas de tour à finir, et le tour resterait ouvert.
 */
let ouvert = false;

/** Escouade (#787) : la question que Rédaction pose à la personne, au tour qui demande. */
const QUESTION = "Quel montant pour l'école de Saint-Martin ?";
/** Le prochain tour pose la question (`ask_person`) au lieu de rester ouvert après son étape. */
let prochainTourDemande = false;
/** Le serveur a enregistré la question : la boîte la sert, jusqu'à la réponse de la personne. */
let questionOuverte = false;

/**
 * Le temps d'un aller-retour au serveur. La tête ne dit « a fini » qu'après une relecture de la boîte
 * strictement plus tardive que la fin du travail (`nextMemory`) : une lecture finie dans la même
 * milliseconde a pu partir avant. Servie sans délai, la relecture de la fin du tour tombait parfois
 * dans cette milliseconde, et la tête attendait `SETTLE_MS` (12 s) au travail.
 */
const reseau = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * Le tour que le serveur déroule : Rédaction ouvre les délibérations, puis le modèle tombe en panne,
 * ou la personne l'arrête.
 */
function tourOuvert(input: RunAgentInput): Response {
  const toolCallId = `appel-${input.runId}`;
  const etape = {
    id: `etape-${input.runId}`,
    role: "assistant" as const,
    content: "",
    toolCalls: [
      {
        id: toolCallId,
        type: "function" as const,
        function: {
          name: "computer_navigate",
          arguments: '{"url":"https://deliberations.exemple.fr/"}',
        },
      },
    ],
  };
  const resultat = {
    id: `resultat-${input.runId}`,
    role: "tool" as const,
    toolCallId,
    content: '"La page des délibérations est ouverte."',
  };
  stored = [...input.messages, etape, resultat];
  const avant = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    {
      type: "TOOL_CALL_START",
      toolCallId,
      toolCallName: "computer_navigate",
      parentMessageId: etape.id,
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId,
      delta: '{"url":"https://deliberations.exemple.fr/"}',
    },
    { type: "TOOL_CALL_END", toolCallId },
    {
      type: "TOOL_CALL_RESULT",
      messageId: resultat.id,
      toolCallId,
      content: resultat.content,
      role: "tool",
    },
  ];
  const frame = (event: unknown) =>
    new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  return new NativeResponse(
    new ReadableStream({
      start(controller) {
        for (const event of avant) controller.enqueue(frame(event));
        ouvert = true;
        tomberEnPanne = () => {
          controller.enqueue(
            frame({ type: "RUN_ERROR", message: PANNE, code: "agent_error" }),
          );
          controller.close();
        };
        arreterLeTour = () => {
          controller.enqueue(
            frame({
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
              outcome: { type: "cancelled" },
            }),
          );
          controller.close();
        };
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * Escouade (#787) : le tour que le serveur déroule quand Rédaction pose une question. L'appel arrive
 * d'abord ; le serveur enregistre la question en l'exécutant, un instant plus tard, puis le tour finit
 * sur son résultat, comme `ask_person` le fait.
 */
function tourQuiDemande(input: RunAgentInput): Response {
  const toolCallId = `question-${input.runId}`;
  const appel = {
    id: `demande-${input.runId}`,
    role: "assistant" as const,
    content: "",
    toolCalls: [
      {
        id: toolCallId,
        type: "function" as const,
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: QUESTION }),
        },
      },
    ],
  };
  const posee = {
    id: `posee-${input.runId}`,
    role: "tool" as const,
    toolCallId,
    content:
      "Put to the person in the source conversation; the question is saved awaiting their reply",
  };
  const frame = (event: unknown) =>
    new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  return new NativeResponse(
    new ReadableStream({
      start(controller) {
        for (const event of [
          { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
          {
            type: "TOOL_CALL_START",
            toolCallId,
            toolCallName: "ask_person",
            parentMessageId: appel.id,
          },
          {
            type: "TOOL_CALL_ARGS",
            toolCallId,
            delta: JSON.stringify({ question: QUESTION }),
          },
          { type: "TOOL_CALL_END", toolCallId },
        ])
          controller.enqueue(frame(event));
        ouvert = true;
        setTimeout(() => {
          questionOuverte = true;
          stored = [...input.messages, appel, posee];
          for (const event of [
            {
              type: "TOOL_CALL_RESULT",
              messageId: posee.id,
              toolCallId,
              content: posee.content,
              role: "tool",
            },
            {
              type: "RUN_FINISHED",
              threadId: input.threadId,
              runId: input.runId,
            },
          ])
            controller.enqueue(frame(event));
          controller.close();
        }, 100);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const method = request().method.toUpperCase();
      if (url.pathname === "/api/approvals") {
        await reseau();
        return NativeResponse.json({
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: questionOuverte
            ? [
                {
                  id: "q-787",
                  botId: "redaction",
                  conversationBotId: "redaction",
                  threadId: channel.threadId,
                  channelId: channel.id,
                  question: QUESTION,
                  createdAt: "2026-12-08T09:00:00.000Z",
                },
              ]
            : [],
        });
      }
      if (url.pathname === "/api/agents")
        return NativeResponse.json({
          agents: [
            { id: "redaction", name: "Rédaction", avatarSeed: "tete-03" },
            { id: "veille", name: "Veille", avatarSeed: "tete-05" },
          ],
        });
      if (url.pathname === "/api/plugins/for/redaction")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/redaction")
        return NativeResponse.json({
          agent: {
            id: "redaction",
            name: "Rédaction",
            avatarSeed: "tete-03",
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === "/api/components/for-agent/redaction")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { redaction: { description: "Fixture", capabilities: {} } },
          ...(mode === "sse"
            ? { mode: "sse" }
            : {
                mode: "intelligence",
                intelligence: { wsUrl: "ws://127.0.0.1:9/client" },
              }),
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return mode === "sse"
          ? new NativeResponse("", {
              headers: { "content-type": "text/event-stream" },
            })
          : new NativeResponse(null, { status: 204 });
      if (url.pathname.endsWith("/run")) {
        const input = RunAgentInputSchema.parse(
          await request().json(),
        ) as RunAgentInput;
        if (prochainTourDemande) {
          prochainTourDemande = false;
          return tourQuiDemande(input);
        }
        return tourOuvert(input);
      }
      const arret = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (arret) {
        arrets.push(decodeURIComponent(arret[1] ?? ""));
        arreterLeTour();
        return NativeResponse.json({ stopped: true });
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: stored });
      throw new Error(`Requête inattendue : ${method} ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("preconnect inattendu");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  mode = "intelligence";
  stored = [];
  tomberEnPanne = () => {};
  arreterLeTour = () => {};
  arrets = [];
  ouvert = false;
  prochainTourDemande = false;
  questionOuverte = false;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
  GlobalRegistrator.unregister();
});

/** La conversation et la tête de son en-tête, comme la route les monte. */
function ouvrir(work: ChannelWork[] = []) {
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            work,
            ...(work.length > 0 ? { busy: true } : {}),
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-08T08:59:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  function Page() {
    const [turn, setTurn] = useState<ConversationTurn | null>(null);
    return (
      <>
        <header data-testid="en-tete">
          <ConversationAvatar
            agentIds={channel.agentIds}
            channelId={channel.id}
            size={22}
            threadId={channel.threadId}
            turn={turn}
            work={work}
          />
        </header>
        <ChannelChat
          channel={{ ...channel, work }}
          onTurn={setTurn}
          runtimeAgentId="redaction"
        />
      </>
    );
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <Page />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  const enTete = () =>
    view
      .getByTestId("en-tete")
      .querySelector("[data-colleague-state]")
      ?.getAttribute("data-colleague-state");
  /** L'état de la tête devant la réponse en cours, la seule du fil. */
  const reponse = () => {
    const speakers = view.container.querySelectorAll('[data-slot="speaker"]');
    expect(speakers).toHaveLength(1);
    return speakers[0]?.getAttribute("data-speaker-state");
  };
  return { view, enTete, reponse };
}

test("pendant un relais, la tête de la réponse dit « au travail », comme celle de l'en-tête", async () => {
  const REPONSE = "Je pose la question à Veille.";
  stored = [
    { id: "u1", role: "user", content: "Demande à Veille ce qui a changé." },
    { id: "a1", role: "assistant", content: REPONSE },
  ];
  const { view, enTete, reponse } = ouvrir([relais]);
  await view.findByText(REPONSE);
  // Le relais est dit sous le fil.
  expect(await view.findByText("Question posée à Veille…")).toBeTruthy();
  await waitFor(() => expect(reponse()).toBe("working"));
  expect(enTete()).toBe("working");
});

test("un tour arrêté sans réponse n'a rien fini : la tête de la réponse et celle de l'en-tête reviennent au repos", async () => {
  mode = "sse";
  const { view, enTete, reponse } = ouvrir();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Ouvre les délibérations.",
  );
  await user.click(view.getByRole("button", { name: "Envoyer le message" }));

  // Rédaction a ouvert les délibérations et réfléchit à la suite : les deux têtes le disent.
  await waitFor(() => expect(reponse()).toBe("thinking"));
  expect(enTete()).toBe("thinking");
  await waitFor(() => expect(ouvert).toBe(true));

  // Le tour s'arrête sur la panne, après une étape : il n'a rien fini.
  act(() => tomberEnPanne());
  expect((await view.findByTestId("transcript-stopped")).textContent).toBe(
    PANNE,
  );
  await waitFor(() => expect(reponse()).not.toBe("working"));
  await waitFor(() => expect(enTete()).not.toBe("working"));
  expect(reponse()).toBe("idle");
  expect(enTete()).toBe("idle");
});

test("un tour que la personne arrête n'a rien fini : la tête de la réponse et celle de l'en-tête reviennent au repos", async () => {
  mode = "sse";
  const { view, enTete, reponse } = ouvrir();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Ouvre les délibérations.",
  );
  await user.click(view.getByRole("button", { name: "Envoyer le message" }));
  await waitFor(() => expect(reponse()).toBe("thinking"));
  expect(enTete()).toBe("thinking");
  await waitFor(() => expect(ouvert).toBe(true));

  // La personne l'arrête après une étape : ce n'est pas une panne, mais il n'a rien fini.
  await user.click(
    await view.findByRole("button", { name: "Arrêter le collègue IA" }),
  );
  await waitFor(() => expect(arrets).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Arrêter le collègue IA" }),
    ).toBeNull(),
  );
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  await waitFor(() => expect(reponse()).not.toBe("working"));
  await waitFor(() => expect(enTete()).not.toBe("working"));
  expect(reponse()).toBe("idle");
  expect(enTete()).toBe("idle");
});

test("deux tours arrêtés de suite : ni l'un ni l'autre n'a fini", async () => {
  mode = "sse";
  const { view, enTete } = ouvrir();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  /** La tête devant la réponse en cours : la dernière du fil. Celles d'avant sont au repos. */
  const reponse = () => {
    const speakers = [
      ...view.container.querySelectorAll('[data-slot="speaker"]'),
    ];
    for (const avant of speakers.slice(0, -1))
      expect(avant.getAttribute("data-speaker-state")).toBe("idle");
    return speakers.at(-1)?.getAttribute("data-speaker-state");
  };
  for (const demande of ["Ouvre les délibérations.", "Ouvre celles de mars."]) {
    ouvert = false;
    await user.type(
      await view.findByRole("textbox", { name: "Message" }),
      demande,
    );
    await user.click(view.getByRole("button", { name: "Envoyer le message" }));
    await waitFor(() => expect(ouvert).toBe(true));
    await waitFor(() => expect(reponse()).toBe("thinking"));

    // La personne l'arrête après une étape, une fois, puis encore au tour suivant : le second
    // arrêt n'est pas pris pour la fin d'un travail repris après le premier.
    await user.click(
      await view.findByRole("button", { name: "Arrêter le collègue IA" }),
    );
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: "Arrêter le collègue IA" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(reponse()).not.toBe("working"));
    await waitFor(() => expect(enTete()).not.toBe("working"));
    expect(reponse()).toBe("idle");
    expect(enTete()).toBe("idle");
  }
  expect(arrets).toEqual([channel.threadId, channel.threadId]);
});

test("un tour qui finit sur une question n'a rien fini : la tête de la réponse et celle de l'en-tête sont au repos pendant qu'il attend votre réponse", async () => {
  mode = "sse";
  prochainTourDemande = true;
  const { view, enTete, reponse } = ouvrir();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Prépare la délibération sur l'école.",
  );
  await user.click(view.getByRole("button", { name: "Envoyer le message" }));
  await waitFor(() => expect(ouvert).toBe(true));

  // Chaque état que prennent les deux têtes, jusqu'à ce que la question soit sous les yeux.
  const vus = { reponse: [] as string[], enTete: [] as string[] };
  const noter = (liste: string[], etat: string | null | undefined) => {
    if (etat && liste.at(-1) !== etat) liste.push(etat);
  };
  const guet = setInterval(() => {
    const speaker = view.container.querySelector('[data-slot="speaker"]');
    noter(vus.reponse, speaker?.getAttribute("data-speaker-state"));
    noter(vus.enTete, enTete());
  }, 5);
  try {
    // Le tour finit sur la question ; la boîte relue l'a, et la conversation l'affiche.
    await view.findByRole("region", { name: /attend votre réponse/ });
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: "Arrêter le collègue IA" }),
      ).toBeNull(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  } finally {
    clearInterval(guet);
  }
  // Rédaction a travaillé à sa question, puis attend votre réponse : jamais « a fini ».
  expect(vus.reponse).toContain("working");
  expect(vus.reponse).not.toContain("done");
  expect(vus.enTete).not.toContain("done");
  expect(reponse()).toBe("idle");
  expect(enTete()).toBe("idle");
});
