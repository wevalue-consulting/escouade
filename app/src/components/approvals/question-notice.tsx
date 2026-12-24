import type { Message } from "@ag-ui/core";
import { IconX } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { Button } from "@/components/ui/button";
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import {
  type ApprovalInboxData,
  approvalInboxOptions,
  dismissPersonQuestionMutationOptions,
} from "@/lib/approvals";
import { useSessionView } from "@/lib/auth/session-watch";
import { t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

export type WaitingQuestion = ApprovalInboxData["questions"][number];

/**
 * The question this conversation's Bot is waiting on, if one is: the newest open question asked in
 * this conversation. While there is one, what the person sends here is their answer to it.
 */
export function useConversationQuestion(
  channelId: string,
  threadId: string,
): WaitingQuestion | undefined {
  const inbox = useQuery(approvalInboxOptions());
  return conversationQuestion(inbox.data, channelId, threadId);
}

/** The newest open question asked in this conversation, from an inbox read. */
export function conversationQuestion(
  inbox: ApprovalInboxData | undefined,
  channelId: string,
  threadId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find(
    (question) =>
      question.channelId === channelId && question.threadId === threadId,
  );
}

/**
 * Whether the Bot asked the person something since they last spoke: an `ask_person` call in what it
 * said after their last message. The transcript knows this the moment the asking run ends; the inbox
 * that holds the question is polled, so an answer typed straight away can arrive before the inbox
 * has been read again, and must not be taken for a new message because of it.
 */
export function askedSinceLastMessage(messages: readonly Message[]): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message || message.role === "user") return false;
    if (
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.function.name === "ask_person")
    )
      return true;
  }
  return false;
}

/**
 * The id the server stores an answer under, and the message it is stored as: see
 * `person-response-sweep.ts` and `questionResponseMessage` in server/src/approvals/questions.ts.
 * Drawn here under the same id, so the stored copy read back later replaces this one.
 */
const ANSWER_PREFIX = "person-response:";
const ANSWER_LEAD = "In response to your question: ";

export function answerMessage(
  question: WaitingQuestion,
  response: string,
): Message {
  return {
    id: `${ANSWER_PREFIX}${question.id}`,
    role: "user",
    content: `${ANSWER_LEAD}${question.question}\n\n${response}`,
  };
}

/**
 * Whether the Bot is still reading an answer this screen sent for the server to carry on: until the
 * Bot says something after it. Either a message of its lands in the transcript after the answer, or
 * the server writes one of its lines in this conversation (`botSpokeSince`), which the conversation
 * list announces: its reply, what it now waits on, or that it couldn't pick the answer up.
 *
 * Escouade (#435) : that last line is not written in the transcript (`person-response-sweep.ts`).
 * Watching the transcript alone, a tab left open said "reading your answer" until it was reloaded,
 * even after the server had given up on the answer.
 */
export function stillReadingAnswer(input: {
  messages: readonly Message[];
  /** The answer's message, as `answerMessage` drew it. Null when nothing was sent from here. */
  answerId: string | null;
  /** The server wrote a line of the Bot's in this conversation since the answer was sent. */
  botSpokeSince: boolean;
}): boolean {
  if (input.answerId === null || input.botSpokeSince) return false;
  const at = input.messages.findIndex(
    (message) => message.id === input.answerId,
  );
  return (
    at !== -1 &&
    !input.messages
      .slice(at + 1)
      .some((message) => message.role === "assistant")
  );
}

/**
 * What the person wrote, out of an answer's words: without the English lead and the question, which
 * are for the Bot. The question, when known, is taken off whole, even with a blank line inside it;
 * otherwise the answer starts after the first blank line. Null when the words do not read as an
 * answer.
 */
function writtenPart(content: string, question?: string): string | null {
  if (!content.startsWith(ANSWER_LEAD)) return null;
  const quoted = question ? `${ANSWER_LEAD}${question}\n\n` : undefined;
  if (quoted && content.startsWith(quoted)) return content.slice(quoted.length);
  const split = content.indexOf("\n\n");
  return split === -1 ? null : content.slice(split + 2);
}

/**
 * An answer as the person reads it: only what they wrote. The question it quotes is for the Bot,
 * and is already on screen right above it as the step where the Bot asked.
 */
