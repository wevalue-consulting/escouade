// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { CopilotChatReasoningMessage } from "@copilotkit/react-core/v2";
import type { ComponentProps } from "react";
import { Streamdown } from "streamdown";
import { TelemetryAssistantMessage } from "@/components/channels/telemetry-assistant-message";
import {
  markdownComponents,
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * Escouade (#387) : le raisonnement d'un collègue IA sur la page `/bot`, dessiné par le rendu
 * Markdown de l'application, avec les réglages d'une réponse : une image s'y affiche en texte
 * (`markdownRehypePlugins`), sans être chargée.
 *
 * POURQUOI. Le chat du SDK (`CopilotChat`) dessine le raisonnement par son propre Streamdown, qui
 * admet toute adresse d'image. Un raisonnement cite souvent ce qu'un outil a lu, et il reste dans la
 * page une fois replié : ses images partaient, même replié (mesuré dans Chromium, revue de la
 * PR 400). Le serveur envoie ce raisonnement à ce chat (`server/src/agents/chat-reasoning.ts`).
 *
 * Remplace `CopilotChatReasoningMessage.Content` seulement : l'en-tête et le repli restent ceux du
 * SDK. Même forme que le sien : rien quand il n'y a ni texte ni flux, et un point qui bat tant que
 * le texte arrive.
 */
export function BotReasoningContent({
  isStreaming,
  hasContent,
  className,
  children,
  ...rest
}: ComponentProps<typeof CopilotChatReasoningMessage.Content>) {
  if (!hasContent && !isStreaming) return null;
  return (
    <div className={cn("pt-1 pb-2", className)} {...rest}>
      <div className="text-muted-foreground text-sm">
        <Streamdown
          components={markdownComponents}
          plugins={markdownPlugins}
          rehypePlugins={markdownRehypePlugins}
          remarkPlugins={replyRemarkPlugins}
          translations={markdownTranslations()}
        >
          {typeof children === "string" ? children : ""}
        </Streamdown>
        {isStreaming && hasContent ? (
          <span className="ml-1 inline-flex items-center align-middle">
            <span className="size-2 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none" />
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Escouade (#387) : ce que le chat du SDK dessine avec les rendus d'Escouade, sur la page `/bot`. La
 * réponse (`TelemetryAssistantMessage`) et le raisonnement (`BotReasoningContent`) passent par le
 * rendu Markdown de l'application, et aucun par celui du SDK. Chaque `<CopilotChat>` et chaque
 * `<CopilotChatMessageView>` de l'interface le reçoit (`app/tests/images-markdown.test.tsx`).
 */
export const BOT_MESSAGE_VIEW = {
  userMessage: {
    messageRenderer: { className: "conversation-person-message" },
  },
  assistantMessage: TelemetryAssistantMessage,
  reasoningMessage: { contentView: BotReasoningContent },
};
