import {
  CopilotChatAssistantMessage,
  type CopilotChatAssistantMessageProps,
  useCopilotChatConfiguration,
} from "@copilotkit/react-core/v2";
import { type ComponentProps, createContext, useContext, useRef } from "react";
import { Streamdown } from "streamdown";
import {
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "@/lib/markdown";
import {
  type ResultReference,
  recordResultAction,
  useResultVisibility,
} from "@/lib/product-telemetry";
import {
  replyMarkdownComponents,
  SourcesLuesContext,
  sourcesDesMessages,
} from "@/lib/sources-lues";
import { cn } from "@/lib/utils";

const ResultContext = createContext<{
  reference?: ResultReference;
  settled: boolean;
}>({ settled: false });

/** Preserve the SDK's existing copy action and its boolean clipboard-success result. */
function ResultCopyButton(
  props: ComponentProps<typeof CopilotChatAssistantMessage.CopyButton>,
) {
  const { reference } = useContext(ResultContext);
  return (
    <CopilotChatAssistantMessage.CopyButton
      {...props}
      onClick={async (event) => {
        const copied: unknown = await props.onClick?.(event);
        if (copied === true && reference)
          void recordResultAction("result_copied", reference);
        return copied;
      }}
    />
  );
}

/**
 * Observe the actual markdown body; a toolbar or an empty tool shell is not a viewed answer.
 *
 * Escouade (#387) : la réponse est dessinée par le rendu Markdown de l'application, avec les réglages
 * du transcript, et non plus par celui du SDK. Une seule chaîne de rendu : une image s'y affiche en
 * texte (`markdownRehypePlugins`), sans être chargée.
 *
 * POURQUOI PAS LE RENDU DU SDK. Il passe par son propre Streamdown (1.6.11), qui admet toute adresse
 * d'image et dessine lui-même un bloc `mermaid` avec Mermaid, après la chaîne rehype : un diagramme
 * dont un nœud porte une image la chargeait, greffon ou non (mesuré dans Chromium, revue de la
 * PR 400). Ici, comme dans une conversation, un bloc `mermaid` s'affiche en code et une formule en
 * texte : ni Mermaid ni KaTeX.
 *
 * Le transport « markdown » de l'interface générée du SDK (`MarkdownSurfaces`), que son rendu
 * prenait quand il était choisi, n'est pas utilisé par Escouade : `generativeUiProviderOptions`
 * (`lib/copilot/a2ui.ts`) ne pose pas de `transport`.
 */
function ResultMarkdownRenderer(
  props: ComponentProps<typeof CopilotChatAssistantMessage.MarkdownRenderer>,
) {
  const { reference, settled } = useContext(ResultContext);
  const ref = useResultVisibility(
    reference,
    settled && props.content.trim().length > 0,
  );
  return (
    <div ref={ref}>
      <Streamdown
        className={cn("conversation-reply", props.className)}
        // #874 : un lien vers une source que l'application a rendue porte « Lu à la source ».
        components={replyMarkdownComponents}
        // #1674 : le Markdown inachevé ne se répare que tant que le tour n'est pas fini.
        // `isAnimating` aussi : le `memo` de Streamdown ne compare que lui, pas l'autre.
        isAnimating={!settled}
        parseIncompleteMarkdown={!settled}
        plugins={markdownPlugins}
        rehypePlugins={markdownRehypePlugins}
        remarkPlugins={replyRemarkPlugins}
        translations={markdownTranslations()}
      >
        {props.content}
      </Streamdown>
    </div>
  );
}

/** The packaged direct Bot chat shares the same condition as OpenBot's channel transcript. */
function ResultAssistantMessage(props: CopilotChatAssistantMessageProps) {
  const configuration = useCopilotChatConfiguration();
  const threadId = configuration?.threadId;
  const reference = threadId
    ? { threadId, messageId: props.message.id }
    : undefined;
  const index =
    props.messages?.findIndex((message) => message.id === props.message.id) ??
    -1;
  // Earlier turns remain observable during a new run. Every answer in the current turn waits for
  // the run to settle, including prose preceding a tool call rather than just the last message.
  const settled =
    !props.isRunning ||
    (index >= 0 &&
      Boolean(
        props.messages
          ?.slice(index + 1)
          .some((message) => message.role === "user"),
      ));
  /*
   * #874, #1787 : ce que « Données ouvertes » et « Légifrance » ont rendu dans ce fil. Recalculé à
   * chaque rendu (le SDK rend le même tableau, modifié en place) ; la même carte tant que les sources
   * sont les mêmes, pour ne pas redessiner la réponse.
   */
  const sourcesRef = useRef<{
    key: string;
    lues: ReturnType<typeof sourcesDesMessages>;
  }>({ key: "", lues: new Map() });
  const lues = sourcesDesMessages(props.messages);
  const luesKey = JSON.stringify([...lues]);
  if (luesKey !== sourcesRef.current.key)
    sourcesRef.current = { key: luesKey, lues };
  return (
    <ResultContext.Provider value={{ reference, settled }}>
      <SourcesLuesContext.Provider value={sourcesRef.current.lues}>
        <CopilotChatAssistantMessage
          {...props}
          copyButton={props.copyButton ?? ResultCopyButton}
          markdownRenderer={props.markdownRenderer ?? ResultMarkdownRenderer}
        />
      </SourcesLuesContext.Provider>
    </ResultContext.Provider>
  );
}

// The SDK slot type includes its static subcomponents, which callers may also customize.
export const TelemetryAssistantMessage = Object.assign(
  ResultAssistantMessage,
  CopilotChatAssistantMessage,
);