export function shownAnswer(message: Message): Message {
  if (
    message.role !== "user" ||
    !message.id.startsWith(ANSWER_PREFIX) ||
    typeof message.content !== "string"
  )
    return message;
  const written = writtenPart(message.content);
  return written === null ? message : { ...message, content: written };
}

/**
 * The question an `ask_person` call asked: "" when its words cannot be read, undefined for none. Of
 * several in one step, the last: the server answers the most recent question.
 */
function askedIn(message: Message): string | undefined {
  if (message.role !== "assistant") return undefined;
  const call = (message.toolCalls ?? []).findLast(
    (candidate) => candidate.function.name === "ask_person",
  );
  if (!call) return undefined;
  try {
    const args: unknown = JSON.parse(call.function.arguments || "{}");
    const question =
      args && typeof args === "object"
        ? (args as { question?: unknown }).question
        : undefined;
    return typeof question === "string" ? question : "";
  } catch {
    return "";
  }
}

/**
 * Escouade (#1464) : the answers of a transcript as the person reads them, what they wrote and
 * nothing of the English lead and the question that the Bot reads.
 *
 * An answer is drawn here or stored by the server under `person-response:` (`shownAnswer`), or
 * carried by the server's queue (#1113, #1131): typed in the composer while the question waited, it
 * is then stored under the queued message's own id. That one is known by where it is: the person's
 * first message after the Bot asked (`ask_person`). A message that merely reads like an answer,
 * anywhere else, is left alone.
 */
export function shownAnswers(messages: readonly Message[]): Message[] {
  /** The question waiting for its answer: undefined when none, "" when its words are unknown. */
  let asked: string | undefined;
  return messages.map((message) => {
    const question = askedIn(message);
    if (question !== undefined) {
      asked = question;
      return message;
    }
    if (message.role !== "user") return message;
    const waiting = asked;
    asked = undefined;
    const answer =
      waiting !== undefined || message.id.startsWith(ANSWER_PREFIX);
    if (!answer || typeof message.content !== "string") return message;
    const written = writtenPart(message.content, waiting);
    return written === null ? message : { ...message, content: written };
  });
}

type QuestionPart = NonNullable<WaitingQuestion["parts"]>[number];

/** The form field a decision's answer is posted under. */
const fieldOf = (index: number) => `part-${index}`;

/**
 * The whole answer to a question of several decisions, each on a line of its own under its label:
 * the option picked, what was typed in its own words, or both.
 */
export function partsAnswer(parts: readonly QuestionPart[], form: FormData) {
  return parts
    .map((part, index) => {
      const given = form
        .getAll(fieldOf(index))
        .map((value) => String(value).trim())
        .filter(Boolean);
      // Escouade (#1464) : le deux-points français prend son espace avant.
      return `${part.header}${t(" : ", ": ")}${given.join(", ")}`;
    })
    .join("\n");
}

/**
 * A question asked in parts as a questionnaire: one decision at a time, its options as a numbered
 * list with a field for an answer in the person's own words, and Send on the last. What is sent is
 * one answer, a line per decision.
 *
 * One decision is a questionnaire of one, and reads as a single question: no "Question 1 of 1",
 * and one answer to send rather than answers.
 */
