// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import "./english-locale.fixture-setup";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Escouade (#530, point 1) : une conversation neuve, sa carte de présentation en tête, pour que
 * `transcript-envoi-haut.test.tsx` y envoie des messages dans Chromium et mesure où ils se posent.
 *
 * `?tout` dessine d'emblée une conversation entière, pour que le test relève toutes les classes du
 * fil et construise la feuille de style avant d'envoyer quoi que ce soit dans la conversation neuve.
 */
declare global {
  interface Window {
    /** La personne envoie un message. */
    envoyer: (text: string) => void;
    /** Le collègue IA répond, d'un coup ou en cours (`busy`). */
    repondre: (text: string, busy: boolean) => void;
  }
}

const ENTIERE: Message[] = [
  {
    id: "u0",
    role: "user",
    content: "A question about the numbers. ".repeat(30),
  },
  {
    id: "a0",
    role: "assistant",
    content:
      "## Summary\n\nThree things stand out:\n\n- Signups rose\n- Churn held flat\n\n```sql\nselect 1;\n```",
  },
];

function Intro() {
  // La carte de présentation : une tête, un nom, une description et un badge, sur sa hauteur réelle.
  return (
    <div
      data-testid="intro"
      style={{ display: "flex", gap: 24, alignItems: "center", height: 220 }}
    >
      <div
        style={{
          width: 96,
          height: 96,
          borderRadius: 24,
          background: "#b4441b",
        }}
      />
      <div>
        <h1 style={{ fontSize: 32, fontWeight: 600 }}>General assistant</h1>
        <p>Everyday help, with clear, short and exact answers.</p>
        <span>Public</span>
      </div>
    </div>
  );
}

function Conversation() {
  const [messages, setMessages] = useState<Message[]>(
    location.search.includes("tout") ? ENTIERE : [],
  );
  const [busy, setBusy] = useState(false);
  window.envoyer = (text) => {
    setMessages((before) => [
      ...before,
      { id: `u${before.length + 1}`, role: "user", content: text },
    ]);
    setBusy(true);
  };
  window.repondre = (text, stillGoing) => {
    setMessages((before) => {
      const last = before.at(-1);
      const id = last?.role === "assistant" ? last.id : `a${before.length + 1}`;
      return [
        ...before.filter((message) => message.id !== id),
        { id, role: "assistant", content: text },
      ];
    });
    setBusy(stillGoing);
  };
  return (
    <ChatTranscript
      busy={busy}
      intro={<Intro />}
      messages={messages}
      restoring={false}
    />
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
            }}
          >
            <Conversation />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
