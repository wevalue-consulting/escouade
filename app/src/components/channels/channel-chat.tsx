import type { Message } from "@ag-ui/core";
import {
  type Attachment,
  CopilotChatConfigurationProvider,
  UseAgentUpdate,
  useAgent,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import type { RefusalPlace } from "@openbot/shared/provider-refusal";
import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import {
  answerMessage,
  askedSinceLastMessage,
  conversationQuestion,
  partsAnswer,
  QuestionNotice,
  shownAnswers,
  stillReadingAnswer,
  useConversationQuestion,
} from "@/components/approvals/question-notice";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import { attachmentModality } from "@/components/channels/chat-messages";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import {
  tabTurnSignals,
  useServerQueue,
} from "@/components/channels/composer/server-queue";
import { NomDuConsultantContext } from "@/components/channels/consultant-name";
import { useConversationColleague } from "@/components/channels/conversation-avatar";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { ConversationView } from "@/components/channels/conversation-view";
import { useMessageReactions } from "@/components/channels/message-reactions";
import { ProgressRow } from "@/components/channels/progress-row";
import { useSujetsPrecedents } from "@/components/channels/sujets-precedents";
import {
  seedMessage,
  takeFirstMessage,
  transcriptMessages,
} from "@/components/channels/transcript-messages";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import {
  type ConversationTurn,
  conversationTurn,
} from "@/lib/agents/colleague-state";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  answerPersonQuestionMutationOptions,
  approvalInboxOptions,
  carryingOnAfterApproval,
} from "@/lib/approvals";
import { useSessionView } from "@/lib/auth/session-watch";
import { attachmentUrl } from "@/lib/channels/attachments";
import {
  keepTurnAlive,
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import {
  type AgentChannel,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { runReply } from "@/lib/channels/run-reply";
import { isSubject } from "@/lib/channels/sujet";
import {
  onTurnFinishedAway,
  turnFinishedAway,
} from "@/lib/channels/turns-finished-away";
import { useConversationActivity } from "@/lib/computers/activity";
import { channelAgentId, useActiveBot } from "@/lib/copilot/active-bot";
import {
  observeApprovalAgent,
  whileObserved,
} from "@/lib/copilot/approval-context";
import { appReadsFor, offerItsOwnTools } from "@/lib/copilot/bot-offer";
import { isBrokenStream, STREAM_BROKE } from "@/lib/copilot/broken-stream";
import { chatLabels } from "@/lib/copilot/chat-labels";
import { ConversationProvider } from "@/lib/copilot/conversation";
import {
  ABSENT_AGAIN_MS,
  askWhatServerHas,
  beforeAskingAgain,
  type CutNotice,
  cutNotice,
  notChecked,
  notKept,
  notReceived,
  refusals,
  retryNotKept,
  retryNotReceived,
  stopNotConfirmed,
  stopNotYetHeard,
  stopOnServer,
  stoppedNotReceived,
} from "@/lib/copilot/cut-turn";
import { afterMs, joinWithin } from "@/lib/copilot/join-thread";
import {
  avisPiecesEcartees,
  usePiecesEcartees,
} from "@/lib/copilot/pieces-ecartees";
import {
  NO_KNOWN_READS,
  repairUnansweredToolCalls,
  unansweredToolCalls,
  withStoredAnswers,
} from "@/lib/copilot/repair-history";
import {
  actedAfterRequest,
  actedSinceLastRequest,
  lastRequestIndex,
  refusedAsRedo,
  untilLastRequest,
} from "@/lib/copilot/retry-request";
import { releaseServerOwnedInterrupts } from "@/lib/copilot/server-owned-interrupts";
import {
  followLastRun,
  isLostOnTheWay,
  retryMayHelp,
  runErrorReason,
  stoppedReason,
} from "@/lib/copilot/stopped-turn";
import {
  readThreadMessages,
  withCurrentA2uiVersions,
} from "@/lib/copilot/thread-messages";
import {
  type LineWatch,
  NEVER_ARRIVED_MS,
  watchLine,
} from "@/lib/copilot/watch-line";
import { t } from "@/lib/i18n";
import { isOnline } from "@/lib/online";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { publishedSandboxedQueryOptions } from "@/lib/sandboxed/queries";
import {
  askChannelAgent,
  messageText,
  voiceContext,
  withVoiceContext,
} from "@/lib/voice/agent-bridge";
import {
  cachedVoiceArchive,
  loadVoiceArchive,
  useVoiceArchive,
  voiceArchiveContext,
  withVoiceChats,
} from "@/lib/voice/archive";
import { useVoiceCall } from "@/lib/voice/use-voice-call";
import { queryClient } from "@/query-client";
import { newId } from "../../lib/new-id";

/**
 * How long a stalled thread join is worth waiting for before it is ended.
 *
 * Ended, not outrun. See `lib/copilot/join-thread.ts` for what a connect left in flight does to the
 * next message sent.
 */
const JOIN_DEADLINE_MS = 1500;

/**
 * Whether the roster says a turn is running in this conversation now: one this tab started from a
 * chat it has since left, or work the server runs with no browser attached.
 */
function rosterSaysWorking(channelId: string): boolean {
  const row = queryClient
    .getQueryData<{ pages: { channels: ChannelSummary[] }[] }>(
      channelKeys.list(),
    )
    ?.pages.flatMap((page) => page.channels)
    .find((channel) => channel.id === channelId);
  return (row?.busy ?? false) || (row?.work?.length ?? 0) > 0;
}

/**
 * Backstop for a message typed before the runtime agent exists; it must not be discarded.
 */
const SEND_WITHOUT_RUNTIME_AFTER_MS = 1500;

/** What a turn that never left the browser says, with the person's words back in the box. */
const NOT_SENT = t(
  "Votre message n'a pas été envoyé. Réessayez.",
  "Your message wasn't sent. Try again.",
);
/** Escouade (#527) : « Réessayer » refusé, le fil enregistré montrant une action après la demande. */
const RETRY_WOULD_REDO = t(
  "Le collègue IA a déjà agi pendant ce tour, et Réessayer le referait. Ce qu'il a fait est maintenant affiché. Écrivez-lui pour continuer.",
  "The Bot already acted during this turn, and Retry would do it again. What it did is now shown. Write to it to carry on.",
);
/** Escouade (#527) : « Réessayer » refusé, le fil enregistré n'ayant pas pu être relu. */
const RETRY_UNCHECKED = t(
  "Impossible de vérifier ce que le collègue IA a déjà fait, et Réessayer pourrait le refaire. Écrivez-lui pour continuer.",
  "Couldn't check what the Bot already did, and Retry could do it again. Write to it to carry on.",
);

/**
 * Escouade (#527) : pourquoi le dernier tour s'est arrêté sans réponse, et si « Réessayer » peut le
 * relancer. Il le peut quand la demande de ce tour est restée dans le fil : un tour qui a échoué
 * après être parti, ou que la jonction du fil rejoue en échec. Pas un message neuf qui n'a jamais
 * quitté le navigateur (`NOT_SENT`) : il est retiré du fil et ses mots reviennent dans la zone de
 * saisie, et la dernière demande du fil est alors une autre, déjà répondue.
 */
type TurnFailure = { reason: string; retryable: boolean };

type ChannelActivitySignature = {
  agentId: string;
  at: string;
  text: string;
};

function sameActivity(
  left: ChannelActivitySignature | null,
  right: ChannelActivitySignature | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.agentId === right.agentId &&
    left.at === right.at &&
    left.text === right.text
  );
}

/**
 * Whether the transcript still waits behind the placeholder.
 *
 * A channel opened from the roster waits for its whole history: the stored thread (`restoring`) and
 * its voice chats. A channel just started from the compose screen has no history; its first message
 * is already in hand and shows at once, not after a voice-chat request with nothing in it.
 *
 * Exported for its tests.
 */
export function historyIsLoading({
  restoring,
  seeded,
  voicePending,
  voiceWaitedOut = false,
}: {
  restoring: boolean;
  seeded: boolean;
  voicePending: boolean;
  /** The voice chats have had their `VOICE_WAIT_MS` since the thread came in. */
  voiceWaitedOut?: boolean;
}): boolean {
  return restoring || (!seeded && voicePending && !voiceWaitedOut);
}

/**
 * How long, once the thread is in, the conversation waits for its voice chats before showing
 * without them. A slow or failing voice service must not hold up text chat; cards that arrive after
 * this join the transcript where they belong.
 */
export const VOICE_WAIT_MS = 1500;

/** Whether `VOICE_WAIT_MS` has passed since `waiting` became true. Reset whenever it is false. */
function useWaitedOut(waiting: boolean, key: string): boolean {
  const [waitedOut, setWaitedOut] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaitedOut(key), VOICE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, key]);
  return waiting && waitedOut === key;
}

export function channelHistoryNotice({
  restoring,
  messageCount,
  lastMessageAt,
  historyAvailability,
  historyReadFailed = false,
  unreadable,
}: {
  restoring: boolean;
  messageCount: number;
  lastMessageAt: string | null;
  historyAvailability: "ready" | "unavailable";
  historyReadFailed?: boolean;
  unreadable: number;
}): string | null {
  if (restoring) return null;

  if (
    historyAvailability === "unavailable" &&
    (historyReadFailed || (messageCount === 0 && lastMessageAt !== null))
  ) {
    /*
     * Ce qui est vrai quand on écrit quand même (#242) : le serveur garde l'historique en base, mais
     * le run part de ce que montre l'écran, donc le collègue IA répond sans les messages manquants.
     * Les mêmes mots que la conversation avec un collègue IA seul (`bot.tsx`).
     */
    return t(
      "Impossible de charger les messages précédents. Ils restent enregistrés, mais le collègue IA répond sans eux.",
      "Couldn't load earlier messages. They're still saved, but the Bot is answering without them.",
    );
  }

  if (unreadable > 0) {
    return unreadable === 1
      ? t(
          "Un message précédent n'a pas pu être lu : il n'est pas affiché. Tout le reste est là.",
          "One earlier message couldn't be read, so it isn't shown. Everything else is here.",
        )
      : t(
          `${unreadable} messages précédents n'ont pas pu être lus : ils ne sont pas affichés. Tout le reste est là.`,
          `${unreadable} earlier messages couldn't be read, so they aren't shown. Everything else is here.`,
        );
  }

  return null;
}

/**
 * Insert missing durable messages before their next shared ID, keeping local content and order.
 * A shorter read can still contain missing turns after unreadable rows are filtered out. Without a
 * following shared anchor, append the missing tail: the store cannot place it among local-only rows.
 * Return the original array when nothing was added so refreshes can wait for the store to catch up.
 *
 * ONE KIND OF LOCAL CONTENT GIVES WAY: a Bot's words that the store holds more of. A reply this tab
 * never streamed (a turn the server carried on) is known here only from a read, and a read taken
 * while the platform was still catching up holds it half written. Kept as it was, "...shared with"
 * stayed the reply until the conversation was opened again. Only a reply the stored copy carries on
 * from is replaced, so a read can lengthen what is on screen and never cut it short or change it.
 *
 * READING BACK A BROKEN RUN (`readBack`), MORE OF IT, NOT ONLY MORE AFTER IT. A run whose live stream
 * broke kept some pieces of its reply and not others ("ows httpbin's JSON echo of the second other
 * fields are empty."), while the store holds every piece in order (`broken-stream.ts`). What the
 * stream delivered is always some of the stored pieces, so a longer stored copy is the whole of it
 * even when the screen's is not its beginning. And the same broken stream drew one of the three
 * browser steps a run asked for, its arguments cut short, so a message whose calls the store holds
 * every one of, and more of, takes the stored calls.
 *
 * Exported for its tests.
 */
export function mergeStoredMessages(
  local: Message[],
  stored: Message[],
  /**
   * Reading back a run whose live stream broke (`broken-stream.ts`): the store's copy of what that
   * stream drew is the whole of it. Only then does a longer stored reply win when the screen's is not
   * its beginning, and a stored message with more of a step's calls take the place of the one drawn.
   * Otherwise the screen's copy stands: a store a beat behind holds an older version of a message
   * this tab is still writing.
   */
  { readBack = false }: { readBack?: boolean } = {},
): Message[] {
  const localIds = new Set(local.map((message) => message.id));
  /*
   * The store can name a tool call's message differently from the live turn — `assistant-call_1`
   * where the stream said `call_1` — so a stored message whose every call the live turn already
   * holds is that live message, not a missing one. Added as missing, its card was drawn twice.
   */
  const localByCall = new Map<string, string>();
  for (const message of local) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? [])
      localByCall.set(call.id, message.id);
  }
  /*
   * One the live turn holds some of the calls of is that message too: a broken stream drew only the
   * first of a step's calls. Two live messages sharing its calls is not one message, and is left be.
   */
  const heldAs = (message: Message): string | undefined => {
    if (localIds.has(message.id)) return message.id;
    if (message.role !== "assistant" || !message.toolCalls?.length) return;
    const holders = new Set(
      message.toolCalls
        .map((call) => localByCall.get(call.id))
        .filter((holder) => !readBack || holder !== undefined),
    );
    const [holder] = holders;
    return holders.size === 1 ? holder : undefined;
  };
  const seenStored = new Set<string>();
  const before = new Map<string, Message[]>();
  /** The stored copy of each local message the store holds, by the local id. */
  const storedFor = new Map<string, Message>();
  let pending: Message[] = [];
  for (const message of stored) {
    if (seenStored.has(message.id)) continue;
    seenStored.add(message.id);
    const held = heldAs(message);
    if (held !== undefined) {
      if (pending.length > 0) before.set(held, pending);
      pending = [];
      if ((readBack || held === message.id) && !storedFor.has(held))
        storedFor.set(held, message);
    } else {
      pending.push(message);
    }
  }
  let lengthened = false;
  const current = local.map((message) => {
    const later = storedFor.get(message.id);
    if (message.role !== "assistant" || later?.role !== "assistant")
      return message;
    const content =
      typeof message.content === "string" &&
      typeof later.content === "string" &&
      later.content.length > message.content.length &&
      (readBack || later.content.startsWith(message.content))
        ? later.content
        : undefined;
    const toolCalls = readBack
      ? moreCalls(message.toolCalls, later.toolCalls)
      : undefined;
    if (content === undefined && toolCalls === undefined) return message;
    lengthened = true;
    return {
      ...message,
      ...(content !== undefined ? { content } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
  });
  if (!lengthened && before.size === 0 && pending.length === 0) return local;
  return [
    ...current.flatMap((message) => [
      ...(before.get(message.id) ?? []),
      message,
    ]),
    ...pending,
  ];
}

type ToolCalls = Extract<Message, { role: "assistant" }>["toolCalls"];

/**
 * The stored calls, when they are more of the live ones: every live call is among them, and the
 * store has another, or more of one's arguments. Otherwise nothing, and the live calls stand.
 */
function moreCalls(live: ToolCalls, stored: ToolCalls): ToolCalls {
  if (!stored?.length) return undefined;
  const storedById = new Map(stored.map((call) => [call.id, call]));
  const calls = live ?? [];
  if (!calls.every((call) => storedById.has(call.id))) return undefined;
  const longer = calls.some(
    (call) =>
      (storedById.get(call.id)?.function.arguments.length ?? 0) >
      call.function.arguments.length,
  );
  return stored.length > calls.length || longer ? stored : undefined;
}

/** How long a read-back waits before each read of the stored thread. */
const READ_BACK_DELAYS_MS = [250, 750, 1500, 3000];

/**
 * Escouade (#2118) : ce qu'une liaison vivante a pour montrer que l'arrêt est arrivé. Le serveur
 * répond d'ordinaire en une fraction de seconde ; au-delà, la personne reprend la main sans elle.
 */
const STOP_GRACE_MS = 1500;
/** Ce qu'un message suivant attend, au plus, que le tour arrêté soit fini sur le serveur. */
const STOP_SETTLE_MS = 5000;
/** Combien de fois ce que le tour arrêté a laissé est relu. */
const STOP_READS = 4;
/** À quel rythme l'arrêt d'un tour que le serveur prépare peut-être est redemandé. */
const STOP_AGAIN_MS = 1000;
/** Au-delà, un tour que le serveur n'arrête pas est seulement suivi jusqu'à sa fin. */
const LATE_STARTS = 10;
/** Après ces demandes d'arrêt sans réponse, elles s'espacent. */
const QUICK_STOPS = 10;
const SLOWER_STOPS_MS = 7000;

/**
 * Whether the store holds this drawn Bot message, and no less of it than was drawn: its words, and
 * each of its calls with its arguments.
 */
function holdsWhole(stored: readonly Message[], drawn: Message): boolean {
  if (drawn.role !== "assistant") return true;
  const calls = drawn.toolCalls ?? [];
  const copy = stored.find(
    (message) =>
      message.role === "assistant" &&
      (message.id === drawn.id ||
        (calls.length > 0 &&
          (message.toolCalls ?? []).some((call) => call.id === calls[0]?.id))),
  );
  if (copy?.role !== "assistant") return false;
  const words = typeof drawn.content === "string" ? drawn.content.length : 0;
  const storedWords =
    typeof copy.content === "string" ? copy.content.length : 0;
  if (storedWords < words) return false;
  const storedCalls = new Map(
    (copy.toolCalls ?? []).map((call) => [call.id, call]),
  );
  return calls.every(
    (call) =>
      (storedCalls.get(call.id)?.function.arguments.length ?? -1) >=
      call.function.arguments.length,
  );
}

/**
 * The uploaded id and filename an `Attachment` carries once it is `ready`, read from the
 * `metadata` the composer's `onUpload` stamped on it — see `composer/attachments.ts`. Not the
 * SDK's own `attachment.id`, which is a client-side handle for the upload placeholder rather than
 * the id this deployment stored the file under.
 */
function uploadedAttachment(attachment: Attachment): {
  attachmentId: string;
  filename?: string;
} {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown; filename?: unknown }
    | undefined;
  const attachmentId = metadata?.attachmentId;
  if (typeof attachmentId !== "string") {
    throw new Error("Attachment is missing its uploaded id.");
  }
  const filename =
    typeof metadata?.filename === "string" ? metadata.filename : undefined;
  return filename ? { attachmentId, filename } : { attachmentId };
}