function QuestionParts({
  parts,
  onAnswered,
}: {
  parts: readonly QuestionPart[];
  onAnswered: (answer: string, form: HTMLFormElement) => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const several = parts.length > 1;
  return (
    <Questionnaire
      className="mt-1 gap-3"
      items={parts.map((part, index) => ({
        name: fieldOf(index),
        required: true,
        choices: part.options?.map((value) => ({ value })),
      }))}
      onSubmit={(event) => {
        event.preventDefault();
        // Entrée appelle requestSubmit même quand le bouton est désactivé.
        if (inFlight.current) return;
        inFlight.current = true;
        setSending(true);
        setError(null);
        onAnswered(
          partsAnswer(parts, new FormData(event.currentTarget)),
          event.currentTarget,
        )
          .catch((failure: Error) => setError(failure.message))
          .finally(() => {
            inFlight.current = false;
            setSending(false);
          });
      }}
      shortcuts="numbers"
    >
      {parts.map((part, index) => (
        <QuestionnaireItem
          className="gap-2"
          key={fieldOf(index)}
          name={fieldOf(index)}
          required
        >
          <QuestionnaireTitle className="mb-0 font-normal text-sm">
            <span className="font-medium">
              {t(`${part.header} :`, `${part.header}:`)}
            </span>{" "}
            {part.question}
          </QuestionnaireTitle>
          {part.options ? (
            <QuestionnaireChoices className="gap-1.5">
              {part.options.map((option) => (
                <QuestionnaireChoice
                  className="min-h-9 bg-card py-2 hover:bg-card data-checked:bg-card dark:bg-card"
                  key={option}
                  value={option}
                >
                  {option}
                </QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
          ) : null}
          <QuestionnaireInput
            aria-label={t(
              `${part.header}, avec vos propres mots`,
              `${part.header}, in your own words`,
            )}
            className="min-h-9 bg-card dark:bg-card"
            placeholder={
              part.options
                ? t(
                    "Ou répondez avec vos propres mots",
                    "Or answer in your own words",
                  )
                : t("Votre réponse", "Your answer")
            }
          />
          {/* Escouade (#602) : chaque partie est obligatoire ; l'anglais est celui de la bibliothèque. */}
          <QuestionnaireError>
            {t(
              "Cette question attend une réponse. Répondez-y pour continuer.",
              "Choose an answer to continue.",
            )}
          </QuestionnaireError>
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions className="min-h-8">
        <QuestionnairePrevious size="sm" variant="ghost">
          {t("Retour", "Back")}
        </QuestionnairePrevious>
        {several ? (
          <QuestionnaireProgress className="col-start-2 row-start-1 justify-self-end" />
        ) : null}
        <QuestionnaireNext size="sm">{t("Suivant", "Next")}</QuestionnaireNext>
        <QuestionnaireSubmit disabled={sending} size="sm">
          {sending
            ? t("Envoi…", "Sending…")
            : several
              ? t("Envoyer les réponses", "Send answers")
              : t("Envoyer la réponse", "Send answer")}
        </QuestionnaireSubmit>
      </QuestionnaireActions>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </Questionnaire>
  );
}

/**
 * The composer's drawer while the Bot waits on the person: what it asked and why, so the answer is
 * written with the question in view however far the conversation has scrolled. Dismiss puts it down
 * with nothing sent.
 *
 * A question asked whole is answered by sending from the composer. A question asked in parts, one
 * or several, is answered in the drawer, one decision at a time; a reply sent from the composer
 * instead answers it whole, in the person's own words.
 */
type QuestionNoticeProps = {
  question: WaitingQuestion;
  botName: string;
  avatarSeed: string;
  onAnswered: (answer: string, form: HTMLFormElement) => Promise<void>;
};

export function QuestionNotice(props: QuestionNoticeProps) {
  if (!useSessionView()) return null;
  // #1125 : la boîte peut remplacer une question sans passer par un état
  // vide. Les champs, l’étape, l’envoi et l’abandon appartiennent à son id.
  return <QuestionDrawer key={props.question.id} {...props} />;
}

function QuestionDrawer({
  question,
  botName,
  avatarSeed,
  onAnswered,
}: QuestionNoticeProps) {
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  const parts = question.parts?.length ? question.parts : undefined;
  return (
    <section
      aria-label={t(
        `${botName} attend votre réponse`,
        `${botName} is waiting on your answer`,
      )}
      className="flex gap-2.5 px-3 pt-2.5 pb-2"
    >
      <span aria-hidden="true" className="contents">
        <BotOrb name={botName} seed={avatarSeed} size={20} />
      </span>
      <div className="flex max-h-80 min-w-0 flex-1 flex-col gap-1 overflow-y-auto">
        <p className="text-muted-foreground text-xs">
          <span className="font-medium text-foreground">{botName}</span>
          {t(" attend votre réponse", " is waiting on your answer")}
        </p>
        <p className="whitespace-pre-wrap text-sm leading-snug">
          {question.question}
        </p>
        {question.why ? (
          <p className="whitespace-pre-wrap text-muted-foreground text-sm">
            {question.why}
          </p>
        ) : null}
        {parts ? <QuestionParts onAnswered={onAnswered} parts={parts} /> : null}
        {dismiss.error ? (
          <p className="text-destructive text-sm" role="alert">
            {dismiss.error.message}
          </p>
        ) : null}
      </div>
      <Button
        aria-label={t("Écarter la question", "Dismiss question")}
        className="-mt-1 -mr-1"
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate({ id: question.id })}
        size="icon-sm"
        title={t("Écarter sans répondre", "Dismiss without answering")}
        variant="ghost"
      >
        <IconX />
      </Button>
    </section>
  );
}
