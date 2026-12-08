import { de } from "@openbot/shared/elision";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Streamdown } from "streamdown";
import {
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  MessageContent,
  MessageFooter,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  answerGroupQuestionMutationOptions,
  type GroupMessage,
  groupQueryOptions,
  type OutgoingGroupLine,
  sendGroupMessageMutationOptions,
  useOutgoingGroupLines,
} from "@/lib/groups";
import { t } from "@/lib/i18n";
import {
  markdownComponents,
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import { ChannelAvatar } from "./avatar";
import { Composer, toAgentOptions } from "./composer";
import { OfflineNotice, waitingForNetwork } from "./offline-notice";
import { TeamBotConsentCard } from "./team-bot-consent";

/**
 * One conversation with several Bots, read from the server's shared transcript.
 *
 * Not the CopilotKit chat. Each Bot answers in a thread of its own on the server, so there is no one
 * agent for a browser run to bind to; the person posts a message, the server runs every addressed
 * Bot through the ordinary headless AG-UI path, and this draws what each of them said, attributed.
 * `@Name` in the composer addresses one Bot; otherwise every Bot answers, one after another.
 *
 * A Bot here can ask the person something (`ask_person`), as it can in a conversation of its own.
 * The question waits above the composer, and what the person sends while it does is their answer,
 * unless they address another Bot. The server puts the answer in the transcript and runs the Bot
 * that asked on it (`approvals/questions.ts`).
 *
 * Escouade (#556) : HORS LIGNE, COMME DANS UNE CONVERSATION AVEC UN SEUL COLLÈGUE IA. Le bandeau
 * hors ligne est au-dessus de la zone de saisie (`OfflineNotice`). Ce que la personne envoie, message
 * ou réponse, est dessiné au bas de la conversation tant qu'il n'y est pas, pâli et marqué « En
 * attente du réseau » tant qu'il attend le réseau. L'envoi lui-même attend le réseau dans TanStack
 * Query et part une fois à son retour (`sendGroupMessageMutationOptions`).
 */
export function GroupChat({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const group = useQuery(groupQueryOptions(channelId));
  const me = useQuery(currentUserQueryOptions()).data;
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, channelId),
  );
  const readOnly = group.data?.readOnly === true;
  const bots = group.data?.bots ?? [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const messages = group.data?.messages ?? [];
  const working = messages.some(
    (message) => message.status === "running" || message.status === "queued",
  );
  /*
   * Escouade (#556) : ce que la personne a envoyé et qui n'est pas encore dans la conversation, y
   * compris depuis une vue de ce groupe fermée depuis. Une ligne arrivée n'est plus dessinée en
   * attente : la conversation est relue avant que l'envoi ne se termine, et l'une peut se voir une
   * fois avant que l'autre ne s'efface.
   */
  const sending = useOutgoingGroupLines(channelId);
  const outgoing = sending.filter(
    (line) => !messages.some((message) => message.id === line.id),
  );

  const inbox = useQuery(approvalInboxOptions());
  const question = groupQuestion(inbox.data, channelId);
  // The Bot whose conversation it is: for a hand-off, the one that handed the work on.
  const askerId = question?.conversationBotId ?? question?.botId;
  const asker = useQuery(agentListQueryOptions()).data?.find(
    (bot) => bot.id === askerId,
  );
  const answer = useMutation(
    answerGroupQuestionMutationOptions(queryClient, channelId),
  );
  // Settled once the group has been read again: the answer is in the transcript, and the Bot's turn
  // on it is queued.
  const answerTo = async (text: string, asked: WaitingQuestion) => {
    await answer.mutateAsync({ id: asked.id, response: text });
  };
  /*
   * The inbox is read every 10 s, and a Bot that asks ends its turn on the question. Read again the
   * moment the Bots stop, so the question is above the composer when the reply that asks it is.
   */
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working)
      void queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      });
    wasWorking.current = working;
  }, [working, queryClient]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  // Once per mount, which is once per channel: the route keys `GroupChat` on its channel id.
  const landed = useRef(false);
  const newest = messages.at(-1);
  // Escouade (#556) : une ligne en attente est la dernière, et c'est celle de la personne.
  const newestIsMine =
    outgoing.length > 0 ||
    (newest !== undefined && newest.ownerUserId === me?.id);
  const lastKey = `${messages.length}:${newest?.status ?? ""}:${outgoing.length}`;
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null || lastKey === "0::0") return;
    if (
      shouldFollowGroup({
        landed: landed.current,
        atBottom: atBottom.current,
        newestIsMine,
      })
    ) {
      element.scrollTop = element.scrollHeight;
      landed.current = true;
      atBottom.current = true;
    }
  }, [lastKey, newestIsMine]);

  if (group.isPending) return null;
  if (group.isError)
    return (
      <p className="p-8 text-sm text-destructive" role="alert">
        {group.error.message}
      </p>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          atBottom.current = isNearBottom(event.currentTarget);
        }}
        ref={viewportRef}
      >
        <div
          className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-6"
          data-transcript-column
        >
          {group.data.service ? (
            <p className="text-sm text-muted-foreground">
              {t(
                `Service du groupe : ${group.data.service}`,
                `Group service: ${group.data.service}`,
              )}
            </p>
          ) : null}
          {readOnly ? (
            <p className="text-sm" role="status">
              {group.data.service
                ? t(
                    "Vous ne faites plus partie du service de ce groupe. Vous pouvez relire la conversation.",
                    "You no longer belong to this group's service. You can still read the conversation.",
                  )
                : t(
                    "Ce groupe n'a pas de service commun à tous ses membres. Vous pouvez relire la conversation.",
                    "This group has no service shared by all its members. You can still read the conversation.",
                  )}{" "}
              {t("Groupe en lecture seule.", "Read-only group.")}
            </p>
          ) : null}
          {messages.length === 0 && outgoing.length === 0 && !readOnly ? (
            <p className="text-sm text-muted-foreground">
              {t(
                `Écrivez à ${bots.map((bot) => bot.name).join(" et ")}. Chaque collègue IA répond à son tour ; commencez par @Nom pour ne vous adresser qu'à un seul.`,
                `Say something to ${bots.map((bot) => bot.name).join(" and ")}. Every Bot answers in turn; start with @Name to ask just one.`,
              )}
            </p>
          ) : null}
          {messages.map((message) => (
            <GroupLine
              key={message.id}
              message={message}
              name={
                message.agentId
                  ? (names.get(message.agentId) ??
                    t(
                      "Un collègue IA qui n'est plus là",
                      "A Bot no longer here",
                    ))
                  : message.ownerUserId === me?.id
                    ? t("Vous", "You")
                    : t("Un membre de l'équipe", "A teammate")
              }
              answeredBy={
                message.answeredBy
                  ? (names.get(message.answeredBy) ??
                    t("un autre collègue IA", "another Bot"))
                  : undefined
              }
              mine={message.ownerUserId === me?.id}
              readOnly={readOnly}
            />
          ))}
          {outgoing.map((line) => (
            <OutgoingLine key={line.id} line={line} />
          ))}
        </div>
      </div>
      {/* The same column and the same compact composer as a conversation with one Bot. */}
      {readOnly ? null : (
        <div className="mx-auto w-full max-w-2xl shrink-0 pb-4">
          {send.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {send.error.message}
            </p>
          ) : null}
          {answer.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {answer.error.message}
            </p>
          ) : null}
          {/* Escouade (#556) : le bandeau d'une conversation avec un collègue IA, au même endroit. */}
          <OfflineNotice />
          {/* The same drawer a conversation with one Bot draws its question in. */}
          {question ? (
            <div
              className="mx-5 -mb-4 rounded-t-2xl border border-border border-b-0 bg-muted pb-4"
              data-slot="composer-drawer"
            >
              <QuestionNotice
                avatarSeed={asker?.avatarSeed || (askerId ?? question.id)}
                botName={
                  (askerId && names.get(askerId)) ||
                  asker?.name ||
                  t("Un collègue IA", "A Bot")
                }
                onAnswered={(text) => answerTo(text, question)}
                question={question}
              />
            </div>
          ) : null}
          <Composer
            agents={toAgentOptions(bots)}
            className="relative mt-auto w-full"
            commands={[]}
            compact
            disabled={bots.length === 0}
            /*
             * Escouade (#556) : `sending`, et non l'envoi de cette vue seule. Un message parti d'une
             * vue de ce groupe fermée depuis, qui attend le réseau, retient aussi l'envoi suivant,
             * comme un envoi en cours l'a toujours fait : une personne qui réécrit le même message
             * en revenant ne l'envoie pas deux fois.
             */
            pending={sending.length > 0 || working}
            autoFocus
            onSubmit={async (draft) => {
              if (!draft.text) return;
              if (question && (!draft.agentId || draft.agentId === askerId)) {
                await answerTo(draft.text, question);
                return;
              }
              await send.mutateAsync({
                id: newId(),
                text: draft.text,
                agentId: draft.agentId,
              });
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The newest open question a Bot asked in this group, from an inbox read. Each Bot here asks from a
 * thread of its own, so it is found by the conversation, not by a thread.
 */
export function groupQuestion(
  inbox: ApprovalInboxData | undefined,
  channelId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find((question) => question.channelId === channelId);
}

/** One attributed line: a person's bubble, and a Bot's named reply on the left. */
function GroupLine({
  message,
  name,
  answeredBy,
  mine,
  readOnly,
}: {
  message: GroupMessage;
  name: string;
  answeredBy?: string;
  mine: boolean;
  readOnly: boolean;
}) {
  if (message.agentId === null)
    return (
      <MessageRow align={mine ? "end" : "start"}>
        <MessageContent>
          {mine ? null : (
            <MessageHeader className="text-xs font-medium text-muted-foreground">
              {name}
            </MessageHeader>
          )}
          <Bubble align={mine ? "end" : "start"} variant="secondary">
            <BubbleContent className="conversation-person-message">
              <span className="whitespace-pre-wrap">{message.text}</span>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </MessageRow>
    );
  return (
    <MessageRow align="start" data-speaker={message.agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[message.agentId]} size={24} />
      </div>
      <MessageContent>
        <MessageHeader className="text-xs font-medium text-muted-foreground">
          {name}
          {answeredBy
            ? t(` · réponse ${de(answeredBy)}`, ` · answer from ${answeredBy}`)
            : null}
        </MessageHeader>
        {(message.status === "running" || message.status === "queued") &&
        !message.text ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            {t("Réflexion", "Thinking")}
          </p>
        ) : message.status === "waiting" ? (
          <p className="text-sm text-muted-foreground">
            {message.reason ??
              t(
                "En attente de votre réponse.",
                "Waiting for your response.",
              )}{" "}
            <Link
              className="underline"
              params={{ agentId: message.agentId }}
              to="/bots/$agentId"
            >
              {t(`Ouvrir ${name}`, `Open ${name}`)}
            </Link>
          </p>
        ) : message.consent ? (
          // Only the person whose account it asked for can answer; everyone else sees the ask.
          readOnly && mine ? (
            <p className="text-sm text-muted-foreground">{message.text}</p>
          ) : mine ? (
            <TeamBotConsentCard
              botId={message.consent.botId}
              message={message.text}
              serverId={message.consent.serverId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                `A demandé à un membre de l'équipe l'autorisation d'utiliser son propre compte ${message.consent.serverId}.`,
                `Asked a teammate for permission to use their own ${message.consent.serverId} account.`,
              )}
            </p>
          )
        ) : message.status === "failed" ? (
          <p className="text-sm text-destructive" role="alert">
            {message.text ||
              t(
                "Ce collègue IA n'a pas pu répondre.",
                "This Bot couldn't answer.",
              )}
          </p>
        ) : (
          <Bubble
            align="start"
            aria-busy={message.status === "running"}
            variant="ghost"
            className="w-full"
          >
            <BubbleContent className="w-full">
              <Streamdown
                className="conversation-reply"
                components={markdownComponents}
                plugins={markdownPlugins}
                rehypePlugins={markdownRehypePlugins}
                remarkPlugins={replyRemarkPlugins}
                translations={markdownTranslations()}
              >
                {message.text}
              </Streamdown>
            </BubbleContent>
          </Bubble>
        )}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Escouade (#556) : ce que la personne a envoyé et qui n'est pas encore dans la conversation.
 *
 * Sa bulle, à sa place, comme le message en attente d'une conversation avec un collègue IA
 * (`Queued`, `chat-transcript.tsx`) : pâlie et marquée « En attente du réseau » tant que rien n'est
 * parti. Au retour du réseau, l'envoi reprend : la bulle se montre comme un message envoyé, et la
 * ligne de la conversation la remplace dès qu'elle arrive. En ligne, c'est ce qu'on voit le temps
 * d'un envoi. Pas de « Retirer » : un envoi en pause ne se reprend pas (TanStack Query ne
 * l'annule pas), comme le premier message d'une nouvelle conversation.
 */
function OutgoingLine({ line }: { line: OutgoingGroupLine }) {
  return (
    <MessageRow align="end">
      <MessageContent>
        <Bubble
          align="end"
          className={line.waitingForNetwork ? "opacity-60" : undefined}
          variant="secondary"
        >
          <BubbleContent className="conversation-person-message">
            <span className="whitespace-pre-wrap">{line.text}</span>
          </BubbleContent>
        </Bubble>
        {line.waitingForNetwork ? (
          <MessageFooter>
            {/* `status`, as on a queued message: the banner above the composer has said why. */}
            <span role="status">{waitingForNetwork()}</span>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Whether a scrolled element is close enough to its end to count as reading the newest line.
 *
 * Exported so it can be checked without mounting anything.
 */
export function isNearBottom(
  element: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 80,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
  );
}

/**
 * Whether the group chat moves to its newest line.
 *
 * Always on opening, and always for the person's own message: they just sent it and are looking for
 * it. A Bot's line only for a reader already at the bottom, so somebody reading an earlier answer
 * keeps their place.
 *
 * Exported so it can be checked without mounting anything.
 */
export function shouldFollowGroup({
  landed,
  atBottom,
  newestIsMine,
}: {
  landed: boolean;
  atBottom: boolean;
  newestIsMine: boolean;
}): boolean {
  return !landed || atBottom || newestIsMine;
}
