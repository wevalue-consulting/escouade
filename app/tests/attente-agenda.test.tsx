// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { ConversationView } from "@/components/channels/conversation-view";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

const original = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.fetch = Object.assign(
    async () =>
      Response.json({
        version: "fixture",
        mode: "sse",
        telemetryDisabled: true,
        agents: {},
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      }),
    { preconnect: original.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = original;
  setLocale("en");
  GlobalRegistrator.unregister();
});

const lecture = "mcp__microsoft-365__list_events";
function demande(...noms: string[]): Message[] {
  return [
    { role: "user", id: "u", content: "Ma semaine" },
    {
      role: "assistant",
      id: "a",
      content: "",
      toolCalls: noms.map((name, i) => ({
        id: `appel${i}`,
        type: "function",
        function: { name, arguments: "{}" },
      })),
    },
  ];
}

test("#1044 : le conseil suit la lecture en cours et la présence du bouton Arrêter", async () => {
  const minuterie = window.setTimeout;
  const rappels: Array<() => void> = [];
  window.setTimeout = ((fn: () => void, délai?: number, ...args: unknown[]) => {
    if (délai === 10_000) {
      rappels.push(fn);
      return 0;
    }
    return minuterie.call(window, fn, délai, ...args);
  }) as typeof window.setTimeout;
  try {
    let arrets = 0;
    const vue = (messages: Message[], stoppable = true) => (
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
          <ConversationView
            busy
            pending
            messages={messages}
            onSubmit={() => {}}
            onStop={() => {
              arrets++;
            }}
            stoppable={stoppable}
          />
        </CopilotKitProvider>
      </QueryClientProvider>
    );
    const fil = demande(lecture);
    const ecran = render(vue(fil));
    await settleReactWork();
    const conseil = () => ecran.queryByText(/une trame sans agenda/);
    const commande = () =>
      ecran.queryByRole("button", { name: "Arrêter le collègue IA" });
    expect(ecran.getByText("Lecture de votre agenda")).toBeTruthy();
    expect(commande()).toBeTruthy();
    expect(conseil()).toBeNull();
    // Celui du conseil, et celui qui vide l'annonce « … réfléchit… » (`AnnoncesDuFil`, #2127).
    expect(rappels).toHaveLength(2);
    act(() => {
      for (const rappel of rappels) rappel();
    });
    expect(conseil()?.closest('[role="status"]')).toBeTruthy();
    expect(arrets).toBe(0);
    act(() => {
      commande()?.click();
    });
    expect(arrets).toBe(1);
    ecran.rerender(vue(fil, false));
    expect(commande()).toBeNull();
    expect(conseil()).toBeNull();
    ecran.rerender(
      vue([
        ...fil,
        { role: "tool", toolCallId: "appel0", content: "résultat", id: "r" },
      ]),
    );
    ecran.rerender(vue(demande(lecture, "mcp__microsoft-365__create_draft")));
    ecran.rerender(vue(demande("mcp__autre__list_events")));
    expect(rappels).toHaveLength(2);
  } finally {
    window.setTimeout = minuterie;
  }
});
