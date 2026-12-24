// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { approvalInboxOptions } from "@/lib/approvals";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { HandoffTool } from "@/lib/copilot/handoff-tool";
import { HANDED_OVER } from "@/lib/copilot/markers";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #2036 : un relais et une question à partager ont leur propre ligne dans le fil. Quand ils attendent
 * l'accord de la personne, la carte se dessine à sa place : sans elle, la ligne disait « A demandé à »
 * avant que rien soit parti, et rien dans la conversation ne permettait de répondre.
 */
const originalFetch = globalThis.fetch;
let demandes: unknown[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) =>
      String(input instanceof Request ? input.url : input).endsWith(
        "/api/approvals",
      )
        ? Response.json({
            enabled: true,
            requests: demandes,
            rules: [],
            teamRules: [],
            questions: [],
          })
        : Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  demandes = [];
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

const RELAIS = {
  outil: "message_bot",
  args: { bot: "Courrier", task: "Préparez la réponse au comité." },
  toolRef: "bot/message_bot",
  effect: "delegate",
  ligne: "A demandé à Courrier",
  titre: "Passer le relais à Courrier",
  lignes: ["Collègue IA", "Demande", "Préparez la réponse au comité."],
};
const QUESTION = {
  outil: "ask_person",
  args: {
    question: "Quel service signe la réponse ?",
    audience: "this group conversation",
    recipients: 3,
    contentDigest: "0ec46e62",
    preview: "Quel service signe la réponse ?",
  },
  toolRef: "openbot/share_private_information",
  effect: "share_private",
  ligne: "Vous a demandé",
  titre: "Partager une information privée avec la conversation de groupe",
  lignes: [
    "Texte à partager",
    "Destinataire",
    "Cette conversation de groupe",
    "Nombre de personnes qui pourront le lire",
    "Empreinte du texte",
  ],
};
type Cas = typeof RELAIS | typeof QUESTION;

const enAttente = (cas: Cas) => ({
  id: "demande-1",
  status: "pending",
  createdAt: "2026-12-24T10:00:00.000Z",
  action: {
    botId: "general-assistant",
    toolRef: cas.toolRef,
    effect: cas.effect,
    scope: "Courrier",
    threadId: "fil-1",
    toolCallId: "appel-1",
    args: cas.args,
    target: cas === QUESTION ? { kind: "group" } : { bot: "Courrier" },
    policy: {
      behaviour: "ask",
      source: "default",
      reason: "You asked to review changes before they happen.",
      reasonId: "review_changes",
      closed: true,
    },
  },
});

function fil(cas: Cas, resultat?: string) {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Voyez avec Courrier." },
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "appel-1",
          type: "function",
          function: { name: cas.outil, arguments: JSON.stringify(cas.args) },
        },
      ],
    },
    ...(resultat === undefined
      ? []
      : [
          {
            id: "r1",
            role: "tool" as const,
            toolCallId: "appel-1",
            content: resultat,
          },
        ]),
  ];
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <HandoffTool />
        <EscalationTool />
        <ChatTranscript
          threadId="fil-1"
          busy={false}
          messages={messages}
          restoring={false}
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

for (const cas of [RELAIS, QUESTION]) {
  test(`${cas.outil} : l'accord se donne dans le fil, et la ligne ne dit rien d'avance`, async () => {
    demandes = [enAttente(cas)];
    const vue = render(fil(cas));
    const carte = within(
      await vue.findByRole("region", {
        name: "En attente de votre validation",
      }),
    );
    // Autoriser une fois, ou refuser : une carte fermée n'offre rien d'autre.
    expect(carte.getAllByRole("radio")).toHaveLength(2);
    expect(vue.queryByText(cas.ligne)).toBeNull();
    // Des mots, jamais « Bot/message bot » ni « Openbot/share private information ».
    for (const mots of [cas.titre, ...cas.lignes])
      expect(carte.getAllByText(mots).length).toBeGreaterThan(0);
  });

  test(`${cas.outil} : sans demande en attente, sa ligne reste celle d'avant`, async () => {
    const vue = render(fil(cas));
    expect(await vue.findByText(cas.ligne)).toBeTruthy();
    expect(
      vue.queryByRole("region", { name: "En attente de votre validation" }),
    ).toBeNull();
  });
}

test("message_bot : la ligne du relais revient quand la demande est réglée", async () => {
  demandes = [enAttente(RELAIS)];
  const vue = render(fil(RELAIS));
  await vue.findByRole("region", { name: "En attente de votre validation" });
  demandes = [];
  vue.rerender(fil(RELAIS, `${HANDED_OVER}Courrier.`));
  await act(async () => {
    await queryClient.invalidateQueries(approvalInboxOptions());
  });
  expect(await vue.findByText(RELAIS.ligne)).toBeTruthy();
});
