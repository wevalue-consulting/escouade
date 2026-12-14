// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { personError } from "@openbot/shared/person-messages";
import type { RunAssertion } from "../agents/callback-token";
import { type PersonQuestion, questionConversationBot } from "./questions";
import { ApprovalRefusedError } from "./types";

/**
 * Whether a saved question can still take its answer: its conversation is still there for this Bot
 * and person, and the Bot is still theirs. Checked when the person answers, in **Vous attendent** or
 * in the conversation (`questions.ts`, `respond`), and again when the answer is carried on
 * (`person-response-sweep.ts`).
 *
 * Escouade (#196) : sortie d'`index.ts` telle quelle, pour que le test de la route lise la règle du
 * serveur et non une copie, comme `channels/run-source.ts` (#512). Chaque refus porte son code du
 * catalogue : la question reste dans **Vous attendent**, et recharger la page n'y change rien. La
 * personne lit donc ce qui s'est passé, et qu'elle peut écarter la question. `error`, qui est aussi
 * le `message` que la boucle des réponses relaie, garde la phrase d'avant, mot pour mot.
 */
export function createQuestionAuthority(deps: {
  /** The conversation of the run that asked (`channels/run-source.ts`). */
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string } | null>;
  /** Quand un relais vient d'un autre fil, le groupe d'origine décide encore des droits du tour. */
  groupScopeOfThread?: (
    threadId: string,
    actorId: string,
  ) => Promise<{ readOnly: boolean } | null>;
  /** Whether this Bot is still available to this person. */
  botAvailable: (actorId: string, botId: string) => Promise<boolean>;
}) {
  return async (question: PersonQuestion) => {
    if (
      question.sourceThreadId &&
      question.sourceThreadId !== question.threadId &&
      (
        await deps.groupScopeOfThread?.(
          question.sourceThreadId,
          question.actorId,
        )
      )?.readOnly
    ) {
      throw new ApprovalRefusedError(personError("group.read_only"));
    }
    const source = await deps.sourceForCoordinationRun({
      ...question,
      botId: questionConversationBot(question),
      depth: 0,
    });
    if (question.channelId && source?.channelId !== question.channelId)
      throw new ApprovalRefusedError(
        personError("approval.question_source_changed"),
      );
    if (!source)
      throw new ApprovalRefusedError(
        personError("approval.question_conversation_unavailable"),
      );
    if (!(await deps.botAvailable(question.actorId, question.botId)))
      throw new ApprovalRefusedError(
        personError("approval.question_bot_unavailable"),
      );
  };
}
