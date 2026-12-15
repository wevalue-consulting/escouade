// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import "./english-locale.fixture-setup";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { InlineApproval } from "@/components/approvals/inline-approval";

/**
 * Escouade (#823) : trois cartes de la conversation, que `cadre-validation-navigateur.test.tsx`
 * parcourt au clavier dans Chromium : un clic, une commande courte et une commande longue. Le test
 * sert la boîte des validations (`/api/approvals`).
 */
const root = document.getElementById("root");
if (!root) throw new Error("#root absent");
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    {["clic", "courte", "longue"].map((id) => (
      <InlineApproval approvalId={id} fallback={null} key={id} />
    ))}
  </QueryClientProvider>,
);
