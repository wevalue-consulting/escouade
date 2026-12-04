// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * La conversation que le navigateur joint à une navigation demandée par le collègue IA
 * (`frontendApprovalSnapshot`, `POST /api/computers/:botId/navigate`). Sans elle, la route renvoie
 * l'appel vers la route des validations (`approvals/outside-content.ts`).
 */
export function navigationConversation(
  url: string,
  toolCallId: string,
  messages: unknown[] = [
    { id: "person-1", role: "user", content: "Ouvre la page, s'il te plaît." },
  ],
) {
  return {
    runId: "run-1",
    threadId: "thread-1",
    toolCallId,
    toolName: "computer_navigate",
    args: { url },
    messages: [
      ...messages,
      {
        id: "assistant-1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "computer_navigate",
              arguments: JSON.stringify({ url }),
            },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}
