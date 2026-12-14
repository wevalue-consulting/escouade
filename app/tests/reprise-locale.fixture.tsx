// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { useServerQueue } from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { queryClient } from "@/query-client";

function Fil() {
  const serverQueue = useServerQueue("sujet", "fil", true);
  return (
    <ConversationView
      channelId="sujet"
      messages={[]}
      queueWhileBusy
      {...(serverQueue && { serverQueue })}
      onSubmit={async ({ text, messageId, attachments }) => {
        const result = await fetch("/essai", {
          method: "POST",
          body: JSON.stringify({
            text,
            messageId,
            files: attachments.map((a) => a.filename),
          }),
        });
        if (!result.ok) throw new Error("Indisponible");
      }}
    />
  );
}
createRoot(document.body).render(
  <QueryClientProvider client={queryClient}>
    <Fil />
  </QueryClientProvider>,
);
