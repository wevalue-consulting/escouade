// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/core";
import {
  CopilotChatReasoningMessage,
  messageGroup,
  messageRow,
} from "@copilotkit/react-core/v2";
import type { ComponentProps, ReactNode } from "react";
import { Streamdown } from "streamdown";
import { TranscriptReasoning } from "@/components/channels/chat-transcript";
import {
  TelemetryAssistantMessage,
  uniqueBotCalls,
} from "@/components/channels/telemetry-assistant-message";
import {
  markdownComponents,
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * Escouade (#387) : le texte du raisonnement d'un collègue IA sur la page `/bot`, dessiné par le
 * rendu Markdown de l'application, avec les réglages d'une réponse : une image s'y affiche en texte
 * (`markdownRehypePlugins`), sans être chargée.
 *
 * POURQUOI. Le chat du SDK (`CopilotChat`) dessine le raisonnement par son propre Streamdown, qui
 * admet toute adresse d'image. Un raisonnement cite souvent ce qu'un outil a lu, et il reste dans la
 * page une fois replié : ses images partaient, même replié (mesuré dans Chromium, revue de la
 * PR 400). Le serveur envoie ce raisonnement à ce chat (`server/src/agents/chat-reasoning.ts`).
 *
 * Même forme que le `CopilotChatReasoningMessage.Content` du SDK : rien quand il n'y a ni texte ni
 * flux, et un point qui bat tant que le texte arrive. Depuis #838, `BotReasoningMessage` le dessine
 * dans la ligne repliée d'une conversation.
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
 * Escouade (#838) : le raisonnement d'un collègue IA sur la page `/bot`, par la ligne d'une
 * conversation (`TranscriptReasoning`) : replié par défaut, même pendant qu'il arrive, « Réflexion… »
 * puis « Raisonnement », et ouvert seulement par la personne. Son texte passe toujours par
 * `BotReasoningContent` (#387).
 *
 * POURQUOI LE MESSAGE ENTIER, ET NON UN RÉGLAGE OU UN SLOT PLUS PETIT. Le repli du SDK
 * (`CopilotChatReasoningMessage`, 1.85.0) s'ouvre pendant que le raisonnement arrive : son état
 * ouvert vit dans le composant, et un effet le rouvre à chaque début de flux. Aucun réglage ne le
 * change : la configuration du chat n'en donne que le libellé, et ses slots `header` et `toggle`
 * reçoivent cet état sans pouvoir le changer. Le slot `reasoningMessage`, qui prend un composant,
 * donne ici la même ligne, les mêmes mots et la même règle que dans une conversation, sans recopier
 * le SDK. Son libellé anglais d'un raisonnement fini (« Thought for … ») part avec lui.
 *
 * `isLatest` vient du chat du SDK (`CopilotChatMessageView`), qui le passe toujours ; sans lui, comme
 * dans le SDK, le dernier message de `messages`.
 */
function ReasoningMessage({
  message,
  messages,
  isRunning,
  isLatest,
}: ComponentProps<typeof CopilotChatReasoningMessage>) {
  const latest = isLatest ?? messages?.at(-1)?.id === message.id;
  const live = Boolean(isRunning && latest);
  const text = typeof message.content === "string" ? message.content : "";
  // Pendant qu'il arrive, la ligne est là, même vide : le SDK ne pose pas son curseur sous un
  // raisonnement, et rien d'autre ne dirait que le collègue IA travaille.
  if (!text && !live) return null;
  return (
    <TranscriptReasoning live={live} text={text}>
      <BotReasoningContent hasContent={text.length > 0} isStreaming={live}>
        {text}
      </BotReasoningContent>
    </TranscriptReasoning>
  );
}

// Le type du slot comprend les sous-composants du SDK : ils suivent, comme pour la réponse.
export const BotReasoningMessage = Object.assign(
  ReasoningMessage,
  CopilotChatReasoningMessage,
);

// Le SDK mémorise chaque réponse sans tenir compte des appels des autres
// messages. Si un nouvel appel reprend une clé, remonter les seules lignes
// concernées pour que leur portée de validation soit à jour, sans changer
// le rendu ni la virtualisation des messages.
function AmbiguousRow({ children }: { children: ReactNode }) {
  return children;
}

function botRows(messages: Message[]) {
  const unique = uniqueBotCalls(messages);
  return messages.map((message) => {
    if (message.role !== "assistant") return messageRow(message);
    const duplicates = message.toolCalls?.filter(
      (call) => !unique.has(call.id),
    );
    if (!duplicates?.length) return messageRow(message);
    return messageGroup({
      key: JSON.stringify([message.id, ...duplicates.map((call) => call.id)]),
      messages: [message],
      wrapper: AmbiguousRow,
    });
  });
}

/**
 * Escouade (#387) : ce que le chat du SDK dessine avec les rendus d'Escouade, sur la page `/bot`. La
 * réponse (`TelemetryAssistantMessage`) et le raisonnement (`BotReasoningMessage`, qui passe son
 * texte par `BotReasoningContent`) passent par le rendu Markdown de l'application, et aucun par
 * celui du SDK. Chaque `<CopilotChat>` et chaque `<CopilotChatMessageView>` de l'interface le reçoit
 * (`app/tests/images-markdown.test.tsx`).
 */
export const BOT_MESSAGE_VIEW = {
  groupMessages: botRows,
  userMessage: {
    messageRenderer: { className: "conversation-person-message" },
  },
  assistantMessage: TelemetryAssistantMessage,
  reasoningMessage: BotReasoningMessage,
};