/**
 * One attachment, turned into the part shape a stored message carries.
 *
 * THE MODALITY COMES FROM THE BYTES, NOT FROM `attachment.type`, AND THIS IS THE ONLY PLACE IT CAN.
 *
 * `attachment.type` is the browser's claim, fixed before the upload and never reconciled with what
 * the file turned out to be. The server stopped trusting it — `resolvePart` decides an attachment's
 * modality with `classifyAttachment` on its own sniffed `mimeType` — but that correction lives on
 * the server and never comes back here. What this function writes IS the stored message, so a
 * `document` written here is what every later render of that message reads, for ever: a screenshot
 * whose part the browser mislabelled drew a grey file card over the picture, and the transcript's
 * document probe then paid a whole-file read per render for the privilege.
 *
 * Narrowed through the source union rather than read straight off, for the reason `parkedTiles` in
 * `chat-transcript.tsx` narrows the same field: a `data` source's `mimeType` is `file.type`, the
 * very claim being refused, and only a `url` source has been past the server. `attachmentModality`
 * falls back to the declared type when there is no corroborated one, so an attachment that somehow
 * arrives unuploaded is written exactly as it used to be.
 *
 * The comment this replaces said only "image" and "document" reach here because the composer's
 * upload config accepts no other kind of file. That reason is no longer true — the config's
 * `accept` is now the wildcard, and it is `screenPickedFiles` that holds the line. The conclusion still
 * holds; the justification had rotted, which is why the modality is now derived rather than cast.
 */
function toAttachmentPart(attachment: Attachment) {
  const { attachmentId, filename } = uploadedAttachment(attachment);
  const { source } = attachment;
  const mimeType =
    source.type === "url" && source.mimeType ? source.mimeType : undefined;
  return {
    type: attachmentModality(attachment.type, mimeType),
    source: { type: "url" as const, value: attachmentUrl(attachmentId) },
    metadata: filename ? { attachmentId, filename } : { attachmentId },
  };
}

/**
 * A plain string when there is nothing attached, exactly as every message in every channel has
 * always been sent — never a single-element array wrapping the same text, which every existing
 * reader would take a different path for no gain. With attachments, the text goes first as its
 * own part and is left out entirely when empty, since an empty text part is noise the model has
 * to read past.
 *
 * Exported for the test that pins this wire format. Reaching it through `deliver`/`say` would mean
 * standing up `useAgent`'s runtime, the thread join and the ready/join gates around it just to
 * observe a pure string-in-object-out mapping — none of that machinery bears on what this function
 * decides, so a narrow export is the honest way to test the contract without restructuring the
 * module around a test.
 */
export function toMessageContent(
  trimmed: string,
  attachments: readonly Attachment[],
) {
  if (attachments.length === 0) return trimmed;
  const refs = attachments.map(toAttachmentPart);
  return trimmed ? [{ type: "text" as const, text: trimmed }, ...refs] : refs;
}

/**
 * #1626 : la demande du fil porte-t-elle ces mots et ces pièces jointes, ni plus ni moins ? Les
 * pièces se comparent par l'identifiant sous lequel le serveur les garde. Une pièce sans identifiant
 * ne se compare pas : la réponse est non, et rien n'est retiré du champ.
 */
export function carriesDraft(
  content: Message["content"],
  draft: Pick<ComposerDraft, "text" | "attachments">,
): boolean {
  const parts =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? (content as { type?: unknown; text?: unknown; metadata?: unknown }[])
        : [];
  const text = parts
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("\n")
    .trim();
  const sent = parts.flatMap((part) => {
    const id = (part.metadata as { attachmentId?: unknown } | undefined)
      ?.attachmentId;
    return part.type !== "text" && typeof id === "string" ? [id] : [];
  });
  let held: string[];
  try {
    held = draft.attachments.map(
      (attachment) => uploadedAttachment(attachment).attachmentId,
    );
  } catch {
    return false;
  }
  return (
    text === draft.text.trim() &&
    sent.length === held.length &&
    sent.every((id, index) => id === held[index])
  );
}

/** What the roster's "last thing said" reads when a message carried no caption. */
function describeAttachments(attachments: readonly Attachment[]): string {
  if (attachments.length === 1) {
    const { filename } = uploadedAttachment(attachments[0]);
    return filename
      ? t(`A envoyé ${filename}`, `Sent ${filename}`)
      : t("A envoyé une pièce jointe", "Sent an attachment");
  }
  return t(
    `A envoyé ${attachments.length} pièces jointes`,
    `Sent ${attachments.length} attachments`,
  );
}

/** The components this deployment's people wrote, which a Bot draws as tools of those names. */
function authoredComponents(): ReadonlySet<string> {
  return new Set(
    (
      queryClient.getQueryData(publishedSandboxedQueryOptions().queryKey) ?? []
    ).map((component) => component.name),
  );
}

/**
 * One channel's conversation with one coworker.
 *
 * The local agent id is channel-scoped so two channels with the same coworker keep separate
 * durable threads.
 */
