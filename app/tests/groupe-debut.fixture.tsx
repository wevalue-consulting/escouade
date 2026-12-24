// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./selecteur-modele.fixture-setup";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Escouade (#1927) : le vrai groupe, à la hauteur de l'écran, pour `groupe-debut-navigateur.test.tsx`,
 * qui joue le serveur.
 */
const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <TooltipProvider>
      <div
        style={{ display: "flex", flexDirection: "column", height: "100vh" }}
      >
        <GroupChat channelId="long" />
      </div>
    </TooltipProvider>
  </QueryClientProvider>,
);
