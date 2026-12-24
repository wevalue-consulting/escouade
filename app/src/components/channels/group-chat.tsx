import { de } from "@openbot/shared/elision";
import { textesDesReponses } from "@openbot/shared/textes-cites";
import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import {
  attendSaReponse,
  etatDevantSaQuestion,
  useColleagueState,
} from "@/lib/agents/colleague-state";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSessionView } from "@/lib/auth/session-watch";
import {
  type AgentChannel,
  channelKeys,
  channelReadDenied,
} from "@/lib/channels/queries";
import {
  groupTookMessage,
  type ReturnedWords,
  returnToGroup,
  useHasReturnedWords,
} from "@/lib/channels/returned-to-group";
import {
  answerGroupQuestionMutationOptions,
  type GroupConversation,
  type GroupMessage,
  groupKeys,
  groupQueryOptions,
  groupWorking,
  type OutgoingGroupLine,
  sendGroupMessageMutationOptions,
  useOutgoingGroupLines,
  waitingForTurn,
} from "@/lib/groups";
import { t } from "@/lib/i18n";
import {
  markdownPlugins,
  markdownRehypePlugins,
  markdownTranslations,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import {
  replyMarkdownComponents,
  SourcesLuesContext,
} from "@/lib/sources-lues";
import { Composer, toAgentOptions } from "./composer";
import { outboxSession } from "./composer/offline-outbox";
import {
  groupServiceLabel,
  readOnlyGroupNotice,
  readOnlyGroupReason,
} from "./group-read-only";
import { OfflineNotice, waitingForNetwork } from "./offline-notice";
import { reperesCollegueIA, SpeakerHeader } from "./speaker";
import { TeamBotConsentCard } from "./team-bot-consent";

/** Un texte sans mention, comme la zone de saisie l'écrit. */
function asWritten(text: string): ReturnedWords["segments"] {
  return [{ type: "text", text }];
}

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
 *
 * Escouade (#425) : ÉCRIRE PENDANT QU'UN COLLÈGUE IA TRAVAILLE. L'envoi n'est plus retenu pendant un
 * tour. Le message part au serveur, qui met son tour en file, et il reste pâli, marqué « En
 * attente », jusqu'à ce que son tour commence (`waitingForTurn`). Écrit hors ligne, il attend
 * d'abord le réseau (« En attente du réseau »), puis son tour.
 *
 * Escouade (#779) : ÉCHOUÉ APRÈS LE DÉPART DE LA PERSONNE, un message ou une réponse le dit où
 * qu'elle soit, et ses mots lui reviennent (`lib/channels/returned-to-group.tsx`). Tant que cette vue
 * est ouverte et montre le groupe, elle dit l'erreur elle-même et la zone de saisie rend les mots.
 */
export function GroupChat({
  channelId,
  channel,
}: {
  channelId: string;
  channel?: Pick<
    UseQueryResult,
    "error" | "isFetching" | "isSuccess" | "refetch"
  >;
}) {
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
  // Escouade (#1787) : ce que les collègues IA de ce groupe ont lu sur Légifrance, pour la mention des
  // liens de toutes ses réponses.
  const messagesLus = group.data?.messages;
  const lues = useMemo(
    () => textesDesReponses(messagesLus?.map(({ textes }) => textes) ?? []),
    [messagesLus],
  );
  const working = groupWorking(messages);
  // Escouade (#425) : les messages qu'aucun tour n'a encore lus, pendant qu'un collègue IA travaille.
  const queued = waitingForTurn(messages);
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
  // Escouade (#779) : la promesse d'un envoi survit à la vue qui l'a lancé, même en pause hors ligne.
  // Fermée depuis, cette vue ne peut plus ni dire l'échec ni rendre les mots.
  const returned = useHasReturnedWords(channelId);
  const [session] = useState(outboxSession);
  const viewOpen = useRef(true);
  useLayoutEffect(() => {
    viewOpen.current = true;
    return () => {
      viewOpen.current = false;
    };
  }, []);
  /*
   * Ouverte, elle ne montre plus ni l'erreur ni la zone de saisie si le groupe n'est plus lisible, par
   * exemple parce que la personne vient d'en être retirée. Lu dans le cache : le groupe est relu avant
   * que l'échec n'arrive ici (`onSettled`), et ce rendu-ci date de l'envoi. En lecture seule, seule une
   * zone de saisie qui a des mots reste à l'écran.
   */
  const saysFailure = (fromComposer: boolean) => {
    if (!viewOpen.current) return false;
    const read = queryClient.getQueryState<GroupConversation | null>(
      groupKeys.detail(channelId),
    );
    return (
      read?.status === "success" &&
      !!read.data &&
      (fromComposer || !read.data.readOnly) &&
      queryClient.getQueryState(channelKeys.detail(channelId))?.status !==
        "error"
    );
  };
  const orReturn = async (
    words: ReturnedWords,
    fromComposer: boolean,
    run: () => Promise<unknown>,
  ) => {
    // Lu au départ de l'envoi : après une longue coupure, le canal n'est plus en cache.
    const groupName = queryClient.getQueryData<AgentChannel>(
      channelKeys.detail(channelId),
    )?.name;
    try {
      await run();
      groupTookMessage(channelId);
    } catch (error) {
      if (!saysFailure(fromComposer))
        returnToGroup({
          channelId,
          groupName,
          words,
          error,
          from: session,
          // Même masquée, la zone de saisie de cette vue a déjà repris les siens.
          held: !(viewOpen.current && fromComposer),
        });
      throw error;
    }
  };
  // Settled once the group has been read again: the answer is in the transcript, and the Bot's turn
  // on it is queued.
  const answerTo = (
    response: string,
    asked: WaitingQuestion,
    /** Absents d'une réponse donnée dans la carte : la zone de saisie ne la reprend pas. */
    segments?: ReturnedWords["segments"],
  ) =>
    orReturn(
      { segments: segments ?? asWritten(response), questionId: asked.id },
      segments !== undefined,
      () => answer.mutateAsync({ id: asked.id, response }),
    );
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
   * Escouade (#540) : et dès qu'une ligne passe à `waiting`, même si un autre collègue IA travaille
   * ensuite. Ce qu'elle attend (une question, une validation) est dans la boîte : sa tête le lit
   * (`GroupSpeaker`), et la question arrive au-dessus de la saisie sans attendre la fin du groupe.
   */
  const enAttente = waitingLines(messages).join("\n");
  const attentesVues = useRef(enAttente);
  useEffect(() => {
    const avant = attentesVues.current.split("\n");
    attentesVues.current = enAttente;
    if (enAttente.split("\n").some((id) => id !== "" && !avant.includes(id)))
      void queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      });
  }, [enAttente, queryClient]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const data = group.data;
  // #1276. Une lecture sans données qui repart n'a déjà plus d'erreur.
  // Garder le brouillon monté et masqué jusqu'au succès des deux lectures.
  const hidden = !data || !group.isSuccess || channel?.isSuccess === false;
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
    // Si le fil arrive avant son titre, attendre son affichage pour le positionner.
    if (hidden) return;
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
  }, [hidden, lastKey, newestIsMine]);

  // #1098 : une relecture peut échouer pendant la saisie. Ne pas démonter
  // le champ et sa protection, ni exposer le dernier résultat en cache.
  const [hasDraft, setHasDraft] = useState(false);
  // #1276. Écarter le fil en cache dès le refus du canal. Au retour du
  // réseau ou sur demande, les deux lectures peuvent finir dans les deux
  // ordres. Ne pas effacer le nouveau fil pendant la relecture du canal.
  const refused = channelReadDenied(channel?.error) && !channel?.isFetching;
  useLayoutEffect(() => {
    if (refused && data)
      queryClient.setQueryData(groupKeys.detail(channelId), null);
  }, [refused, data, queryClient, channelId]);
  if (!useSessionView()) return null;
  const denied = data === null || channelReadDenied(channel?.error);
  const loading = hidden && !denied && !group.error && !channel?.error;
  const unavailable = hidden || readOnly;
  // Escouade (#944) : un service retiré de la déclaration se nomme comme sur l'écran des droits.
  const serviceLabel = data ? groupServiceLabel(data) : null;
  /*
   * Escouade (#1456) : les lignes de qui répond qui disent « collègue IA » après le nom : la première,
   * puis chaque fois que le collègue IA qui répond change. Jamais la ligne d'une personne.
   */
  const reperes = reperesCollegueIA(
    messages.map((message) => ({ id: message.id, auteur: message.agentId })),
  ).ids;
  const transcript = hidden ? (
    <div className="p-8" role="alert">
      <p className="text-sm text-destructive">
        {denied
          ? t("Ce groupe n'est pas accessible.", "This group is unavailable.")
          : (group.error ?? channel?.error)?.message}
      </p>
      <button
        className="mt-2 text-sm underline"
        disabled={group.isFetching || channel?.isFetching}
        type="button"
        onClick={() => {
          if (channel?.error) void channel.refetch();
          void group.refetch();
        }}
      >
        {t("Recharger le fil", "Reload conversation")}
      </button>
    </div>
  ) : (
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
        {serviceLabel ? (
          <p className="text-sm text-muted-foreground">
            {t(
              `Service du groupe : ${serviceLabel}`,
              `Group service: ${serviceLabel}`,
            )}
          </p>
        ) : null}
        {readOnly ? (
          <p className="text-sm" role="status">
            {/* Escouade (#944) : pourquoi, et pour qui, selon la raison que donne le serveur. */}
            {readOnlyGroupReason(data)}{" "}
            {t(
              "Vous pouvez relire la conversation.",
              "You can still read the conversation.",
            )}{" "}
            {/* Escouade (#701) : pourquoi il reste dans la liste, et qui ne peut plus le quitter. */}
            {readOnlyGroupNotice(data, me?.id)}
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
                  t("Un collègue IA qui n'est plus là", "A Bot no longer here"))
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
            queued={queued.has(message.id)}
            readOnly={readOnly}
            // « Un collègue IA qui n'est plus là » le dit déjà.
            saysColleague={
              reperes.has(message.id) && names.has(message.agentId ?? "")
            }
          />
        ))}
        {outgoing.map((line) => (
          <OutgoingLine key={line.id} line={line} queued={working} />
        ))}
      </div>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SourcesLuesContext.Provider value={lues}>
        {loading ? null : transcript}
      </SourcesLuesContext.Provider>
      {/* The same column and the same compact composer as a conversation with one Bot. */}
      {unavailable && !hasDraft ? null : (
        <div hidden={hidden} className="mx-auto w-full max-w-2xl shrink-0 pb-4">
          {send.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {send.error.message}
            </p>
          ) : null}
          {answer.error && answer.variables?.id === question?.id ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {answer.error.message}
            </p>
          ) : null}
          {/* Escouade (#556) : le bandeau d'une conversation avec un collègue IA, au même endroit. */}
          <OfflineNotice />
          {/*
           * Les lignes de la conversation seulement, pas l'envoi en cours : une ligne y est quand le
           * serveur a pris le message. Refusé, il n'est jamais annoncé en attente.
           */}
          <QueuedAnnouncer
            ids={messages
              .filter(
                (message) =>
                  queued.has(message.id) && message.ownerUserId === me?.id,
              )
              .map((message) => message.id)}
            offlineIds={outgoing
              .filter((line) => line.waitingForNetwork)
              .map((line) => line.id)}
          />
          {/* The same drawer a conversation with one Bot draws its question in. */}
          {!unavailable && question ? (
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
            groupId={channelId}
            questionId={question?.id}
            returned={returned}
            agents={toAgentOptions(bots)}
            className="relative mt-auto w-full"
            commands={[]}
            compact
            disabled={unavailable || bots.length === 0}
            onDraftChange={setHasDraft}
            /*
             * Escouade (#556) : `sending`, et non l'envoi de cette vue seule. Un message parti d'une
             * vue de ce groupe fermée depuis, qui attend le réseau, retient aussi l'envoi suivant,
             * comme un envoi en cours l'a toujours fait : une personne qui réécrit le même message
             * en revenant ne l'envoie pas deux fois.
             *
             * Escouade (#425) : plus `working`. Un collègue IA qui travaille ne retient plus l'envoi :
             * le serveur met le tour du message en file, et le message s'affiche « En attente ».
             */
            pending={sending.length > 0}
            autoFocus
            onSubmit={async (draft) => {
              if (!draft.text) return;
              const segments = draft.segments ?? asWritten(draft.text);
              if (question && (!draft.agentId || draft.agentId === askerId)) {
                await answerTo(draft.text, question, segments);
                return;
              }
              await orReturn({ segments, questionId: question?.id }, true, () =>
                send.mutateAsync({
                  id: newId(),
                  text: draft.text,
                  agentId: draft.agentId,
                }),
              );
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Escouade (#540) : les lignes de collègues IA qui attendent, dans l'ordre de la conversation. */
export function waitingLines(messages: readonly GroupMessage[]): string[] {
  return messages
    .filter((message) => message.agentId && message.status === "waiting")
    .map((message) => message.id);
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
  queued,
  readOnly,
  saysColleague,
}: {
  message: GroupMessage;
  name: string;
  answeredBy?: string;
  mine: boolean;
  /** Escouade (#425) : un message de personne qu'aucun tour n'a encore lu. */
  queued: boolean;
  readOnly: boolean;
  /** Escouade (#1456) : la ligne d'un collègue IA dit « collègue IA » après son nom. */
  saysColleague: boolean;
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
          {/*
           * Escouade (#425) : en attente, comme le message en attente d'une conversation avec un
           * collègue IA (`Queued`, `chat-transcript.tsx`) : pâli, et marqué dessous. Le mot est
           * écrit, pas seulement la couleur. Chaque membre le voit, car c'est l'état du message dans
           * la conversation partagée ; seule la personne qui l'a écrit l'entend annoncer
           * (`QueuedAnnouncer`).
           */}
          <Bubble
            align={mine ? "end" : "start"}
            className={queued ? "opacity-60" : undefined}
            variant="secondary"
          >
            <BubbleContent className="conversation-person-message">
              <span className="whitespace-pre-wrap">{message.text}</span>
            </BubbleContent>
          </Bubble>
          {queued ? (
            <MessageFooter>
              <span>{queuedLabel()}</span>
            </MessageFooter>
          ) : null}
        </MessageContent>
      </MessageRow>
    );
  /*
   * Escouade (#540) : sa tête (28 px) et son nom sur une ligne au-dessus de sa réponse, comme en
   * tête-à-tête, et non plus dans une colonne à gauche. La tête suit sa ligne : elle réfléchit tant
   * qu'il répond, attend une validation, puis a fini.
   */
  return (
    <MessageRow align="start" data-speaker={message.agentId}>
      <MessageContent>
        <GroupSpeaker
          agentId={message.agentId}
          channelId={message.channelId}
          ditCollegueIA={saysColleague}
          detail={
            answeredBy
              ? t(
                  ` · réponse ${de(answeredBy)}`,
                  ` · answer from ${answeredBy}`,
                )
              : undefined
          }
          name={name}
          status={message.status}
        />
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
                components={replyMarkdownComponents}
                // #1674 : le Markdown inachevé ne se répare que pendant l'arrivée de la réponse.
                // `isAnimating` aussi : le `memo` de Streamdown ne compare que lui, pas l'autre.
                isAnimating={message.status === "running"}
                parseIncompleteMarkdown={message.status === "running"}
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
 * Escouade (#540) : la tête et le nom d'un collègue IA au-dessus de sa ligne, dans un groupe.
 *
 * Sa tête suit le statut de sa ligne : en file ou en cours, il réfléchit, comme le dit « Réflexion »
 * dessous (le groupe ne montre pas ses appels d'outil) ; il attend une validation quand sa ligne
 * attend ; il a fini pendant 30 secondes quand elle s'achève sous vos yeux, puis il est au repos.
 * Une ligne en échec n'a rien fini. Le statut de la ligne dit déjà s'il attend : la boîte n'est pas
 * attendue (`inbox: false`). La graine de sa tête vient de la liste de la personne, comme dans la
 * barre latérale ; son identifiant s'il n'y est pas.
 *
 * Une ligne `waiting` peut aussi attendre une réponse à sa question, qui n'est pas une validation
 * (spec 07, comme `waitingKeys`) : sa tête ne dit pas « attend votre validation » quand la boîte a
 * une question de lui dans ce groupe (celui qui la pose, comme pour la question au-dessus de la
 * saisie : `askerId`). La question naît avec le passage à `waiting`, et le groupe relit alors la
 * boîte : jusqu'à cette relecture, la tête ne sait pas encore ce qu'il attend, et ne dit pas
 * « attend votre validation ». Une ligne déjà `waiting` à l'ouverture lit la boîte telle qu'elle est.
 *
 * Une demande d'accès au compte d'un membre est une ligne à part, ajoutée terminée (`consent`,
 * `postConsents` côté serveur) : sa tête est au repos, sans règle de plus.
 *
 * « A fini » seulement pour une ligne terminée (`completed`) : une ligne en échec, ou qui attend une
 * réponse après avoir travaillé, n'a rien fini. Sa tête revient au repos.
 *
 * Escouade (#787) : la règle de la question est celle du tête-à-tête (`attendSaReponse`,
 * `etatDevantSaQuestion`). Elle vaut aussi pour une ligne terminée : la question du collègue IA à qui
 * il a passé le relais arrive dans le groupe à son nom (#698), après sa réponse. Tant qu'elle attend
 * la personne, sa tête quitte « a fini » pour le repos.
 */
function GroupSpeaker({
  agentId,
  channelId,
  name,
  status,
  detail,
  ditCollegueIA,
}: {
  agentId: string;
  channelId: string;
  name: string;
  status: GroupMessage["status"];
  detail?: string | undefined;
  ditCollegueIA: boolean;
}) {
  const { data: seed } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) =>
      agents.find((agent) => agent.id === agentId)?.avatarSeed,
  });
  /*
   * Quand sa ligne est passée à `waiting` sous les yeux de la personne, tant que la boîte n'a pas été
   * relue depuis ; null sinon.
   */
  const [statusSeen, setStatusSeen] = useState(status);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  /*
   * Lue dans le cache, que le groupe relit lui-même, toutes les 10 secondes et dès qu'une ligne passe
   * à `waiting`. Escouade (#795) : la tête ne suit l'heure de ces lectures (`dataUpdatedAt`) que
   * pour une ligne passée à `waiting` sous les yeux, jusqu'à la première relecture qui suit. Sinon,
   * elle ne se redessine que si ce que la boîte dit d'elle change : un groupe au repos ne redessine
   * pas l'en-tête de ses lignes à chaque lecture de la boîte.
   */
  const boite = useQuery({
    ...approvalInboxOptions(),
    enabled: false,
    select: (inbox) => attendSaReponse(inbox, channelId, [agentId]),
    notifyOnChangeProps:
      waitingSince === null ? ["data"] : ["data", "dataUpdatedAt"],
  });
  const asks = boite.data === true;
  const relueDepuis =
    waitingSince !== null && boite.dataUpdatedAt > waitingSince;
  if (status !== statusSeen) {
    setStatusSeen(status);
    setWaitingSince(status === "waiting" ? Date.now() : null);
  } else if (relueDepuis) {
    // La boîte relue après le passage : la ligne la lit désormais telle qu'elle est.
    setWaitingSince(null);
  }
  /*
   * La boîte lue, et après le passage à `waiting` s'il a eu lieu sous les yeux. Pas lue du tout (un
   * groupe ouvert pendant qu'une question attend), une ligne `waiting` ne dit rien encore : sinon,
   * le temps d'un aller-retour, sa question passerait pour une validation.
   */
  const inboxRead =
    boite.data !== undefined && (waitingSince === null || relueDepuis);
  const state = useColleagueState(
    {
      waiting: status === "waiting" && inboxRead && !asks,
      working: status === "running" || status === "queued",
      thinking: true,
    },
    { inbox: false },
  );
  return (
    <SpeakerHeader
      detail={detail}
      ditCollegueIA={ditCollegueIA}
      name={name}
      seed={seed || agentId}
      state={etatDevantSaQuestion(
        status !== "completed" && state === "done" ? "idle" : state,
        asks,
      )}
    />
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
 *
 * Escouade (#425) : parti pendant qu'un collègue IA travaille (`queued`), il est déjà « En attente »
 * le temps de l'envoi : le serveur va mettre son tour en file, et la ligne de la conversation qui le
 * remplace le dira aussi. Sans cela, la bulle paraîtrait envoyée, puis pâlirait.
 */
function OutgoingLine({
  line,
  queued,
}: {
  line: OutgoingGroupLine;
  queued: boolean;
}) {
  const waiting = line.waitingForNetwork || queued;
  return (
    <MessageRow align="end">
      <MessageContent>
        <Bubble
          align="end"
          className={waiting ? "opacity-60" : undefined}
          variant="secondary"
        >
          <BubbleContent className="conversation-person-message">
            <span className="whitespace-pre-wrap">{line.text}</span>
          </BubbleContent>
        </Bubble>
        {line.waitingForNetwork ? (
          <MessageFooter>
            {/* Pas une région : créée avec son texte, elle ne serait pas lue. `QueuedAnnouncer` l'annonce. */}
            <span>{waitingForNetwork()}</span>
          </MessageFooter>
        ) : queued ? (
          <MessageFooter>
            <span>{queuedLabel()}</span>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Escouade (#425) : le mot d'un message qui attend son tour. Celui d'un message en attente dans une
 * conversation avec un collègue IA (`Queued`, `chat-transcript.tsx`). « En attente du réseau » reste
 * le mot d'un message qui n'est pas parti (`waitingForNetwork`).
 */
function queuedLabel(): string {
  return t("En attente", "Queued");
}

/** Combien de temps la phrase reste dans la région avant qu'elle ne se vide. */
const QUEUED_ANNOUNCEMENT_MS = 10_000;

/** Ce qui distingue, parmi les attentes vues, celle du réseau de celle d'un tour. */
const OFFLINE_LINE = "reseau:";

/**
 * Escouade (#425) : l'annonce, pour un lecteur d'écran, qu'un message de la personne attend son tour.
 *
 * UNE RÉGION POLIE, TOUJOURS DANS LA PAGE, VIDE AU REPOS. Une région créée avec son texte n'est pas
 * toujours lue (`OfflineNotice`) : le « En attente » écrit sous chaque bulle n'est donc pas une
 * région, il se lit en parcourant la conversation. Une seule région, et non une par message (Modern
 * Web Guidance, accessibilité, « Live Regions » : peu de régions, polies, sans bruit), et seulement
 * pour les messages de la personne : le message d'un autre membre qui attend ne l'interrompt pas.
 *
 * Annoncé une fois par message, quand sa ligne entre en attente dans la conversation, donc une fois
 * que le serveur l'a pris : un message refusé n'est jamais dit « en attente » avant l'erreur. Ce qui
 * attendait déjà à l'ouverture du groupe n'est pas annoncé : ce n'est pas un changement. Un message
 * qui sort de l'attente entre deux tours, puis y revient, n'est pas annoncé de nouveau. La phrase se
 * vide au bout de dix secondes (`clearAfterMs`), comme celle de `ColleagueAnnouncer`.
 *
 * Escouade (#779) : la même région annonce un message qui attend le réseau (`offlineIds`), avec sa
 * phrase. Parti ensuite pendant qu'un collègue IA travaille, il est annoncé de nouveau : il attend
 * alors autre chose.
 *
 * Exporté pour être vérifié seul, avec un délai court.
 */
export function QueuedAnnouncer({
  ids,
  offlineIds = [],
  clearAfterMs = QUEUED_ANNOUNCEMENT_MS,
}: {
  ids: readonly string[];
  /** Escouade (#779) : ceux qui ne sont pas partis, faute de réseau. */
  offlineIds?: readonly string[];
  clearAfterMs?: number;
}) {
  const seen = useRef<Set<string> | null>(null);
  const [announcement, setAnnouncement] = useState<{
    id: number;
    offline: boolean;
  } | null>(null);
  // Une valeur, pour que l'effet ne coure qu'à un changement de la liste, pas à chaque rendu.
  const key = JSON.stringify([
    ...ids.map((id) => `tour:${id}`),
    ...offlineIds.map((id) => `${OFFLINE_LINE}${id}`),
  ]);
  useEffect(() => {
    const now = JSON.parse(key) as string[];
    if (seen.current === null) {
      seen.current = new Set(now);
      return;
    }
    const known = seen.current;
    const fresh = now.filter((id) => !known.has(id));
    for (const id of fresh) known.add(id);
    // Un nouveau numéro, donc un nouveau nœud : la même phrase redite est relue.
    if (fresh.length > 0)
      setAnnouncement((last) => ({
        id: (last?.id ?? 0) + 1,
        offline: fresh.some((id) => id.startsWith(OFFLINE_LINE)),
      }));
  }, [key]);
  useEffect(() => {
    if (announcement === null) return;
    const timer = setTimeout(() => setAnnouncement(null), clearAfterMs);
    return () => clearTimeout(timer);
  }, [announcement, clearAfterMs]);
  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="sr-only"
      data-slot="queued-announcer"
    >
      {announcement === null ? null : (
        <p key={announcement.id}>
          {announcement.offline
            ? t(
                "Votre message est en attente du réseau. Il partira à son retour.",
                "Your message is waiting for the network. It will go once you're back online.",
              )
            : t(
                "Votre message est en attente. Il sera lu à son tour.",
                "Your message is queued. It will be read in turn.",
              )}
        </p>
      )}
    </div>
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
