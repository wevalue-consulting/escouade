// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { WaitingForYou } from "@/components/approvals/waiting";
import { GroupChat } from "@/components/channels/group-chat";
import { approvalsKey } from "@/lib/approvals";
import { queryClient } from "@/query-client";

createRoot(document.body).render(
  <QueryClientProvider client={queryClient}>
    <button
      type="button"
      onClick={() => queryClient.invalidateQueries({ queryKey: approvalsKey })}
    >
      Relire
    </button>
    {location.pathname === "/groupe" ? (
      <GroupChat channelId="g" />
    ) : (
      <WaitingForYou />
    )}
  </QueryClientProvider>,
);
