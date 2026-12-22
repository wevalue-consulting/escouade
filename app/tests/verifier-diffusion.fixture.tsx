// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./selecteur-modele.fixture-setup";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { attachmentUrl } from "@openbot/shared/attachments";
import { MINUTES_REQUEST_FR } from "@openbot/shared/meeting-minutes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Escouade (#1833) : un premier compte rendu simulé, pour `verifier-diffusion-navigateur.test.tsx`. Sa
 * réunion est l'exemple fictif du guide (`littoral.vtt`), et sa dernière ligne la faute mesurée par #1825 :
 * une question sur une personne que la réunion n'a pas prévue.
 */
const ATTACHMENT = "11b84cec-bd3b-41fd-a506-994a95d73db3";
const messages: Message[] = [
  {
    id: "demande",
    role: "user",
    content: [
      { type: "text", text: MINUTES_REQUEST_FR },
      {
        type: "document",
        source: { type: "url", value: attachmentUrl(ATTACHMENT) },
        metadata: { attachmentId: ATTACHMENT, filename: "littoral.vtt" },
      },
    ],
  },
  {
    id: "brouillon",
    role: "assistant",
    content: `## Diffusion

- Texte intégral : réservé à Idriss et à Paul [00:01:36.000].
- Extrait pour Zoé : soumis à validation [00:01:36.000].

## Points à confirmer

- Maëlle doit-elle recevoir le compte rendu ? La réunion ne le précise pas.`,
  },
];

document.documentElement.classList.toggle(
  "dark",
  new URLSearchParams(window.location.search).get("theme") === "dark",
);
const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <CopilotKitProvider enableInspector={false} runtimeUrl="/api/copilotkit">
      <TooltipProvider>
        <div
          style={{ display: "flex", flexDirection: "column", height: "100vh" }}
        >
          <ChatTranscript
            messages={messages}
            restoring={false}
            speaker={{
              id: "general",
              name: "Assistant général",
              avatarSeed: "general",
            }}
          />
        </div>
      </TooltipProvider>
    </CopilotKitProvider>
  </QueryClientProvider>,
);