export function ChannelChat({
  channel,
  computerId,
  runtimeAgentId,
  unavailable: readFailed = false,
  onTurn,
}: {
  channel: AgentChannel;
  /** Poste que la personne a le droit de consulter dans cette conversation. */
  computerId?: string;
  runtimeAgentId: string;
  /** #1106 : la relecture du sujet a échoué. */
  unavailable?: boolean;
  /**
   * Escouade (#86) : au travail et réfléchit, à chaque changement, pour la tête du collègue IA dans
   * l'en-tête de la conversation, qui est hors de ce composant. Au repos quand il se démonte.
   */
  onTurn?: (turn: ConversationTurn) => void;
}) {
  // The core attaches the frontend tool registry; direct agent runs do not.
  const { copilotkit } = useCopilotKit();
  const unavailable = !useSessionView() || readFailed;
  const writable = !unavailable && channel.active;
  // Mentions are scoped to the channel's permitted agents.
  const { data: agentProfiles } = useQuery(agentListQueryOptions());
  const botProfile = agentProfiles?.find(
    (profile) => profile.id === runtimeAgentId,
  );
  /*
   * Escouade (#505) : une conversation avec ce collègue IA seul est un sujet, sauf celle d'une tâche
   * confiée. Un refus « trop long » ou « trop volumineux » y parle de nouveau sujet. Une référence,
   * lue par les abonnements du tour sans les refaire.
   */
  const refusalPlace = useRef<RefusalPlace>("subject");
  refusalPlace.current = channel.task ? "conversation" : "subject";
  const localAgentId = channelAgentId(channel.id);
  const { agent, isReady } = useAgent({
    agentId: localAgentId,
    runtimeAgentId,
    threadId: channel.threadId,
    updates: [
      UseAgentUpdate.OnMessagesChanged,
      UseAgentUpdate.OnRunStatusChanged,
    ],
  });
  /*
   * FOR THE AGENT'S TURNS, NOT THE SCREEN'S. A turn goes on after the person leaves this
   * conversation, and a step a rule asks about is still sent to the gate with this conversation,
   * which needs the run's input captured. Leaving lets the observer go, and it stops once the last
   * turn started here (`whileObserved`, below) is over. It used to stop on leaving, and a run that
   * started after that went to the gate under the previous run's id.
   *
   * And the agent is given its own Bot's offer as it is made, so its runs, here or after the person
   * has left, are offered this Bot's tools and never the screen's (`bot-offer.ts`).
   */
  const queries = useQueryClient();
  useEffect(() => {
    offerItsOwnTools(agent, runtimeAgentId, queries);
    return observeApprovalAgent(agent);
  }, [agent, runtimeAgentId, queries]);

  /**
   * First-message seed from the compose screen. It is taken once per mount and retained until the
   * agent has its own messages because joining a fresh thread can temporarily empty the agent.
   */
  const [session] = useState(outboxSession);
  const [first] = useState(() => {
    const pending = takeFirstMessage(channel.id);
    return pending ? { seed: seedMessage(pending.text, newId()) } : null;
  });
  const seed = first?.seed ?? null;

  /** Cleared by the send-on-mount effect without restarting it. */
  const seedRef = useRef(first);

  /** Promise gate for ordering the first message after the thread join when possible. */
  const openJoinGate = useRef<() => void>(() => {});
  const joinGate = useRef<Promise<void> | null>(null);
  if (joinGate.current === null) {
    const gate = Promise.withResolvers<void>();
    joinGate.current = gate.promise;
    openJoinGate.current = gate.resolve;
  }
  const joinGatePromise = joinGate.current;

  /**
   * Opened once the join has replayed the thread, or given up, and before history is read. Every
   * read of the store waits for it; see `pull` below.
   */
  const openJoined = useRef<() => void>(() => {});
  const joinedGate = useRef<Promise<void> | null>(null);
  if (joinedGate.current === null) {
    const gate = Promise.withResolvers<void>();
    joinedGate.current = gate.promise;
    openJoined.current = gate.resolve;
  }
  const joinedPromise = joinedGate.current;

  /** Promise gate so messages typed before runtime readiness wait instead of being discarded. */
  const openReadyGate = useRef<() => void>(() => {});
  const readyGate = useRef<Promise<void> | null>(null);
  if (readyGate.current === null) {
    const gate = Promise.withResolvers<void>();
    readyGate.current = gate.promise;
    openReadyGate.current = gate.resolve;
  }
  const readyGatePromise = readyGate.current;
  const isReadyRef = useRef(isReady);
  isReadyRef.current = isReady;

  /*
   * THE AGENT IS READ WHEN IT IS USED, NEVER CAPTURED BEFORE A WAIT. `useAgent` hands back a
   * provisional agent until the proxied one is registered, and a different object afterwards. The
   * stale one still runs and still reaches the thread, so the answer is stored and shows up on the
   * next reload while the rendered agent sits empty. `say` waits, so it spans that swap.
   */
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const voiceArchive = useVoiceArchive(channel.id);
  const [voiceContextNotice, setVoiceContextNotice] = useState<string | null>(
    null,
  );

  /**
   * History has been asked for and has not arrived. True for a channel opened from the roster, where
   * an empty transcript is also a real answer; false for one started from the compose screen, which
   * already has the message that started it.
   */
  const [restoring, setRestoring] = useState(seed === null);
  /**
   * Escouade (#86) : la jonction du fil porte un tour que le collègue n'a pas fini, et le suit
   * jusqu'à sa fin (`onAnswering`). La tête de l'en-tête le dit au travail : un tour que ce montage
   * n'a pas lancé, quand la ligne de la conversation a perdu son `busy` à une relecture de la liste.
   */
  const [joinCarries, setJoinCarries] = useState(false);
  /**
   * How many stored turns this app could not read.
   *
   * Held rather than derived, because the transcript is the running agent's once history is handed
   * over: `agent.messages` is what was restored, and what was dropped on the way in is not
   * recoverable from it.
   */
  const [unreadable, setUnreadable] = useState(0);
  const [historyAvailability, setHistoryAvailability] = useState<
    "ready" | "unavailable"
  >("ready");
  const [historyReadFailed, setHistoryReadFailed] = useState(false);
  /**
   * Why the last run ended without an answer, drawn under the transcript.
   *
   * Set by a turn of this mount that fails, and on joining the thread when the history it replays
   * ends in a failed run (`followLastRun`), so the failure is still there after a reload. Cleared by
   * the next turn.
   */
  const [runError, setRunError] = useState<TurnFailure | null>(null);
  /*
   * Escouade (#540) : la personne a arrêté le tour (« Arrêter le collègue IA »). Ce n'est pas un
   * échec (rien sous le fil), mais le collègue IA n'a rien fini : sa tête revient au repos. Remis à
   * faux par le tour suivant, comme `runError`.
   */
  const [stoppedByPerson, setStoppedByPerson] = useState(false);
  // Mount reads and Bot refreshes share one ordering: only the newest read owns the notice.
  const historyReadVersion = useRef(0);
  useEffect(() => {
    if (isReady) openReadyGate.current();
  }, [isReady]);

  /*
   * Escouade (#1838) : les pièces jointes que le dernier tour n'a pas envoyées au collègue IA. Avant la
   * jonction ci-dessous, qui rejoue les tours gardés aux abonnés que l'agent a déjà.
   */
  const [ecartees, oublierEcartees] = usePiecesEcartees(agent);

  // Join the gateway socket, restore durable history, then release the first-message gate.
  useEffect(() => {
    if (!isReady) return;
    let current = true;
    const version = ++historyReadVersion.current;
    // Before the connect: it is handed the subscribers the agent has when it starts.
    const lastRun = followLastRun(agent, refusalPlace.current);
    const watch = watchLine({
      agent,
      joining: true,
      place: refusalPlace.current,
    });
    lineWatch.current = watch;
    const epoch = stopEpoch.current;

    void (async () => {
      let joined: "connected" | "deadline" = "deadline";
      try {
        // Bounded, and finished when it returns; `join-thread.ts` has why that matters.
        joined = await joinWithin({
          // A turn too: restoring a thread can run the calls it left unanswered.
          connect: whileObserved(agent, () =>
            copilotkit.connectAgent({ agent }),
          ),
          deadline: afterMs(JOIN_DEADLINE_MS),
          detach: () => agent.detachActiveRun(),
          /*
           * A Bot still answering keeps the join, which streams the rest of its reply in. Heard from
           * the replay, or from the roster when the replay is slower than the deadline: a step of
           * 20 lookups replays its calls and the answers so far, and ended at the deadline, the 9
           * still running never reached this screen, the composer sent the next message at once,
           * and it went out saying those 9 had been interrupted. The gateway ends the join itself
           * once the thread's run is over, so a roster that is late to clear cannot hold it open.
           */
          answering: () => lastRun.running() || rosterSaysWorking(channel.id),
          onAnswering: () => {
            if (current) setRestoring(false);
            if (current) setJoinCarries(true);
          },
        });
      } catch {
        /*
         * A join that throws is a join that is over. It must not take the gate with it: everything
         * typed afterwards waits on that gate, so a throw here would silence the conversation
         * rather than degrade it. History is restored below either way.
         */
      } finally {
        lastRun.stop();
        watch.stop();
        openJoined.current();
      }
      // Escouade (#2118) : la liaison de la jonction est morte, pas le tour qu'elle suivait.
      if (current && watch.cut())
        await followWithoutLineRef.current(agent, watch, epoch);
      setJoinCarries(false);
      // Escouade (#1838) : un rejeu coupé au délai a pu s'arrêter avant le dernier tour. Mieux vaut ne
      // rien dire jusqu'au prochain que de nommer une pièce repartie depuis.
      if (joined !== "connected" && current) oublierEcartees();
      /*
       * The last run failed, so say so again, as the turn did when it failed. Only from a replay
       * that finished: one ended at the deadline may stop short of the run that answered. Not over
       * a turn already waiting to go, which clears it the moment it starts.
       */
      const failed = joined === "connected" ? lastRun.failure() : null;
      if (failed !== null && current && turnsRef.current === 0) {
        // Its request is in the replayed thread, so it can be run again (#527).
        setRunError((shown) => shown ?? { reason: failed, retryable: true });
      }

      try {
        const stored = await readThreadMessages(
          channel.threadId,
          runtimeAgentId,
        );
        const isCurrent = current && version === historyReadVersion.current;
        if (isCurrent) {
          // The gateway snapshot can lag the store. Keep its valid local rows even when the
          // corresponding stored row is unreadable, while restoring other readable additions.
          // The snapshot's interfaces are read in the A2UI version CopilotKit reads now, as the
          // store's are (thread-messages.ts), or the local copy kept here would not draw.
          const messages = mergeStoredMessages(
            withCurrentA2uiVersions(agent.messages),
            stored.messages,
          );
          if (messages !== agent.messages) agent.setMessages(messages);
        }
        /*
         * Said on screen rather than only counted. A turn the history store holds and this app cannot
         * parse is left out of the transcript, and a record people read back must not have a hole in
         * it that nothing accounts for. Set even when nothing was restored: a thread whose every turn
         * is unreadable is exactly the case where silence would read as "this conversation is empty".
         */
        if (isCurrent) {
          setUnreadable(stored.unreadable);
          setHistoryAvailability(stored.availability);
          // A gateway snapshot may be partial; neither it nor a later send proves this read succeeded.
          setHistoryReadFailed(stored.availability === "unavailable");
        }
      } finally {
        // Cleared on failure too: placeholders over an empty transcript promise messages that are
        // never coming.
        if (current) setRestoring(false);
        // Release even on join/restore failure; the gate orders messages, not withholds them.
        openJoinGate.current();
      }
    })();

    return () => {
      current = false;
      watch.stop();
    };
  }, [
    copilotkit,
    agent,
    isReady,
    channel.id,
    channel.threadId,
    runtimeAgentId,
    oublierEcartees,
  ]);

  /*
   * A turn nobody here streamed, surfaced while the channel is open.
   *
   * A relayed handoff answer runs on the server and lands in this thread with no browser attached.
   * The roster hears about it — the activity socket patches the channel-list cache — but this
   * transcript restores history once, on mount, and would show the new turn only after leaving and
   * coming back. So it watches that same cache: when this channel's `lastMessageAt` advances to a
   * moment a Bot authored, the durable history is read again. Riding the roster's own cache rather
   * than a second subscription means "the sidebar updated" and "the transcript refreshes" are the
   * one signal, and cannot drift apart.
   *
   * The same merge as mount places a recovered durable prefix before its shared local anchors,
   * preserving current content and local-only messages in both the transcript and the next run.
   *
   * Retried briefly, because the roster is patched when the turn is on record with the runner and
   * the platform's read of the thread can be a beat behind it.
   */
  /* The read below, for a turn that ends without the roster saying so: see `carryingOn`. */
  const pullHistoryRef = useRef<(() => void) | null>(null);
  /*
   * Escouade (#435) : how many of the Bot's lines the server has written in this conversation since
   * it was opened here, as the roster announces them, this tab's own reports set aside. An answer
   * the server carries on ends on one of them, even when nothing lands in the transcript: see
   * `stillReadingAnswer`.
   */
  const [botLinesHeard, setBotLinesHeard] = useState(0);
  useEffect(() => {
    const authoredActivity = (): ChannelActivitySignature | null => {
      const cache = queryClient.getQueryData<{
        pages: { channels: ChannelSummary[] }[];
      }>(channelKeys.list());
      const summary = cache?.pages
        .flatMap((page) => page.channels)
        .find((row) => row.id === channel.id);
      // Only a Bot's turn is news here; a person's own line arrives through the run that sent it.
      if (
        !summary ||
        summary.lastMessageAgentId === null ||
        summary.lastMessageAt === null ||
        summary.lastMessage === null
      ) {
        return null;
      }
      return {
        agentId: summary.lastMessageAgentId,
        at: summary.lastMessageAt,
        text: summary.lastMessage,
      };
    };

    const initialActivity = authoredActivity();
    let lastSeen = initialActivity;
    let cancelled = false;

    const pull = () => {
      const version = ++historyReadVersion.current;
      const isCurrent = () =>
        !cancelled && version === historyReadVersion.current;
      void (async () => {
        /*
         * NOT BEFORE THE JOIN HAS REPLAYED THE THREAD. The join (above) rebuilds the transcript by
         * replaying the thread's events onto the messages the agent holds when it starts, and a Bot's
         * reply is built there by adding each piece of text to the message of its id. A read merged in
         * first put that reply on the agent whole, so the replay added it again behind itself: "...
         * I'll wait for your answer.I've asked: ... I'll wait for your answer." in one bubble, until a
         * reload. The roster can announce a Bot's turn at any moment, the moment the conversation
         * opens included, so every read waits for the join to be over.
         */
        await joinedPromise;
        if (!isCurrent()) return;
        let sawReady = false;
        for (const delayMs of [0, 750, 1500]) {
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          if (!isCurrent()) return;
          const stored = await readThreadMessages(
            channel.threadId,
            runtimeAgentId,
          );
          if (!isCurrent()) return;
          if (stored.availability === "unavailable") {
            // Only an exhausted refresh with no successful read is a failure to announce. Keep the
            // last known ready notice when the store already answered this refresh cycle.
            if (delayMs === 1500 && !sawReady) {
              setHistoryAvailability("unavailable");
              setHistoryReadFailed(true);
            }
            continue;
          }
          sawReady = true;
          // A ready read owns the notice even when every readable id is already on screen.
          setUnreadable(stored.unreadable);
          setHistoryAvailability("ready");
          setHistoryReadFailed(false);
          const current = agentRef.current;
          const messages = mergeStoredMessages(
            withCurrentA2uiVersions(current.messages),
            stored.messages,
          );
          if (messages === current.messages) continue;
          current.setMessages(messages);
          return;
        }
      })();
    };

    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      const activity = authoredActivity();
      if (activity && !sameActivity(activity, lastSeen)) {
        lastSeen = activity;
        if (sameActivity(selfReportedBotActivity.current, activity)) return;
        setBotLinesHeard((heard) => heard + 1);
        pull();
      }
    });
    /*
     * A turn of this channel that outlived the chat it was started in, finished now. Its reply was stored and never
     * streamed here, so it is read: see `turns-finished-away.ts`.
     */
    const offFinishedAway = onTurnFinishedAway(channel.id, pull);
    pullHistoryRef.current = pull;
    void (async () => {
      await joinGatePromise;
      if (
        !cancelled &&
        initialActivity &&
        !sameActivity(selfReportedBotActivity.current, initialActivity)
      ) {
        pull();
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe();
      offFinishedAway();
      pullHistoryRef.current = null;
    };
  }, [
    channel.id,
    channel.threadId,
    joinGatePromise,
    joinedPromise,
    runtimeAgentId,
  ]);

  // Tool calls from this conversation act on this coworker's own computer.
  useActiveBot(unavailable ? undefined : runtimeAgentId);
  // And what they did there is what the Activity pane beside its screen lists, whichever way they ran.
  useConversationActivity(runtimeAgentId, agent.messages);

  const skillCommands = useSkillCommands(runtimeAgentId);
  /*
   * The model this conversation's Bot answers on. Only a Bot that runs inside OpenBot uses OpenBot's
   * model, so only it gets a picker; a Bot on its own framework picks its own model.
   */
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: botProfile?.runsOnOpenBotModel === true,
  });
  const runModel = useConversationModel(
    channel.id,
    botProfile?.runsOnOpenBotModel ? models.data : undefined,
  );
  /*
   * History is the snapshot, the stored thread AND the voice archive. The transcript shows none of
   * it until all three are in, so it lands once at the bottom instead of drawing the conversation
   * and then splicing call cards into it; the notice waits for the same moment, so it appears in
   * the commit that shows the history rather than a render later, shrinking the view under it.
   */
  const voiceWaitedOut = useWaitedOut(
    !restoring && seed === null && voiceArchive.pending,
    channel.id,
  );
  const historyLoading = historyIsLoading({
    restoring,
    seeded: seed !== null,
    voicePending: voiceArchive.pending,
    voiceWaitedOut,
  });
  const historyNotice = channelHistoryNotice({
    restoring: historyLoading,
    messageCount: agent.messages.length,
    lastMessageAt: channel.lastMessageAt,
    historyAvailability,
    historyReadFailed,
    unreadable,
  });

  const awaitingReply = useRef(false);
  /**
   * WHY THIS TURN ENDED WITHOUT AN ANSWER, KEPT WHERE `deliver` CAN STILL SEE IT — because the one
   * thing that knows is a subscriber, and the one thing that has to act on it is an `await`.
   *
   * `copilotkit.runAgent` DOES NOT REJECT ON A FAILED RUN. `CopilotKitCore.runAgent` catches
   * everything the agent throws, reports it through `emitError` as `AGENT_RUN_FAILED`, and returns
   * `{ result: undefined, newMessages: [] }` — a value indistinguishable from a run that finished
   * with nothing to say. So a gateway 503, a stream that dies, a model that refuses the request:
   * every one of them arrived here as a resolved promise, and `say` reported success for a turn
   * that never reached the server.
   *
   * WHAT THAT COST, WHICH IS THE REASON THIS EXISTS. `say` resolving is what every caller reads as
   * "it went". The composer clears the box and gives up the chips it was riding; the queue empties
   * into a draft nothing retries; `conversation-view.tsx` never runs either of the failure paths it
   * has written for exactly this. The person is left with the failed turn in the transcript and a
   * notice under it, the words unretryable, and the files behind them staged rows that nothing on
   * any screen points at any more. The notice is honest and everything under it was not.
   *
   * READ OFF THE SAME `fail` THE NOTICE IS, and deliberately not from a second subscription of its
   * own. `fail` already answers the one question a separate subscriber would get wrong: a turn the
   * PERSON stopped also reaches `onRunFailed`, with an abort, and `onStop` clears `awaitingReply`
   * before it — so Stop is not a failure here and nothing restores a draft somebody chose to end.
   *
   * ONE SLOT FOR ONE TURN AT A TIME, the same assumption `awaitingReply` beside it already makes.
   * Two overlapping turns — a component button pressed during a composer send — would have the
   * second clear the first's reason, which reports the earlier turn as successful. That is the
   * pre-existing shape of `awaitingReply`, not a new one, and narrowing it means giving a run a
   * handle that `copilotkit.runAgent` does not hand back.
   */
  const turnFailure = useRef<string | null>(null);
  /**
   * #1626 : vide le champ quand « Réessayer » relance la demande que l'échec y avait remise, et
   * qu'il la contient encore telle quelle (`Composer`). Sans cela, Envoyer la ferait partir deux fois.
   */
  const clearRetriedDraft =
    useRef<(isRequest: (draft: ComposerDraft) => boolean) => void>(null);
  /**
   * #1626 : la demande que le dernier envoi du champ a mise dans le fil, quand son tour a échoué.
   * Oubliée à chaque envoi du champ : un envoi refusé avant d'entrer dans le fil (modèle non
   * enregistré, suite refusée) remet aussi ses mots, mais « Réessayer » relancerait alors une autre
   * demande, et le champ ne doit pas être vidé.
   */
  const failedRequest = useRef<string | null>(null);
  /** A run of the turn going here failed because its stream reached this browser out of shape. */
  const streamBroke = useRef(false);
  /**
   * Escouade (#2117) : la liaison d'un run de ce tour a été coupée, et si ce run avait commencé.
   * `deliver` demande alors au serveur ce qu'il a reçu, avant de dire l'envoi raté.
   */
  const cut = useRef<{ started: boolean } | null>(null);
  /** Escouade (#2117) : le premier run de ce tour. Une relance ne se reconnaît qu'à lui. */
  const turnRun = useRef<string | null>(null);
  const [cutShown, setCutShown] = useState<CutNotice | null>(null);
  /** Escouade (#2117) : si ce tour échoue, celui qui l'envoie remet ses mots (champ ou file). */
  const wordsComeBack = useRef(false);
  /**
   * Escouade (#2117) : la demande encore à l'écran que le serveur n'a peut-être pas, ses mots rendus au
   * champ ou à la file. Ils repartiront sous un autre identifiant : `deliver` relit le fil avant.
   */
  const notOnServer = useRef<string | null>(null);
  /** Escouade (#599) : le serveur a refusé la relance de ce tour, le collègue IA ayant déjà agi. */
  const redoRefused = useRef(false);
  const assistantMessagesBeforeRun = useRef<Set<string>>(new Set());
  /** The reply this turn last told the roster about, so a later run of the turn says only what's new. */
  const reportedReply = useRef<string | null>(null);

  /*
   * TWO DIFFERENT FACTS ABOUT ONE TURN, AND NEITHER OF THEM IS `agent.isRunning`.
   *
   * `turnsInFlight` counts what a person would call the Bot having the turn: from the moment `say`
   * is entered until the whole thing has come back, browser actions in the middle included. It is
   * what decides whether the next thing typed is sent or parked, and what tells the queue its wait
   * is over.
   *
   * `runsInFlight` counts what Stop can actually reach: the run `copilotkit.runAgent` opens, and
   * nothing before it. A turn can be in flight for a second and a half before that, while `say`
   * waits for the runtime agent, and a Stop drawn in that window aborts a controller nobody has
   * made yet.
   *
   * `agent.isRunning` looks like both and is neither. It reports the run on the wire, and a turn
   * that touches the browser is several runs in a row: the Bot asks for a click, the run ENDS so
   * the browser can answer it, and another run starts carrying the answer. The agent reports itself
   * idle in every one of those gaps — the truth about the wire and a lie about the turn. OpenBot
   * registers every computer tool as a frontend tool, so the gaps open on ordinary work rather than
   * on some edge case, and anything keyed on the turn ending fires in the middle of one instead.
   *
   * Counters rather than booleans because nothing stops a second turn being started from a
   * component button while the first is still going, and two overlapping turns must not have the
   * first one to finish declare the conversation idle.
   */
  const [turnsInFlight, setTurnsInFlight] = useState(0);
  /* Authoritative once this screen unmounts, where `setTurnsInFlight` becomes a no-op. */
  const turnsRef = useRef(0);
  /**
   * Escouade (#427) : les signaux du tour en cours, « travaille », battement et « a fini », sous
   * l'identifiant du tour et dans l'ordre (`tabTurnSignals`). Le serveur tient le fil « au travail »
   * tant qu'il entend le battement, et non jusqu'à un « a fini » qu'un onglet fermé ne dit jamais.
   */
  const [turnSignals] = useState(() =>
    tabTurnSignals({
      busy: (channelId, busy, turn) =>
        setChannelBusy({ channelId, busy, turn }),
      alive: keepTurnAlive,
    }),
  );
  /** Whether this chat is still on screen, for a turn that finishes after it closed. */
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  const [runsInFlight, setRunsInFlight] = useState(0);

  /*
   * THE THIRD FACT: THE SERVER HAS THE TURN. When the person answers an approval, the run that asked
   * has already ended here (it stopped on the interrupt), and the server runs the action and carries
   * the conversation on in a turn no browser streams. Neither counter above sees it and neither does
   * `agent.isRunning`, so the conversation sat idle, with no "Thinking" and no Stop, for as long as
   * the Bot went on working: found on the Mac, after Allow once on a Google Maps step.
   *
   * Read from the approval itself, which the server marks `completed` only once that turn has ended,
   * so it is the same record whichever tab or device decided it. Polled faster while it is going, so
   * the conversation stops saying it is working soon after it is done.
   */
  const carryingOn =
    useQuery({
      ...approvalInboxOptions(),
      select: (inbox) => carryingOnAfterApproval(inbox, channel.threadId),
      refetchInterval: (query) =>
        carryingOnAfterApproval(query.state.data, channel.threadId)
          ? 2_000
          : 10_000,
    }).data === true;
  /*
   * When the server's turn ends, what it wrote is read, whether or not the roster says the Bot
   * replied. A turn the person stopped has no reply to announce, and what it said before the Stop
   * would otherwise appear only when the conversation was opened again.
   */
  const wasCarryingOn = useRef(false);
  useEffect(() => {
    if (wasCarryingOn.current && !carryingOn) pullHistoryRef.current?.();
    wasCarryingOn.current = carryingOn;
  }, [carryingOn]);

  /*
   * Escouade (#86, spec 07) : la tête de l'en-tête dit ce que fait le collègue IA. Le tour et la
   * reprise après une validation, pas `agent.isRunning`, pour les raisons dites plus haut ; pendant
   * le tour, « réfléchit » tant qu'aucun appel d'outil n'attend son résultat. Rejoindre le fil, à
   * chaque ouverture, met aussi `agent.isRunning` à vrai le temps de la jonction : compté, il ferait
   * dire « au travail » puis « a fini » à un collègue au repos. Un tour que ce montage n'a pas lancé,
   * l'en-tête le lit dans la ligne de la conversation (`ConversationAvatar`), et dans la jonction
   * quand elle le porte (`joinCarries`).
   */
  const turn = conversationTurn({
    // Escouade (#2117) : liaison coupée, personne ne sait encore si le collègue IA travaille.
    turnsInFlight: cutShown === "asking" ? 0 : turnsInFlight,
    carryingOn,
    joinCarries,
    messages: agent.messages,
  });
  /*
   * Le tour vient de s'arrêter : une validation l'a peut-être arrêté. La boîte est relue tout de
   * suite, et la tête attend cette relecture pour dire « a fini » ou « attend votre validation »
   * (`useColleagueState`).
   */
  const turnWasWorking = useRef(turn.working);
  useEffect(() => {
    if (turnWasWorking.current && !turn.working)
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    turnWasWorking.current = turn.working;
  }, [turn.working]);

  /**
   * Tell the roster what was just said. Failures here must not block the conversation.
   */
  const recordActivity = useMutation(recordChannelActivityMutationOptions());
  const selfReportedBotActivity = useRef<ChannelActivitySignature | null>(null);

  const report = (text: string, agentId: string | null, queued = false) => {
    // #1101 : un dernier fragment peut rafraîchir la mutation après reconnexion.
    // Les mots du tour restent ceux de la session qui a ouvert cette vue.
    if (session !== outboxSession()) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const at = new Date().toISOString();
    if (agentId !== null) {
      selfReportedBotActivity.current = { agentId, at, text: trimmed };
    }
    recordActivity.mutate({
      agentId,
      at,
      channelId: channel.id,
      text: trimmed,
      ...(queued ? { queued } : {}),
    });
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  /**
   * Read a run whose stream broke here back from the stored thread, and say whether it was there.
   *
   * The server's run goes on after the browser's copy of it fails, so the store can be a moment
   * behind: read again, a little later each time, until it holds every Bot message this turn drew
   * and none of them shorter than drawn here. A read that never gets there still merges what it has.
   */
  const readBackFromThread = async (
    target: typeof agent,
    before: ReadonlySet<string>,
  ): Promise<boolean> => {
    for (const delayMs of READ_BACK_DELAYS_MS) {
      await afterMs(delayMs);
      if (session !== outboxSession()) return false;
      const stored = await readThreadMessages(channel.threadId, runtimeAgentId);
      if (session !== outboxSession()) return false;
      if (stored.availability !== "ready") continue;
      const merged = mergeStoredMessages(target.messages, stored.messages, {
        readBack: true,
      });
      if (merged !== target.messages) target.setMessages(merged);
      const drawn = merged.filter(
        (message) => message.role === "assistant" && !before.has(message.id),
      );
      if (drawn.every((message) => holdsWhole(stored.messages, message)))
        return true;
    }
    return false;
  };

  /** The reply a read-back put right, for the roster, as a run's end would have told it. */
  const reportReadBack = (target: typeof agent) => {
    const reply = runReply(
      target.messages,
      assistantMessagesBeforeRun.current,
      authoredComponents(),
    );
    if (!reply || reply.id === reportedReply.current) return;
    reportedReply.current = reply.id;
    reportRef.current(reply.text, runtimeAgentId);
  };

  /**
   * Escouade (#2118) : la veille sur la liaison du tour en cours (`watch-line.ts`), ou la dernière.
   */
  const lineWatch = useRef<LineWatch | null>(null);
  const stoppedAt = useRef(0);
  /** L'arrêt demandé sur une liaison morte, jusqu'à ce que le serveur ait répondu ou non. */
  const stopSettling = useRef<Promise<void> | null>(null);
  /** Un nouveau tour part : ce que l'arrêt du précédent rapporte encore n'est plus à l'écran. */
  const stopTurn = useRef(0);

  const showStored = (target: typeof agent, stored: Message[]) => {
    const merged = mergeStoredMessages(
      withCurrentA2uiVersions(target.messages),
      withCurrentA2uiVersions(stored),
      { readBack: true },
    );
    if (merged !== target.messages) target.setMessages(merged);
  };

  /** « Arrêter » a été cliqué, et rien n'est arrivé depuis par cette liaison. */
  const deafSinceStop = (heardAt: number) =>
    stoppedAt.current > 0 &&
    heardAt < stoppedAt.current &&
    Date.now() - stoppedAt.current >= STOP_GRACE_MS;

  /**
   * Escouade (#2118) : la personne a la main, le tour n'est plus suivi ici. Le serveur, lui, n'a
   * peut-être pas reçu l'arrêt, ou l'a reçu avant d'avoir lancé le tour, qu'il lancera quand même :
   * l'arrêt est redemandé tant que l'un ou l'autre est possible, et l'écran le dit. Puis ce que le
   * collègue IA a écrit est relu, tour entier compris si l'arrêt est venu trop tard.
   */
  const settleStop = (target: typeof agent, runId: string | null) => {
    const request = target.messages[lastRequestIndex(target.messages)];
    if (request === undefined) return;
    const turn = ++stopTurn.current;
    const signedOut = () => session !== outboxSession();
    const over = () =>
      turn !== stopTurn.current || !onScreen.current || signedOut();
    const line = lineWatch.current?.line();
    // Le serveur n'avait rien répondu à la demande : il prépare peut-être encore le tour.
    const mayStart = () =>
      runId !== null &&
      line?.answered === false &&
      Date.now() - line.openedAt < NEVER_ARRIVED_MS;
    const settled = Promise.withResolvers<void>();
    stopSettling.current = settled.promise;
    const unreached = stopNotConfirmed();
    const unheard = stopNotYetHeard();
    const unsay = (...reasons: string[]) => {
      if (!over())
        setRunError((shown) =>
          shown && reasons.includes(shown.reason) ? null : shown,
        );
    };
    void (async () => {
      let stopped = false;
      let absent = false;
      let lateStarts = 0;
      let reads = 0;
      for (let asked = 1; !signedOut(); asked++) {
        if (!stopped) {
          const answer = isOnline()
            ? await stopOnServer(runtimeAgentId, channel.threadId, runId)
            : null;
          if (answer === null) {
            if (!over()) setRunError({ reason: unreached, retryable: false });
            settled.resolve();
            // Sans nom de run, un arrêt redemandé atteindrait peut-être le tour suivant.
            if (runId === null) return;
            await beforeAskingAgain(asked);
            if (asked > QUICK_STOPS) await afterMs(SLOWER_STOPS_MS);
            continue;
          }
          stopped = answer;
          unsay(unreached);
        }
        // Personne ne lit plus : seul reste à arrêter un tour qui peut encore commencer.
        if (over()) {
          if (stopped || !mayStart()) return;
          await afterMs(STOP_AGAIN_MS);
          continue;
        }
        let startedLate = false;
        const ended = await askWhatServerHas({
          agent: target,
          requestId: request.id,
          runId,
          again: runId !== null,
          onRefused: () => undefined,
          place: refusalPlace.current,
          abandoned: () => over() || startedLate,
          onFollowing: (messages) => {
            if (over()) return;
            showStored(target, messages);
            // Il a commencé après l'arrêt, ou finit de s'arrêter : l'arrêt est redemandé.
            if (!stopped && lateStarts < LATE_STARTS) startedLate = true;
          },
        });
        if (over()) continue;
        if (ended?.received) {
          showStored(target, ended.messages);
          unsay(unheard);
          return;
        }
        if (startedLate) {
          lateStarts++;
          continue;
        }
        if (!stopped && mayStart()) {
          if (ended) setRunError({ reason: unheard, retryable: false });
          absent = false;
          await afterMs(STOP_AGAIN_MS);
          continue;
        }
        if (ended && absent) {
          setRunError({
            reason: line?.answered === false ? stoppedNotReceived() : notKept(),
            retryable: true,
          });
          return;
        }
        absent = ended !== null;
        if (++reads >= STOP_READS) return;
        await afterMs(ABSENT_AGAIN_MS);
      }
    })().finally(settled.resolve);
  };

  /**
   * Escouade (#2118) : suit, sans la liaison qui le portait, un tour que cet écran n'a pas envoyé
   * lui-même : rejoint à l'ouverture, ou repris après la main rendue. Compté comme un tour d'ici,
   * pour que la conversation reste « En cours », que la suite attende et que « Arrêter » l'atteigne.
   */
  const followWithoutLine = async (
    target: typeof agent,
    watch: LineWatch,
    /** `stopEpoch` avant l'ouverture de cette liaison. */
    epoch: number,
  ) => {
    const runId = watch.runId();
    const request = target.messages[lastRequestIndex(target.messages)];
    if (request === undefined) return;
    if (stopEpoch.current !== epoch) return settleStop(target, runId);
    const left = () => !onScreen.current || session !== outboxSession();
    turnsRef.current += 1;
    setTurnsInFlight(turnsRef.current);
    setRunsInFlight((count) => count + 1);
    try {
      const refused = refusals();
      for (let asked = 0; ; asked++) {
        if (asked > 0) await beforeAskingAgain(asked);
        if (left() || refused.tooMany()) return;
        if (stopEpoch.current !== epoch) return settleStop(target, runId);
        if (!isOnline()) continue;
        const ended = await askWhatServerHas({
          agent: target,
          requestId: request.id,
          runId: null,
          again: false,
          onRefused: refused.add,
          place: refusalPlace.current,
          abandoned: (heardAt) => left() || deafSinceStop(heardAt),
          onFollowing: (messages) => {
            if (!left()) showStored(target, messages);
          },
        });
        if (left()) return;
        if (!ended) {
          if (stopEpoch.current !== epoch) return settleStop(target, runId);
          continue;
        }
        showStored(target, ended.messages);
        if (ended.failure !== null)
          setRunError({ reason: ended.failure, retryable: true });
        return;
      }
    } finally {
      turnsRef.current -= 1;
      setTurnsInFlight(turnsRef.current);
      setRunsInFlight((count) => count - 1);
    }
  };

  // La jonction, plus haut, est un effet : elle le lit quand elle s'en sert.
  const followWithoutLineRef = useRef(followWithoutLine);
  followWithoutLineRef.current = followWithoutLine;

  /**
   * Escouade (#2117) : la liaison a été coupée pendant ce tour. Le serveur a pu recevoir la demande, et
   * finir la réponse : il est interrogé jusqu'à ce qu'il le dise (`cut-turn.ts`). Tant qu'il ne l'a pas
   * dit, le tour n'est pas fini : la demande reste dans la conversation, hors du champ, et ce que la
   * personne écrit attend son tour. `turnFailure` n'est posé que si la demande n'y est pas, ou si
   * plus personne n'attend la réponse : le champ ou la file reprennent alors leurs mots.
   */
  const findOutAfterCut = async (
    target: typeof agent,
    started: boolean,
    again: boolean,
    queued: boolean,
    /** Escouade (#2118) : le serveur vient de dire qu'il a la demande. Rien n'est alors en doute. */
    known: boolean,
  ) => {
    const request = target.messages[lastRequestIndex(target.messages)];
    if (request === undefined) return;
    const epoch = stopEpoch.current;
    const left = () => !onScreen.current || session !== outboxSession();
    const failed = (reason: string) => {
      turnFailure.current = reason;
      setRunError({ reason, retryable: true });
    };
    const show = (stored: Message[]) => showStored(target, stored);
    let doubted = false;
    const doubt = () => {
      doubted = true;
      setCutShown("asking");
      // Quitter la page perdrait peut-être la demande : la garde du champ le demande d'abord.
      setPreparingMessage(true);
    };
    if (!known) doubt();
    try {
      let absent = false;
      const refused = refusals();
      for (let asked = 0; ; asked++) {
        if (absent) await afterMs(ABSENT_AGAIN_MS);
        else if (asked > 0) await beforeAskingAgain(asked);
        if (left()) {
          // Escouade (#2118) : reçue, elle ne repart pas. La conversation rouverte la relit.
          if (!known) turnFailure.current = NOT_SENT;
          return;
        }
        // Escouade (#2118) : arrêté entre deux questions. La personne a la main.
        if (stopEpoch.current !== epoch) {
          settleStop(target, lineWatch.current?.runId() ?? turnRun.current);
          return;
        }
        if (!isOnline()) {
          absent = false;
          continue;
        }
        let following = false;
        let silent = false;
        const turn = await askWhatServerHas({
          agent: target,
          requestId: request.id,
          runId: turnRun.current,
          again,
          onRefused: refused.add,
          place: refusalPlace.current,
          abandoned: (heardAt) => left() || deafSinceStop(heardAt),
          onSilent: () => {
            silent = true;
          },
          onFollowing: (messages) => {
            following = true;
            if (doubted) setCutShown("following");
            setPreparingMessage(false);
            if (!left()) show(messages);
          },
        });
        // Le serveur a la demande, et l'écran est parti : la conversation rouverte la reprend.
        if (left() && following) return;
        // Escouade (#2118) : arrêté, et cette reprise ne dit plus rien non plus.
        if (!turn && !left() && stopEpoch.current !== epoch) {
          settleStop(target, lineWatch.current?.runId() ?? turnRun.current);
          return;
        }
        let stored = turn
          ? await readThreadMessages(channel.threadId, runtimeAgentId, {
              deadlineMs: 10_000,
              onRefused: refused.add,
            })
          : null;
        // Le fil ne se lit pas, mais la reprise a rendu le tour entier : elle suffit.
        if (turn?.received && refused.tooMany())
          stored = {
            messages: turn.messages,
            unreadable: 0,
            availability: "ready",
          };
        if (!turn || stored?.availability !== "ready") {
          if (refused.tooMany()) {
            /*
             * Le serveur répond, et ne sait pas dire ce qu'il a. Les mots ne reviennent pas dans le
             * champ, d'où Entrée les enverrait une seconde fois : la demande reste à l'écran, et part
             * sous le même identifiant avec le message suivant, donc jamais en double. Celle prise
             * dans la file du serveur y retourne : il l'efface s'il l'a dans le fil, sous cet
             * identifiant, et la remet sinon en attente, sans lui (`notOnServer`).
             */
            if (queued) return failed(notChecked(false));
            setRunError({ reason: notChecked(!again), retryable: true });
            return;
          }
          absent = false;
          // Escouade (#2118) : une reprise qui s'est tue est redemandée, sans rien dire.
          if (!silent) doubt();
          continue;
        }
        refused.clear();
        const at = stored.messages.findIndex(({ id }) => id === request.id);
        if (!turn.received && (again || at === -1)) {
          if (!absent) {
            absent = true;
            continue;
          }
          if (wordsComeBack.current) notOnServer.current = request.id;
          if (!again) return failed(started ? notKept() : notReceived());
          // La relance avait retiré l'ancienne réponse de l'écran : le fil, lui, l'a toujours.
          const kept = untilLastRequest(target.messages);
          if (kept !== null && kept !== target.messages)
            target.setMessages([...kept] as typeof target.messages);
          show(stored.messages);
          return failed(started ? retryNotKept() : retryNotReceived());
        }
        show(stored.messages);
        reportReadBack(target);
        // Arrêté par la personne pendant la suite : ce n'est pas un échec.
        if (stopEpoch.current !== epoch) return;
        const last = target.messages.at(-1);
        const whole =
          at !== stored.messages.length - 1 &&
          stored.messages.some(({ id }) => id === last?.id) &&
          (turn.waiting ||
            askedSinceLastMessage(target.messages) ||
            unansweredToolCalls(target.messages).size === 0);
        if (turn.failure !== null || !whole)
          setRunError({
            reason: turn.failure ?? STREAM_BROKE,
            retryable: true,
          });
        return;
      }
    } finally {
      setCutShown(null);
      setPreparingMessage(false);
    }
  };

  /**
   * Everything `say` does once it has something worth sending, split out so the counter it is
   * wrapped in covers every way out of here, a throw included.
   */
  const deliver = async (
    trimmed: string,
    attachments: Attachment[],
    sent?: Message,
    /**
     * Escouade (#527) : « Réessayer ». Aucun message n'est ajouté : le fil est coupé après la
     * dernière demande de la personne et le run repart de là (`lib/copilot/retry-request.ts`).
     * Tout le reste du chemin est le même que pour un message envoyé.
     */
    again = false,
    /**
     * Escouade (#505) : pris dans la file du serveur. Sa mise en attente a fait de ce sujet le sujet
     * en cours, quand la personne l'a écrit ; son envoi, plus tard, ne le refait pas (`report`).
     */
    queued = false,
    checkAnswer?: () => void,
  ) => {
    // Wait briefly for the runtime agent instance before adding the message.
    if (!isReadyRef.current) {
      await Promise.race([
        readyGatePromise,
        afterMs(SEND_WITHOUT_RUNTIME_AFTER_MS),
      ]);
    }

    /*
     * EVERY TURN WAITS FOR THE JOIN, not just the first of a new channel: a message added while the
     * connect is in flight is erased by it either way. Unbounded only in appearance — the join
     * effect bounds itself and opens this gate from a `finally`. If that effect never ran there is
     * no runtime agent, and no connect in flight to wait on.
     */
    if (isReadyRef.current) {
      await joinGatePromise;
    }
    // Escouade (#2118) : le serveur refuserait un tour lancé avant la fin de celui qu'on vient d'arrêter.
    if (stopSettling.current !== null) {
      await Promise.race([stopSettling.current, afterMs(STOP_SETTLE_MS)]);
      stopSettling.current = null;
    }
    stopTurn.current++;

    // Every wait is behind us, so this is the agent the screen is actually rendering. Read once and
    // used throughout, so the message, the repair and the run cannot land on two different agents.
    // Give initial voice history time to restore, while keeping ordinary chat usable on failure.
    setVoiceContextNotice(null);
    let voiceHistoryTimer: ReturnType<typeof setTimeout> | undefined;
    const priorCalls = await Promise.race([
      loadVoiceArchive(channel.id),
      new Promise<never>((_resolve, reject) => {
        voiceHistoryTimer = setTimeout(
          () => reject(new Error("Voice history timed out")),
          2000,
        );
      }),
    ])
      .catch(() => {
        setVoiceContextNotice(
          t(
            "Impossible de reprendre ce qui a été dit pendant l'appel. Vous devrez peut-être le répéter.",
            "Couldn’t bring in what was said on the call. You may need to repeat it.",
          ),
        );
        return cachedVoiceArchive(channel.id);
      })
      .finally(() => clearTimeout(voiceHistoryTimer));
    const target = agentRef.current;
    /*
     * Escouade (#527) : la relance repart de la dernière demande. Ce qui la suit (une réponse à moitié
     * écrite, les étapes d'un tour qui a échoué ensuite) est retiré ici, avant la réparation des
     * appels restés sans réponse plus bas, qui ne doit pas répondre à des appels qu'on retire. Rien à
     * relancer : rien ne part.
     */
    if (again) {
      const request = target.messages[lastRequestIndex(target.messages)];
      if (request === undefined) return "";
      /*
       * Escouade (#527, seconde revue de la PR 546) : LE FIL ENREGISTRÉ EST RELU JUSTE AVANT LA COUPE.
       * La coupe se fait aussi en base (`regenerateCut`), et le serveur a pu agir sans que cet écran
       * le voie : réseau coupé pendant le tour, flux cassé dont la relecture a échoué, étapes entrées
       * entre le clic et ici (la jonction, l'archive vocale). Une action après la demande, et la
       * relance l'effacerait, puis la referait. Une lecture impossible ne prouve rien : dans le doute,
       * rien ne part. Dans les deux cas, la raison reste seule, sans bouton, et ce que le fil
       * enregistré montre est mis à l'écran, par la même fusion qu'à l'ouverture.
       */
      const stored = await readThreadMessages(
        channel.threadId,
        runtimeAgentId,
      ).catch(() => null);
      if (stored?.availability !== "ready") {
        setRunError({ reason: RETRY_UNCHECKED, retryable: false });
        return "";
      }
      if (actedAfterRequest(stored.messages, request.id)) {
        const shown = mergeStoredMessages(
          withCurrentA2uiVersions(target.messages),
          stored.messages,
        );
        if (shown !== target.messages) target.setMessages(shown);
        setRunError({ reason: RETRY_WOULD_REDO, retryable: false });
        return "";
      }
      const kept = untilLastRequest(target.messages);
      if (kept === null) return "";
      if (kept !== target.messages)
        target.setMessages([...kept] as typeof target.messages);
    }
    /*
     * A call this screen holds no answer for is answered from the stored thread first, so the repair
     * further down only ever explains a call nothing answered. Before this message is added, so each
     * answer goes in beside its call rather than after the person's words. See `withStoredAnswers`.
     *
     * Escouade (#423) : et, en même temps, ce que ce collègue IA sait ne faire que lire. La réparation
     * dit d'un appel d'application resté sans réponse qu'il a peut-être eu lieu, sauf d'une lecture
     * (`answerForUnanswered`) : après un Stop, une écriture partie a pu aboutir chez le fournisseur.
     */
    let reads = NO_KNOWN_READS;
    if (unansweredToolCalls(target.messages).size > 0) {
      const [stored, known] = await Promise.all([
        readThreadMessages(channel.threadId, runtimeAgentId).catch(() => null),
        appReadsFor(queries, runtimeAgentId),
      ]);
      reads = known;
      if (stored?.availability === "ready") {
        const answered = withStoredAnswers(target.messages, stored.messages);
        if (answered !== target.messages) target.setMessages(answered);
      }
    }
    /*
     * Escouade (#2117) : les mots d'une demande restée à l'écran ont été rendus, et repartent sous un
     * autre identifiant : gardée, elle entrerait dans le fil une seconde fois. Le fil enregistré
     * tranche. Il l'a : elle reste, avec sa réponse entière. Il ne l'a pas : elle quitte l'écran avec
     * son début de réponse, sauf si le collègue IA a agi, pour qu'il en garde la trace. Il ne se lit
     * pas : elle part seulement si rien ne la suit. Reçue quand même, elle reste dans le fil enregistré.
     */
    const { current: unsent } = notOnServer;
    const unsentAt = lastRequestIndex(target.messages);
    if (!again && unsent !== null && target.messages[unsentAt]?.id === unsent) {
      const stored = await readThreadMessages(channel.threadId, runtimeAgentId);
      if (stored.messages.some(({ id }) => id === unsent))
        target.setMessages(
          mergeStoredMessages(
            withCurrentA2uiVersions(target.messages),
            stored.messages,
            { readBack: true },
          ),
        );
      else if (
        unsentAt === target.messages.length - 1 ||
        (stored.availability === "ready" &&
          !actedSinceLastRequest(target.messages))
      )
        target.setMessages(target.messages.slice(0, unsentAt));
    }
    // #1098 : après la prise du premier message, la jonction et les lectures ci-dessus
    // peuvent encore attendre pendant la déconnexion. Ne plus verser ses mots au fil.
    if (session !== outboxSession()) return "";
    // La lecture a pu être refusée pendant la jonction ou la reprise du contexte.
    checkAnswer?.();
    const existingMessageIds = new Set(
      target.messages.map((message) => message.id),
    );

    setRunError(null);
    setStoppedByPerson(false);
    turnFailure.current = null;
    /*
     * #1626 : la relance part, avec la demande restée dans le fil. Pas avant : refusée plus haut,
     * elle laisse les mots dans le champ, seul moyen alors de la renvoyer. Et seulement si c'est la
     * demande dont l'échec a remis les mots : la même, et qui porte encore ces mots et ces pièces.
     */
    if (again) {
      const request = target.messages[lastRequestIndex(target.messages)];
      if (request !== undefined && request.id === failedRequest.current)
        clearRetriedDraft.current?.((draft) =>
          carriesDraft(request.content, draft),
        );
    }
    reportedReply.current = null;
    assistantMessagesBeforeRun.current = new Set(
      target.messages
        .filter((message) => message.role === "assistant")
        .map((message) => message.id),
    );
    awaitingReply.current = true;

    /*
     * NO SKILL ROW. A `/` skill stays at the start of the person's words as `/<command>`, and the
     * server gives the Bot that skill's stored instructions in the instructions it writes for the run
     * (server/src/plugins/picked-skill.ts). A system row added here never reached a Bot as an
     * instruction: a built-in Bot's runtime drops it, and every harness reads one the browser wrote
     * as conversation data.
     */

    const voiceHistory = voiceArchiveContext(priorCalls);
    // Older development calls used a system row, which built-in agents discard.
    const previousVoiceContextId = `voice-history:${channel.id}`;
    if (
      target.messages.some((message) => message.id === previousVoiceContextId)
    )
      target.setMessages(
        target.messages.filter(
          (message) => message.id !== previousVoiceContextId,
        ),
      );

    // A retry sends no new words: the request is already in the thread, and already on the roster.
    let added: string | undefined;
    if (!again) {
      const request = sent ?? {
        content: toMessageContent(trimmed, attachments),
        id: newId(),
        role: "user" as const,
      };
      added = request.id;
      target.addMessage(request);
      report(trimmed || describeAttachments(attachments), null, queued);
    }

    notOnServer.current = null;

    // Providers reject later turns if prior tool calls have no result; repair before sending.
    const repaired = repairUnansweredToolCalls(
      target.messages,
      undefined,
      reads,
    );
    if (repaired !== target.messages) {
      target.setMessages(repaired as typeof target.messages);
    }

    // A wait the server already answered must not hold this message back. See the module.
    releaseServerOwnedInterrupts(target);
    /*
     * Whether the run got past the agent's own checks and left the browser. One refused there (an
     * interrupt something else still waits on) never reaches a subscriber's `onRunFailed`, and
     * `copilotkit.runAgent` resolves as if it had answered, so without this the message was counted
     * as sent: the box emptied, and the words were gone on the next reload.
     */
    let started = false;
    /*
     * Escouade (#555) : un run qui échoue quand la personne a quitté la conversation. L'abonnement de
     * l'écran, qui dit l'échec (`fail`), est parti avec elle ; un tour lancé après son départ (la file
     * hors ligne, `composer/offline-outbox.ts`) ne saurait donc pas qu'il a échoué, et ses messages
     * seraient perdus. Il le sait par ici.
     */
    let failedAway = false;
    const watching = target.subscribe({
      onRunInitialized: () => {
        started = true;
      },
      onRunFailed: () => {
        if (!onScreen.current) failedAway = true;
      },
      onRunErrorEvent: () => {
        if (!onScreen.current) failedAway = true;
      },
    });
    streamBroke.current = false;
    cut.current = null;
    turnRun.current = null;
    redoRefused.current = false;
    const epoch = stopEpoch.current;
    const watch = watchLine({ agent: target, place: refusalPlace.current });
    lineWatch.current = watch;
    setRunsInFlight((count) => count + 1);
    try {
      /*
       * A RUN WHOSE STREAM BROKE HERE IS READ BACK FROM THE THREAD, AND CARRIED ON ONCE. The run
       * went fine on the server and the thread holds it whole; only what reached this browser was
       * out of shape (`broken-stream.ts`). Its reply drew with pieces missing, and the browser steps
       * it asked for were never taken, so the turn stopped on "Not completed" with nothing said.
       * The stored copy puts the reply right, and steps never taken are answered as not run and the
       * Bot asked again, as a person typing "carry on" did. Never more than once: a second break
       * says so under the turn rather than looping.
       */
      for (let carriedOn = false; ; carriedOn = true) {
        await withVoiceContext(copilotkit, target.agentId, voiceHistory, () =>
          whileObserved(target, () => copilotkit.runAgent({ agent: target })),
        );
        const lost = cut.current as { started: boolean } | null;
        if (lost !== null) {
          cut.current = null;
          // Escouade (#2118) : arrêté par la personne, sur une liaison qui ne porte plus rien.
          if (stopEpoch.current !== epoch) {
            settleStop(target, watch.runId());
            break;
          }
          await findOutAfterCut(
            target,
            lost.started,
            again,
            queued,
            watch.known(),
          );
          if (session !== outboxSession()) return "";
          break;
        }
        if (!streamBroke.current || turnFailure.current !== null) break;
        streamBroke.current = false;
        awaitingReply.current = false;
        const whole = await readBackFromThread(target, existingMessageIds);
        if (session !== outboxSession()) return "";
        if (whole) reportReadBack(target);
        const unrun = unansweredToolCalls(target.messages).size > 0;
        if (whole && !unrun) break;
        if (whole && !carriedOn) {
          const answered = repairUnansweredToolCalls(target.messages);
          if (answered !== target.messages)
            target.setMessages(answered as typeof target.messages);
          continue;
        }
        setRunError({ reason: STREAM_BROKE, retryable: true });
        break;
      }
    } finally {
      watching.unsubscribe();
      watch.stop();
      setRunsInFlight((count) => count - 1);
    }
    /*
     * Escouade (#599) : la relance refusée par le serveur. Le collègue IA a agi après la demande, dans
     * un run qui a fini entre la relecture plus haut et l'arrivée de la relance. Le serveur n'a rien
     * coupé : ce que montre le fil enregistré revient à l'écran, par la même fusion qu'à l'ouverture,
     * et la raison le dit. Un fil illisible garde la phrase du serveur, qui ne parle pas de l'écran.
     */
    if (redoRefused.current && session === outboxSession()) {
      const stored = await readThreadMessages(
        channel.threadId,
        runtimeAgentId,
      ).catch(() => null);
      if (stored?.availability === "ready") {
        const shown = mergeStoredMessages(
          withCurrentA2uiVersions(target.messages),
          stored.messages,
        );
        if (shown !== target.messages) target.setMessages(shown);
        setRunError({ reason: RETRY_WOULD_REDO, retryable: false });
      }
    }
    if (failedAway && turnFailure.current === null) {
      // Personne ne le lit : l'envoi échoue, et ce qui l'attendait le remet en attente.
      throw new Error(NOT_SENT);
    }
    if (!started && turnFailure.current === null && awaitingReply.current) {
      awaitingReply.current = false;
      // It never left this browser, so it is not part of the conversation: the words go back in the box.
      target.setMessages(
        target.messages.filter((message) => existingMessageIds.has(message.id)),
      );
      turnFailure.current = NOT_SENT;
      // A retry's request is still in the thread, and can be tried again; a new message is back in the box.
      setRunError({ reason: NOT_SENT, retryable: again });
    }

    /*
     * A TURN THAT DID NOT HAPPEN FAILS THE SEND, which is the only way anything upstream can tell.
     * See `turnFailure` for why the resolved promise above says nothing about that.
     *
     * AFTER the `finally`, not inside the `try`: the run is over either way, so the counter that
     * draws the Stop button must come down before this throws. Throwing from inside would leave
     * `runsInFlight` high for a run that has already ended.
     *
     * WHAT THE THROW REACHES, so it is clear this is a message and not a crash. The composer's
     * `catch` puts the words and the chips back; `conversation-view.tsx` puts a drained queue back
     * as retryable entries carrying their files. Nothing here reports the failure — `runError` was
     * already set from the same `fail` that set this, and the transcript already draws it — so this
     * adds a retry, not a second sentence.
     *
     * THE MESSAGE STAYS ON SCREEN. `deliver` added it above and nothing takes it away: it is what
     * the failed turn WAS, it is what the notice under it is about, and removing it would delete a
     * partial answer that a mid-stream failure had already produced. The restored draft beside it
     * is the retry, the same way a failed composer send has always put its words back while the
     * transcript kept the turn.
     */
    if (turnFailure.current !== null) {
      // #1626 : la demande est dans le fil, et c'est elle que « Réessayer » relancera.
      if (added !== undefined) failedRequest.current = added;
      // Escouade (#2117) : la file du serveur reprend ce message, quelle que soit la raison de l'échec.
      if (queued && added !== undefined) notOnServer.current = added;
      throw new Error(turnFailure.current);
    }
    // Une file dont la vue a disparu doit apprendre l'échec ci-dessus.
    // Ne jamais rendre le contenu du tour à une autre session.
    if (session !== outboxSession()) return "";
    return target.messages
      .filter(
        (message) =>
          message.role === "assistant" && !existingMessageIds.has(message.id),
      )
      .map(messageText)
      .filter(Boolean)
      .join("\n\n");
  };

  /**
   * Send a user turn through the channel, including activity reporting and history repair.
   *
   * Every user turn in this channel goes through here — what the composer sends, the seed from the
   * compose screen, and a button inside a rendered component. That is what makes the counter worth
   * keeping here rather than in the view: the view sees only the turns it started itself, and a
   * queue that drains on the wrong one of those posts a correction into the middle of an answer.
   */
  const say = async (
    text: string,
    attachments: Attachment[] = [],
    /** The message to send for `text`, when it is more than the words: an answer to a question. */
    sent?: Message,
    /** Escouade (#505) : pris dans la file du serveur (`deliver`). */
    queued = false,
    checkAnswer?: () => void,
  ) => {
    const trimmed = text.trim();
    // A pasted screenshot with no caption is still a message to send: `canSendDraft` already
    // unlocks the button for exactly this case, so refusing it here would leave the button
    // enabled and inert.
    if (!trimmed && attachments.length === 0) return "";
    return takeTurn(() =>
      deliver(trimmed, attachments, sent, false, queued, checkAnswer),
    );
  };

  /**
   * The turn boundary every user turn goes through: `say`, and « Réessayer » (#527). Refuses while a
   * turn is going, counts the turn from the moment it is entered, and tells the roster when the last
   * one is over. Split out of `say` so a retry is the same turn on the same path, and never a second
   * way of sending.
   */
  const takeTurn = async (work: () => Promise<string>) => {
    if (session !== outboxSession()) return "";
    // Voice and typed requests share this turn boundary, including gaps between frontend tools.
    if (turnsRef.current > 0 || agentRef.current.isRunning) {
      throw new Error(
        t(
          "Ce collègue IA est encore en train de travailler. Attendez qu'il ait fini, ou arrêtez-le d'abord.",
          "This Bot is still working on something. Wait for it, or stop it first.",
        ),
      );
    }

    turnsRef.current += 1;
    setTurnsInFlight(turnsRef.current);
    if (turnsRef.current === 1) turnSignals.start(channel.id);
    try {
      const reply = await work();
      /*
       * The person left while this turn was running (holding control of the Bot's browser, say) and the turn went on
       * without this screen. The run-finished subscription that tells the roster what the Bot said went with it, so the
       * reply is reported here.
       */
      if (!onScreen.current) {
        // A turn that said nothing and drew its answer is reported by what it drew.
        const drawn = runReply(
          agentRef.current.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        reportRef.current(reply || (drawn?.text ?? ""), runtimeAgentId);
      }
      return reply;
    } finally {
      turnsRef.current -= 1;
      setTurnsInFlight(turnsRef.current);
      // Sent from here rather than from an effect on `turnsInFlight`: this runs after unmount, that
      // does not, and the last turn out is what takes the roster's working indicator down.
      if (turnsRef.current === 0) turnSignals.end();
      // And the conversation open now, if the person came back, reads what this turn stored.
      if (!onScreen.current && session === outboxSession())
        turnFinishedAway(channel.id);
    }
  };

  useEffect(() => {
    /*
     * `laterRun` is a RUN_ERROR from a run of a turn still going here after its first run has
     * finished. A turn that touches the browser is several runs, and `awaitingReply` comes down when
     * the first one ends on its browser step, so a Bot that failed in the run after it (out of time
     * nine steps into a form) ended the turn with its steps on screen and nothing said. Only a
     * RUN_ERROR counts there: the Bot said it failed, where a Stop ends a run as finished, cancelled.
     */
    const fail = (message: string, laterRun = false, retryable = true) => {
      if (!awaitingReply.current && !(laterRun && turnsRef.current > 0)) return;
      awaitingReply.current = false;
      // Both halves of one fact: the sentence the transcript shows, and the reason `deliver` throws
      // so the draft behind the turn is restored rather than counted as sent. See `turnFailure`.
      turnFailure.current = message;
      // The run started, so the request it carried is in the thread for « Réessayer » (#527).
      setRunError({ reason: message, retryable });
    };
    let runStarted = false;
    const subscription = agent.subscribe?.({
      onRunInitialized: ({ input }) => {
        runStarted = false;
        turnRun.current ??= input.runId;
      },
      onRunStartedEvent: () => {
        runStarted = true;
      },
      // Both surfaces fall back to the same sentence, from the same place, so a person who uses
      // both is not told two different things about the same silence.
      onRunErrorEvent: ({ event }) => {
        // Escouade (#599) : une relance que le serveur refuse ne se propose pas de nouveau, elle
        // referait ce que le collègue IA a fait. `deliver` remet ses étapes à l'écran.
        const redo = refusedAsRedo(event);
        if (redo) redoRefused.current = true;
        fail(
          runErrorReason(event, refusalPlace.current),
          true,
          !redo && retryMayHelp(event),
        );
      },
      onRunFailed: ({ error }) => {
        /*
         * Not the Bot failing: the run's stream reached this browser out of shape, in any run of a
         * turn going here. The turn reads it back from the thread once its runs are over (`deliver`).
         * Passed to `fail` it was the AG-UI rule's own words under the turn, and in a run after the
         * turn's first, nothing at all.
         */
        if (
          isBrokenStream(error) &&
          (awaitingReply.current || turnsRef.current > 0)
        ) {
          streamBroke.current = true;
          return;
        }
        // Escouade (#2117) : liaison coupée. Le serveur a pu recevoir la demande : `deliver` le lui demande.
        if (
          isLostOnTheWay(error) &&
          (awaitingReply.current || turnsRef.current > 0)
        ) {
          console.warn("The turn was cut off on its way.", error.message);
          awaitingReply.current = false;
          cut.current = { started: runStarted };
          return;
        }
        fail(stoppedReason(error, refusalPlace.current));
      },
      onRunFinishedEvent: ({ event }) => {
        /*
         * A run the server stopped to ask the person (an app's call OpenBot asks about) draws its
         * card now, not on the inbox's next poll, as a computer step's does.
         */
        if (
          (event as { outcome?: { type?: unknown } } | undefined)?.outcome
            ?.type === "interrupt" ||
          // And a run that ended on a question to the person, the same way.
          askedSinceLastMessage(agent.messages)
        )
          void queryClient.invalidateQueries({ queryKey: ["approvals"] });
        const wasOurs = awaitingReply.current;
        awaitingReply.current = false;
        /*
         * EVERY RUN OF A TURN STILL GOING HERE, not only its first. A turn that touches the browser
         * is several runs: the first ends on the call the browser answers (a click, a card waiting on
         * the person) and has said nothing yet, and the answer comes in a later run of the same turn.
         * Told only about the first, the roster kept the person's message as the last thing said, and
         * a task's list read their own words as its outcome.
         */
        if (!wasOurs && turnsRef.current === 0) return;

        // Its words, or what it drew when it said nothing: a drawn answer is a reply too.
        const reply = runReply(
          agent.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        if (!reply || reply.id === reportedReply.current) return;
        reportedReply.current = reply.id;
        reportRef.current(reply.text, runtimeAgentId);
      },
    });
    return () => subscription?.unsubscribe();
  }, [agent, runtimeAgentId]);

  /** Stable reference for effects and component callbacks. */
  /*
   * A question the Bot is waiting on in this conversation. While there is one, what the person sends
   * is their answer to it: it goes through the answer path, which closes the question rather than
   * starting a new turn that leaves it open.
   *
   * A question this conversation's own turn asked is answered by its next turn, run HERE like any
   * other: its steps stream as they happen and Stop stops it. It used to be resumed on the server
   * with nothing here attached to it, so the screen said "reading your answer" with no steps and no
   * Stop until the whole turn was over, and then drew every step at once.
   *
   * A question a routine or a goal asked still goes back to the server, which resumes that run's work
   * with its own tools. Then their words are drawn at once under the id the server stores them under,
   * and the Bot's reply arrives as any turn run away from this tab does, through the history read
   * above. So does an answer given while a turn is still going here, which a turn of its own would
   * race.
   */
  const question = useConversationQuestion(channel.id, channel.threadId);
  /*
   * Escouade (#427) : la file des messages écrits pendant un tour, gardée sur le serveur. Une
   * conversation de groupe a la sienne (`group-chat.tsx`).
   */
  const serverQueue = useServerQueue(
    channel.id,
    channel.threadId,
    !unavailable && channel.agentIds.length === 1,
  );
  /*
   * Escouade (#429) : les réactions du collègue IA sur les messages de la personne. Seulement avec un
   * collègue IA seul : il n'en pose pas en conversation de groupe.
   */
  const reactions = useMessageReactions(
    channel.id,
    channel.agentIds.length === 1,
  );
  /*
   * The question a message sent now answers. The inbox above is polled, so a person who answers the
   * moment the Bot asks can be ahead of it: their answer went as a plain message, the question stayed
   * open, and its card and badge came back after the turn it should have closed. So when the
   * transcript shows the Bot asked since the person last spoke, the inbox is read again first.
   */
  const waitingQuestion = async (followUpTo?: string) => {
    // Une suite hors ligne peut avoir été écrite après la fermeture locale :
    // l’historique ne montre alors plus la question, même si une autre arrive.
    if (
      question ||
      (!followUpTo && !askedSinceLastMessage(agentRef.current.messages))
    )
      return question;
    const inbox = await queryClient
      .fetchQuery({ ...approvalInboxOptions(), staleTime: 0 })
      .catch((error) => {
        if (followUpTo) throw error;
        return undefined;
      });
    return conversationQuestion(inbox, channel.id, channel.threadId);
  };
  // Le cache est mis à jour avant le rendu et reste disponible après une
  // navigation. Pendant une nouvelle tentative, la première erreur compte déjà.
  const closedAnswerReason = () => {
    const detail = queries.getQueryState<AgentChannel>(
      channelKeys.detail(channel.id),
    );
    const latest = detail?.data;
    if (
      detail?.status === "success" &&
      !detail.fetchFailureReason &&
      latest?.active &&
      latest.id === channel.id &&
      latest.threadId === channel.threadId &&
      latest.agentIds.length === 1 &&
      latest.agentIds[0] === runtimeAgentId
    )
      return;
    const error = detail?.error ?? detail?.fetchFailureReason;
    return error && "status" in error && error.status === 403
      ? t(
          "La question est fermée. L'accès au fil a été refusé avant l'envoi de votre réponse au collègue IA.",
          "The question is closed. Conversation access was denied before your answer could be sent to the Bot.",
        )
      : error
        ? t(
            "La question est fermée. Le fil n'a pas pu être chargé et votre réponse n'a pas été envoyée au collègue IA.",
            "The question is closed. The conversation couldn't be loaded and your answer wasn't sent to the Bot.",
          )
        : t(
            "La question est fermée. Ce fil ne pouvait plus recevoir votre réponse.",
            "The question is closed. This conversation could no longer receive your answer.",
          );
  };
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  /** The answer sent for the server to carry on, and how many of the Bot's lines were heard then. */
  const [answered, setAnswered] = useState<{
    id: string;
    heard: number;
  } | null>(null);
  const [closedAnswer, setClosedAnswer] = useState<string>();
  const [preparingMessage, setPreparingMessage] = useState(false);
  const [preparingAnswers, setPreparingAnswers] = useState(0);
  // #1125 : la fermeture locale met aussi la saisie de Message de côté,
  // avant toute bifurcation vers la file du serveur ou celle de l'onglet.
  // Seule la restitution de #1113 garde le champ de départ après fermeture.
  const [interruptedQuestion, setInterruptedQuestion] = useState<string>();
  const [lastQuestion, setLastQuestion] = useState(question?.id);
  if (question && lastQuestion !== question.id) {
    setLastQuestion(question.id);
    setInterruptedQuestion(undefined);
  }
  const keepDraft =
    lastQuestion === interruptedQuestion ||
    (preparingAnswers > 0 && answer.variables?.id === lastQuestion);
  const draftQuestion = question?.id ?? (keepDraft ? lastQuestion : undefined);
  const restoreQuestionnaire =
    useRef<(words: string, id: string) => void>(null);
  // Après un échec, garder le formulaire comme seule source tant qu'il
  // reste affiché. La tentative de lecture en cours peut encore le retirer.
  const failedQuestionnaire = useRef<{
    id: string;
    form: HTMLFormElement;
  } | null>(null);
  useEffect(() => {
    const failed = failedQuestionnaire.current;
    if (!failed) return;
    if (session !== outboxSession() || failed.id !== question?.id) {
      failedQuestionnaire.current = null;
      return;
    }
    if (writable || !question.parts) return;
    failedQuestionnaire.current = null;
    restoreQuestionnaire.current?.(
      partsAnswer(question.parts, new FormData(failed.form)),
      failed.id,
    );
  }, [question, session, writable]);
  const watchDelivery = (
    kind: "message" | "answer",
    onBlocked?: () => void,
  ) => {
    // #1113 : une nouvelle invalidation efface fetchFailureReason dès le
    // départ du GET, même avant sa réussite. Garder le premier refus pour
    // cet envoi seul, de sa mise en pause jusqu'à sa remise au collègue.
    const cache = queries.getQueryCache();
    const key = channelKeys.detail(channel.id);
    // #1126 : la création d'un sujet peut précéder sa première lecture.
    // Une fois le sujet chargé, une perte d'accès bloque cet envoi même
    // si un autre GET réussit avant la fin du chargement du contexte vocal.
    const detail = cache.find({ queryKey: key });
    const hash = detail?.queryHash ?? hashKey(key);
    let refusal =
      kind === "message" && !detail ? undefined : closedAnswerReason();
    const unsubscribe = cache.subscribe(({ query }) => {
      if (query.queryHash === hash) refusal ??= closedAnswerReason();
    });
    return {
      unsubscribe,
      refused: () => Boolean(refusal),
      check: () => {
        if (!refusal) return;
        const reason = kind === "message" ? NOT_SENT : refusal;
        setClosedAnswer(reason);
        onBlocked?.();
        throw new Error(reason);
      },
    };
  };
  const watchAnswer = (onBlocked?: () => void) =>
    watchDelivery("answer", onBlocked);
  const answerTo = async (
    text: string,
    asked = question,
    /** Escouade (#505) : une réponse prise dans la file du serveur (`deliver`). */
    queueMessageId?: string,
    form?: HTMLFormElement,
    onQuestionClosed?: (id: string) => void,
  ) => {
    if (!asked || session !== outboxSession()) return;
    const queued = queueMessageId !== undefined;
    const sent = answerMessage(asked, text);
    const idle = turnsRef.current === 0 && !agentRef.current.isRunning;
    // Counted before it goes: a line the server writes once it has the answer comes after this.
    const heard = botLinesHeard;
    const {
      refused,
      check: verifyAnswer,
      unsubscribe,
    } = watchAnswer(() => {
      if (!queued) setInterruptedQuestion(asked.id);
      if (form) restoreQuestionnaire.current?.(text, asked.id);
    });
    failedQuestionnaire.current = null;
    // #1138 : tant que /respond ou la préparation du tour peut échouer,
    // seule cette vue sait rendre la réponse à la personne. Une prise du
    // serveur, elle, est déjà conservée en file.
    let protectedAnswer = !queued;
    if (protectedAnswer) setPreparingAnswers((count) => count + 1);
    const release = () => {
      if (!protectedAnswer) return;
      protectedAnswer = false;
      setPreparingAnswers((count) => count - 1);
    };
    const checkAnswer = () => {
      verifyAnswer();
      release();
    };
    try {
      const continueHere = await answer
        .mutateAsync({
          id: asked.id,
          response: text,
          inConversation: idle,
          ...(queueMessageId && { queueMessageId }),
          beforeRespond: () => {
            if (refused()) throw new Error(NOT_SENT);
          },
        })
        .catch((error) => {
          // #1101 : ne pas rendre la réponse au champ après la déconnexion.
          if (session !== outboxSession()) return;
          // Un refus transitoire peut laisser le formulaire et les mots intacts.
          if (form?.isConnected)
            failedQuestionnaire.current = { id: asked.id, form };
          else if (form && refused())
            restoreQuestionnaire.current?.(text, asked.id);
          throw error;
        });
      if (session !== outboxSession()) return;
      if (!continueHere) {
        setAnswered({ id: sent.id, heard });
        agent.setMessages([...agent.messages, sent]);
        return;
      }
      onQuestionClosed?.(asked.id);
      // /respond a fermé la question sans enregistrer le texte. Vérifier
      // le droit de poursuivre avant de signaler le tour, puis avant l'envoi.
      verifyAnswer();
      await say(text, [], sent, queued, checkAnswer);
    } finally {
      release();
      unsubscribe();
    }
  };
  // Until the Bot says something after the answer, here or as the conversation's last line.
  const readingAnswer = stillReadingAnswer({
    messages: agent.messages,
    answerId: answered?.id ?? null,
    botSpokeSince: answered !== null && botLinesHeard > answered.heard,
  });
  /*
   * Escouade (#540) : ce que la conversation dit de son tour, à l'en-tête (`onTurn`) et à la tête de
   * la réponse en cours, par le même calcul (`useConversationColleague`). Il lit la réponse de la
   * personne à sa question : il est au travail, comme le dit la ligne sous le fil. Un tour arrêté
   * sans réponse, sur une erreur (`runError`) ou par la personne (`stoppedByPerson`), n'a rien fini.
   */
  const colleagueWorking = turn.working || readingAnswer;
  const colleagueThinking = turn.thinking && !readingAnswer;
  const colleagueStopped =
    runError !== null || stoppedByPerson || cutShown === "asking";
  useEffect(() => {
    onTurn?.({
      channelId: channel.id,
      working: colleagueWorking,
      thinking: colleagueThinking,
      // Dit seulement quand il s'est arrêté : un tour ordinaire garde la forme qu'il a toujours eue.
      ...(colleagueStopped ? { stopped: true } : {}),
    });
    return () =>
      onTurn?.({ channelId: channel.id, working: false, thinking: false });
  }, [
    onTurn,
    channel.id,
    colleagueWorking,
    colleagueThinking,
    colleagueStopped,
  ]);
  const colleagueState = useConversationColleague({
    channelId: channel.id,
    agentIds: channel.agentIds,
    threadId: channel.threadId,
    work: channel.work,
    turn: {
      channelId: channel.id,
      working: colleagueWorking,
      thinking: colleagueThinking,
      stopped: colleagueStopped,
    },
  });
  const botName = botProfile ? nomCollegue(botProfile) : channel.name;
  const botSeed = botProfile?.avatarSeed || runtimeAgentId;
  // Escouade (#540) : le même nom et la même tête que « lit votre réponse », dès le premier rendu,
  // et le même état que la tête de l'en-tête.
  const speaker = {
    id: runtimeAgentId,
    name: botName,
    ...(botProfile ? { mention: botProfile.name } : {}),
    avatarSeed: botSeed,
    state: colleagueState,
  };
  /*
   * Escouade (#509, spec 15 §6) : sous le sujet en cours avec ce collègue IA, ses sujets précédents,
   * lus en remontant. Rien pour un groupe, une tâche confiée, ou un sujet plus ancien rouvert.
   */
  const earlier = useSujetsPrecedents({
    channelId: channel.id,
    agentId: runtimeAgentId,
    enabled: isSubject(channel) && channel.agentIds[0] === runtimeAgentId,
    fallbackTitle: channel.title ?? null,
  });

  const sayRef = useRef(say);
  sayRef.current = say;
  const stopEpoch = useRef(0);

  const call = useVoiceCall({
    channelId: channel.id,
    disabled: !writable,
    context: async () =>
      [
        voiceArchiveContext(await loadVoiceArchive(channel.id)).slice(-6000),
        voiceContext(agentRef.current.messages).slice(-6000),
      ]
        .filter(Boolean)
        .join("\n\n"),
    anchorMessageId: () => agentRef.current.messages.at(-1)?.id ?? null,
    askAgent: async (request, signal) => {
      const started = stopEpoch.current;
      const answer = await askChannelAgent(request, signal, {
        busy: () => turnsRef.current > 0 || agentRef.current.isRunning,
        send: (text) => sayRef.current(text),
      });
      if (started !== stopEpoch.current)
        throw new Error("The user stopped this task before it completed.");
      return answer;
    },
  });
  const stopTask = () => {
    setStoppedByPerson(true);
    awaitingReply.current = false;
    stopEpoch.current++;
    copilotkit.stopAgent({ agent });
    /*
     * Escouade (#2118) : le serveur finit le tour qu'il arrête, et sa fin arrive par la liaison. Rien
     * n'en vient : elle est morte, et la personne reprend la main sans l'attendre.
     */
    stoppedAt.current = Date.now();
    const line = lineWatch.current?.line();
    if (line && !line.closed)
      void afterMs(STOP_GRACE_MS).then(() => {
        if (deafSinceStop(line.heardAt)) line.cut();
      });
  };

  /**
   * Component buttons speak as user turns without forcing every transcript card to re-render.
   *
   * The rejection is swallowed HERE rather than left to the void, and that is not a style choice:
   * `say` throws on a failed turn now (see `turnFailure`), and a voided promise with nothing on the
   * end of it is an unhandled rejection — in this repository's test runner, a failure attributed to
   * whichever test happened to be running when it surfaced. There is nothing to restore for this
   * caller either way: the words came from a button inside a rendered card, not from a box somebody
   * is still holding, and the failed turn is already reported by `runError` under the transcript.
   */
  const askFromComponent = useCallback((text: string) => {
    void sayRef.current(text).catch(() => undefined);
  }, []);

  /*
   * Escouade (#527) : « Réessayer ». La dernière demande de la personne repart, sur le même chemin
   * qu'un message envoyé (`takeTurn` puis `deliver`), sans être retapée ni ajoutée une seconde fois.
   *
   * Le tour est compté dès l'appel, avant toute attente : le bouton disparaît au premier clic, et un
   * second clic, ou une relance venue d'ailleurs, trouve un tour en cours et ne part pas. Le modèle
   * choisi pour la conversation est enregistré d'abord, comme avant un envoi : on réessaie souvent
   * après avoir changé de modèle. L'échec est rapporté sous le fil, par `runError`, comme celui d'un
   * message, et la promesse est avalée ici pour la raison que donne `askFromComponent`.
   *
   * Stable, pour le contexte de la conversation qui la porte jusqu'au fil (`ConversationProvider`).
   */
  const retryTurnRef = useRef<() => Promise<string>>(async () => "");
  retryTurnRef.current = () =>
    // Jamais après une action du collègue IA : elle serait coupée du fil, et refaite (#527).
    actedSinceLastRequest(agent.messages)
      ? Promise.resolve("")
      : takeTurn(async () => {
          await runModel.beforeSend();
          return deliver("", [], undefined, true);
        });
  const retryLastRequest = useCallback(() => {
    void retryTurnRef.current().catch(() => undefined);
  }, []);
  /*
   * Offert quand la dernière demande est dans le fil, que rien ne tourne, et que la conversation peut
   * encore répondre. Pas pendant une question du collègue IA : ce qu'envoie la personne y répond.
   * Après un échec, seulement s'il se relance (#527) : le bouton va sous l'échec. Sans échec, il va
   * sous la dernière réponse (#529), pour en demander une autre. Jamais quand le collègue IA a déjà
   * agi depuis la demande (`actedSinceLastRequest`) : la relance couperait ses étapes du fil et
   * pourrait refaire une action. La personne écrit alors la suite.
   */
  const retryOffered =
    (runError === null || runError.retryable === true) &&
    writable &&
    !question &&
    !closedAnswer &&
    !(agent.isRunning || turnsInFlight > 0 || carryingOn) &&
    lastRequestIndex(agent.messages) !== -1 &&
    !actedSinceLastRequest(agent.messages);

  /**
   * Send the create-channel seed once. No waiting of its own: `say` owns that for every turn, and a
   * second copy of the ordering here was the one that could disagree with it.
   */
  useEffect(() => {
    const pending = seedRef.current;
    if (!pending) return;
    seedRef.current = null;

    // Swallowed for the reason `askFromComponent` above records: `say` throws on a failed turn, and
    // the seed has no box to go back into — it was typed on a screen that has already navigated
    // away. The transcript keeps the seeded message and the notice under it says what happened.
    // A `/` skill is still at the start of its words, where the server finds it.
    void sayRef
      .current(
        typeof pending.seed.content === "string" ? pending.seed.content : "",
      )
      .catch(() => undefined);

    // Keep `seed` in state; transcriptMessages gives it up once the agent holds a user turn.
  }, []);

  return (
    // Activity renderers resolve their agent through this SDK context. It must match useAgent's
    // channel instance so an action continues this thread instead of looking for a default agent.
    <CopilotChatConfigurationProvider
      agentId={localAgentId}
      threadId={channel.threadId}
      labels={chatLabels()}
    >
      <ConversationProvider ask={askFromComponent} retry={retryLastRequest}>
        <div
          hidden={unavailable}
          inert={unavailable}
          className={
            unavailable
              ? "hidden"
              : "relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
          }
        >
          <VoiceCallWidget
            call={call}
            name={botName}
            avatarSeed={botProfile?.avatarSeed ?? runtimeAgentId}
            taskRunning={agent.isRunning || runsInFlight > 0}
          />
          {/* Le nom de ce collègue, que la carte d'une consultation donne à « Demander à » (spec 16). */}
          <NomDuConsultantContext.Provider value={botProfile?.name}>
            <ConversationView
              // Remounted per conversation, so opening one puts the caret in its composer once.
              autoFocus
              threadId={channel.threadId}
              // Escouade (#150) : ses cartes le lisent dès leur premier rendu.
              botOnScreen={runtimeAgentId}
              // Escouade (#540) : sa tête et son nom devant chacune de ses réponses.
              speaker={speaker}
              earlier={earlier}
              // The clock beside `+`: a routine for the Bot this conversation talks to, posting here.
              routine={
                writable
                  ? { agentId: runtimeAgentId, channelId: channel.id }
                  : undefined
              }
              voiceCall={
                call.available
                  ? {
                      active: call.active,
                      supported: call.supported,
                      onStart: call.open,
                    }
                  : undefined
              }
              agents={toAgentOptions(agentProfiles, channel.agentIds)}
              channelId={channel.id}
              starterSuggestions={
                !unavailable && channel.agentIds.length === 1 ? (
                  <StarterSuggestions
                    agentId={runtimeAgentId}
                    channelId={channel.id}
                    disabled={
                      !writable ||
                      historyLoading ||
                      agent.isRunning ||
                      turnsInFlight > 0 ||
                      carryingOn ||
                      Boolean(question) ||
                      call.active ||
                      runModel.saving
                    }
                    onSelect={async (text) => {
                      await runModel.beforeSend();
                      // The transcript already reports a failed turn through runError.
                      await sayRef.current(text).catch(() => undefined);
                    }}
                  />
                ) : undefined
              }
              intro={
                /* From the roster this screen already reads; nothing while it loads. */
                botProfile ? (
                  <ConversationIntro agent={botProfile} />
                ) : undefined
              }
              /*
               * THE TURN, not the run. `say` waits for the runtime agent and the join before a run starts,
               * and `agent.isRunning` alone leaves that gap unmarked — which is the one moment the
               * "Thinking" line exists for. Same value as `pending`, deliberately.
               */
              busy={
                cutShown !== "asking" &&
                (agent.isRunning || turnsInFlight > 0 || carryingOn)
              }
              // The `/` menu exposes only skills granted to this Bot.
              commands={skillCommands}
              modelPicker={
                unavailable ? null : (
                  <ModelPicker
                    catalogue={
                      botProfile?.runsOnOpenBotModel ? models.data : undefined
                    }
                    disabled={!writable}
                    onChange={runModel.choose}
                    saving={runModel.saving}
                    value={runModel.value}
                  />
                )
              }
              disabled={!writable}
              restoreQuestionnaire={restoreQuestionnaire}
              clearRetriedDraft={clearRetriedDraft}
              watchAnswer={watchAnswer}
              preparingMessage={preparingMessage}
              preparingAnswer={preparingAnswers > 0}
              messages={withVoiceChats(
                shownAnswers(transcriptMessages(agent.messages, seed)),
                voiceArchive.entries,
              )}
              questionId={draftQuestion}
              attached={
                question && writable ? (
                  <QuestionNotice
                    avatarSeed={botSeed}
                    botName={botName}
                    onAnswered={(text, form) =>
                      answerTo(text, question, undefined, form)
                    }
                    question={question}
                  />
                ) : undefined
              }
              notice={
                /*
                 * Two things can be worth saying at once — a deleted coworker and a history with holes in
                 * it — and they are independent, so neither is an `else` for the other.
                 */
                <>
                  {/* What the person allowed for this conversation, each with Turn off. */}
                  {writable ? (
                    <ConversationAllowances threadId={channel.threadId} />
                  ) : null}
                  {computerId && !unavailable ? (
                    <HandoffResumeNotice
                      botId={computerId}
                      agent={agent}
                      ready={isReady && !restoring && writable}
                      run={async () => {
                        if (session !== outboxSession()) return;
                        setRunsInFlight((count) => count + 1);
                        const watch = watchLine({
                          agent,
                          place: refusalPlace.current,
                        });
                        lineWatch.current = watch;
                        const epoch = stopEpoch.current;
                        try {
                          await whileObserved(agent, () =>
                            copilotkit.runAgent({ agent }),
                          );
                        } finally {
                          watch.stop();
                          setRunsInFlight((count) => count - 1);
                        }
                        // Escouade (#2118) : la liaison est morte, pas le tour.
                        if (watch.cut())
                          await followWithoutLine(agent, watch, epoch);
                      }}
                    />
                  ) : null}
                  {voiceArchive.error && (
                    <p className="pb-2 text-sm text-destructive" role="alert">
                      {t(
                        "Impossible de charger les conversations vocales. Rechargez la page.",
                        "Couldn’t load voice chats. Reload the page.",
                      )}
                    </p>
                  )}
                  {voiceContextNotice && (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {voiceContextNotice}
                    </p>
                  )}
                  {historyNotice ? (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {historyNotice}
                    </p>
                  ) : null}
                  {/*
                   * Escouade (#1838) : la région est là avant son texte, sinon un lecteur d'écran ne
                   * le lit pas toujours (voir `offline-notice.tsx`). Pas pendant la jonction, qui
                   * passe par l'avis de chaque tour rejoué.
                   */}
                  <div data-slot="pieces-ecartees" role="status">
                    {ecartees && writable && !restoring ? (
                      <p className="pb-2 text-sm text-muted-foreground wrap-anywhere">
                        {avisPiecesEcartees(ecartees, refusalPlace.current)}
                      </p>
                    ) : null}
                  </div>
                  {/* Escouade (#2117) : la région est là avant son texte, pour la même raison. */}
                  <div data-slot="liaison-coupee" role="status">
                    {cutShown && writable ? (
                      <p className="pb-2 text-sm text-muted-foreground">
                        {cutNotice(cutShown)}
                      </p>
                    ) : null}
                  </div>
                  {closedAnswer ? (
                    <p className="pb-2 text-sm text-destructive" role="alert">
                      {closedAnswer}
                    </p>
                  ) : null}
                  {answer.error && answer.variables?.id === question?.id ? (
                    <p className="pb-2 text-sm text-destructive" role="alert">
                      {answer.error.message}
                    </p>
                  ) : null}
                  {channel.active ? null : (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {t(
                        "Ce collègue IA a été supprimé. Vous pouvez encore lire cette conversation, mais il ne peut plus répondre.",
                        "This Bot was deleted. You can still read this conversation, but the Bot can't reply.",
                      )}
                    </p>
                  )}
                </>
              }
              onSubmit={async (draft) => {
                // Une prise de file déjà partie peut revenir pendant l'erreur.
                if (!writable) throw new Error(NOT_SENT);
                // #1626 : un nouvel envoi du champ, dont les mots reviendront s'il échoue.
                failedRequest.current = null;
                wordsComeBack.current = true;
                setClosedAnswer(undefined);
                const watch = draft.checkConfirmedAnswer
                  ? undefined
                  : watchDelivery("message");
                const check = draft.checkConfirmedAnswer ?? watch?.check;
                // #1126 : le champ paraît vide, mais détient encore les mots
                // à restituer si une lecture échoue avant le départ du tour.
                // Une question affichée n'est pas forcément la destination
                // du message. Seule la branche answerTo ci-dessous le sait.
                const protect = draft.messageId === undefined;
                if (protect) setPreparingMessage(true);
                try {
                  check?.();
                  await runModel.beforeSend();
                  if (session !== outboxSession()) return;
                  // `draft.agentId` carries the @mentioned coworker, but nothing routes on it yet: this
                  // channel is pinned to one `runtimeAgentId` for the life of its thread, so honouring a
                  // per-message mention is a change to that binding, not to the composer.
                  //
                  // An answer is words only: a draft carrying files or a `/` skill is sent as a turn. The
                  // skill stays at the start of the words as `/<command>`, where the server finds it and
                  // gives the Bot its instructions (server/src/plugins/picked-skill.ts).
                  // #1113 : un autre onglet peut encore afficher la question que la
                  // prise a déjà fermée. La relire sans jamais y répondre deux fois.
                  check?.();
                  if (draft.checkConfirmedAnswer && question)
                    void queries.invalidateQueries({
                      queryKey: approvalInboxOptions().queryKey,
                    });
                  // #1127 : la question peut être apparue après la mise en
                  // attente, même si seule la relecture la découvre.
                  const asked =
                    !draft.ordinaryLocalMessage &&
                    !draft.checkConfirmedAnswer &&
                    draft.attachments.length === 0 &&
                    draft.commandIds.length === 0
                      ? await waitingQuestion(draft.followUpTo)
                      : undefined;
                  /*
                   * Escouade (#505) : seul un message pris dans la file du serveur porte `messageId`. Sa
                   * mise en attente a posé le sujet en cours quand la personne l'a écrit : son envoi ne
                   * le reprend pas, même si elle a écrit ailleurs depuis, dans un autre onglet.
                   */
                  const queued = draft.messageId !== undefined;
                  check?.();
                  if (asked) {
                    // La relecture peut découvrir une question avant son affichage.
                    if (draft.followUpTo) throw new Error(NOT_SENT);
                    if (protect) setPreparingMessage(false);
                    await answerTo(
                      draft.text,
                      asked,
                      draft.messageId,
                      undefined,
                      draft.onQuestionClosed,
                    );
                    return;
                  }
                  /*
                   * Escouade (#427) : un message pris dans la file du serveur part sous l'identifiant
                   * de la prise, que le serveur retrouve dans le fil enregistré si cet onglet se ferme
                   * avant d'avoir dit qu'il est parti.
                   */
                  await say(
                    draft.text,
                    draft.attachments,
                    draft.messageId
                      ? {
                          id: draft.messageId,
                          role: "user",
                          content: toMessageContent(
                            draft.text.trim(),
                            draft.attachments,
                          ),
                        }
                      : undefined,
                    queued,
                    () => {
                      check?.();
                      if (draft.followUpTo)
                        setInterruptedQuestion((id) =>
                          id === draft.followUpTo ? undefined : id,
                        );
                      if (protect) setPreparingMessage(false);
                    },
                  );
                } finally {
                  wordsComeBack.current = false;
                  watch?.unsubscribe();
                  if (protect) setPreparingMessage(false);
                }
              }}
              /**
               * Stop through the core so the abort signal reaches frontend tools; `say` repairs any
               * unanswered tool call before the next turn.
               */
              onStop={stopTask}
              /*
               * The turn, not the run. A browser action ends one run and starts another, and telling the
               * conversation it is idle in between is what would drain a parked correction into the
               * middle of an answer: a second turn racing the first on one thread, with a fabricated
               * result stitched over a tool call that is still executing.
               */
              pending={agent.isRunning || turnsInFlight > 0 || carryingOn}
              /*
               * A channel outlives its turns, so it is the screen where waiting is worth offering. A
               * correction typed mid-answer is held here, in this tab, and runs as one follow-up turn the
               * moment this one is over — including when it is over because somebody pressed the button
               * above.
               */
              queueWhileBusy
              {...(serverQueue ? { serverQueue } : {})}
              reactions={reactions}
              // #1106 : retirer les cartes et leurs raccourcis globaux. Le champ et
              // sa garde restent montés, sans rejouer la jonction ni vider les files.
              restoring={readFailed || historyLoading}
              /*
               * The run, not the turn. Stop reaches a run through the core's abort controller, and that
               * controller does not exist until `say` has finished waiting for the runtime agent — so
               * this is the one place the narrower fact is the honest one to draw a button from.
               */
              /*
               * Not while the server carries the conversation on after an approval: this tab has no
               * run of its own for Stop to reach then, and a Stop that does nothing is worse than none.
               */
              stoppable={
                // Escouade (#2117) : ni tant que le serveur ne répond pas.
                cutShown !== "asking" && (agent.isRunning || runsInFlight > 0)
              }
              /*
               * At the END OF THE TRANSCRIPT rather than above the composer, which is where this used to
               * be. A turn that ends without an answer leaves a gap exactly where the reply was going to
               * appear, and the person is already looking at it; an explanation in the composer area is a
               * different part of the screen from the thing it explains.
               *
               * `runError` carries whatever ended the turn, in that thing's own words. A Bot that stopped
               * streaming says so, because the deployment's stall watchdog writes that sentence into the
               * run before closing it; see server/src/channels/stall-guard.ts.
               */
              stopped={runError?.reason}
              // Escouade (#527, #529) : « Réessayer », sous l'échec ou sous la dernière réponse.
              onRetry={retryOffered ? retryLastRequest : undefined}
              /*
               * What the server says this conversation waits on: a Bot its Bot asked, a routine.
               * Hidden while this tab's own turn is going, which already shows itself and would
               * otherwise draw "Asking Ana…" under the sentence saying it had asked. The composer
               * stays open either way: a person may keep talking while a hop runs, and a relay that
               * finds them mid-turn waits and is tried again.
               */
              working={
                agent.isRunning || turnsInFlight > 0 ? null : (
                  <>
                    {readingAnswer ? (
                      <ProgressRow
                        label={t(
                          `${botName} lit votre réponse…`,
                          `${botName} is reading your answer…`,
                        )}
                        media={
                          <BotOrb
                            name={botName}
                            seed={botSeed}
                            size={20}
                            // Il lit la réponse : il est au travail (#86).
                            state="working"
                          />
                        }
                      />
                    ) : null}
                    <ChannelWorkRows
                      botOf={(botId) =>
                        agentProfiles?.find((profile) => profile.id === botId)
                      }
                      work={channel.work}
                    />
                  </>
                )
              }
            />
          </NomDuConsultantContext.Provider>
        </div>
      </ConversationProvider>
    </CopilotChatConfigurationProvider>
  );
}
