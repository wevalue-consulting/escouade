// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./english-locale.fixture-setup";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryClient } from "@/query-client";

/**
 * Escouade (#1917) : un fil où deux actions attendent une validation, pour
 * `focus-apres-reponse-navigateur.test.tsx`. Entre les deux, un lien : là où Tab doit mener après la
 * première réponse. Le test sert la boîte des validations.
 */
const appel = (id: string, name: string): Message => ({
  id: `message-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [{ id, type: "function", function: { name, arguments: "{}" } }],
});
const messages: Message[] = [
  { id: "demande", role: "user", content: "Invite Sam, then tell the team." },
  {
    id: "avant",
    role: "assistant",
    content: "See the [older page](https://example.org/older) first.",
  },
  appel("premiere", "mcp__arcade-GoogleCalendar__CreateEvent"),
  {
    id: "entre",
    role: "assistant",
    content: "The [agenda](https://example.org/agenda) is ready.",
  },
  appel("seconde", "mcp__arcade-Slack__PostMessage"),
];

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider enableInspector={false} runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
            }}
          >
            <ChatTranscript
              busy={false}
              messages={messages}
              restoring={false}
              threadId="fil"
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
